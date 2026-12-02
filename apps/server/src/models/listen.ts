import fs from 'node:fs/promises';
import path from 'node:path';
import type WebSocket from 'ws';

import { ListenSettingsSchema, readConfigFile, type ListenSettings } from '../config.ts';
import { generateId, type Logger } from '../utility/index.ts';
import { Phrases, type PhraseEvent } from '../utility/phrases.ts';
import { wavHeader } from '../utility/speech.ts';
import type { LiveTranscription } from '../utility/transcription.ts';
import { Vad, VAD_FRAME } from '../utility/vad.ts';
import { DICTATION_FRAME_MAX, DICTATION_SAMPLE_RATE, type Id, type ListenServerMessage, type PhraseUse } from '../types/index.ts';
import type { DictationEngines, DictationVoice } from './dictation.ts';
import { ListenRules, type ListenAction } from './listen-rules.ts';

/** What the listen model receives. */
export interface ListenContext {
    logger: Logger;
    /** Where the phrases are kept: the dictations' folder, so a message links them as it links dictations. */
    dir: string;
    engines: DictationEngines;
    voice: DictationVoice;
    settings: ListenSettings;
    /** The config file `reload()` reads `listen` from; null when the configuration was built in code. */
    file?: string | null;
    env?: NodeJS.ProcessEnv;
    /** The voice detection; tests give their own. */
    vad?: () => Promise<{ score(frame: Int16Array): Promise<number> }>;
}

/** How long a phrase's last words may take once its audio has ended. */
const WORDS_MS = 5000;

/** A phrase being heard: its audio, its words so far, and its transcription. */
interface Heard {
    id: Id;
    at: Date;
    audio: Int16Array[];
    text: string;
    transcription: LiveTranscription | null;
    /** The transcription couldn't start or failed: why. */
    failed: string | null;
}

/**
 * Hands-free (docs/hands-free.md): the microphone stays open on a WebSocket, and Jarvis listens. Voice detection (Silero)
 * cuts the audio into phrases; each phrase goes to the speech-to-text model as it is said (one live request a phrase, so
 * its words are exactly its own, all of them a moment after it ends); the rules (`ListenRules`) decide what it was, and
 * the browser is told what to send. Phrases are kept as recordings, with their words, as the settings say.
 */
export class ListenModel {
    private readonly logger: Logger;
    private readonly dir: string;
    private readonly engines: DictationEngines;
    private readonly voice: DictationVoice;
    private readonly file: string | null;
    private readonly env: NodeJS.ProcessEnv;
    private readonly vad: () => Promise<{ score(frame: Int16Array): Promise<number> }>;
    private settings: ListenSettings;
    /** The sessions open, so a shutdown ends them. */
    private readonly running = new Set<() => void>();

    constructor(ctx: ListenContext) {
        this.logger = ctx.logger;
        this.dir = ctx.dir;
        this.engines = ctx.engines;
        this.voice = ctx.voice;
        this.settings = ctx.settings;
        this.file = ctx.file ?? null;
        this.env = ctx.env ?? process.env;
        this.vad = ctx.vad ?? (() => Vad.create());
    }

    /** The settings now. */
    public get current(): ListenSettings {
        return { ...this.settings };
    }

    /** Called when the server starts: makes the recordings' folder. */
    public async start(): Promise<void> {
        await fs.mkdir(this.dir, { recursive: true });
    }

    /** Ends the sessions open. */
    public async stop(): Promise<void> {
        for (const end of [...this.running]) end();
    }

    /** Reads the `listen` section of the config file again (the config editor's save). An invalid one leaves the settings as they were. */
    public reload(): void {
        if (!this.file) return;
        try {
            const parsed = ListenSettingsSchema.safeParse(readConfigFile(this.file, this.env).listen ?? {});
            if (parsed.success) this.settings = parsed.data;
            else this.logger.warn({ issues: parsed.error.issues.map((issue) => issue.message) }, 'The listen settings are not valid; the previous ones stay.');
        } catch (error) {
            this.logger.warn({ error: (error as Error).message }, 'The listen settings could not be read; the previous ones stay.');
        }
    }

    /** Runs one hands-free session on an open, authenticated socket, until it closes or `stop` is sent. */
    public run(socket: WebSocket): void {
        const session = Date.now();
        const send = (message: ListenServerMessage) => {
            if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
        };
        const rules = new ListenRules(() => ({ pause: this.settings.pause, pauseMid: this.settings.pauseMid, followUp: this.settings.followUp }));
        const phrases = new Phrases({ rate: DICTATION_SAMPLE_RATE, speechThreshold: this.settings.speechThreshold, pauseMs: this.settings.pause });
        let model: string | null = null;
        let vad: { score(frame: Int16Array): Promise<number> } | null = null;
        /** Audio not yet a whole frame. */
        let rest = new Int16Array(0);
        /** Audio that came before the detector was ready. */
        const early: Int16Array[] = [];
        /** The frames, scored one after another. */
        let frames: Promise<void> = Promise.resolve();
        /** The phrases' endings, handled in order (each waits for its words). */
        let endings: Promise<void> = Promise.resolve();
        let heard: Heard | null = null;
        /** The recordings kept, by phrase, for the requests that name them. */
        const kept = new Map<Id, boolean>();
        let timer: ReturnType<typeof setTimeout> | null = null;
        let over = false;
        let lastState = '';
        let count = 0;

        const tellState = () => {
            const snapshot = rules.snapshot();
            const text = JSON.stringify(snapshot);
            if (text === lastState) return;
            lastState = text;
            send({ type: 'state', ...snapshot });
        };

        /** After the rules moved: their actions done, the browser told, and the timer set to when they are next due. */
        const after = async (actions: ListenAction[]) => {
            for (const action of actions) {
                if (action.type === 'request') send({ type: 'request', text: action.text, recordings: action.phrases.filter((id) => kept.get(id)) });
                else if (action.type === 'say') send({ type: 'say', what: action.what });
                else if (action.type === 'playback') send({ type: 'playback', action: action.action });
                else send({ type: 'new' });
            }
            tellState();
            if (timer) clearTimeout(timer);
            timer = null;
            const due = rules.due();
            if (due !== null && !over) {
                timer = setTimeout(() => void after(rules.tick(Date.now())), Math.max(0, due - Date.now()));
                timer.unref();
            }
        };

        const end = () => {
            if (over) return;
            over = true;
            this.running.delete(end);
            if (timer) clearTimeout(timer);
            // The phrase under way is ended as said, so its recording is kept.
            for (const event of phrases.flush()) onPhrase(event);
            if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close(1000);
            void endings.then(() => this.logger.info({ phrases: count, ms: Date.now() - session }, 'Hands-free ended.'));
        };
        this.running.add(end);

        /** A phrase's start, audio, end or discard. */
        const onPhrase = (event: PhraseEvent) => {
            if (event.type === 'start') {
                heard = { id: generateId(), at: new Date(), audio: [event.audio], text: '', transcription: null, failed: null };
                const phrase = heard;
                send({ type: 'speech', on: true });
                void after(rules.phraseStarted());
                try {
                    phrase.transcription = this.engines.listen(model!, {
                        text: (text) => {
                            phrase.text += text;
                            if (heard !== phrase) return;
                            send({ type: 'hearing', text: phrase.text.trim() });
                            // Jarvis talking is paused once the words are someone's, not its own.
                            const actions = rules.hearing(phrase.text, phrases.speechMs, Date.now());
                            if (actions.length) void after(actions);
                        },
                        partial: () => undefined
                    }).transcription;
                    phrase.transcription.write(Buffer.from(event.audio.buffer, event.audio.byteOffset, event.audio.byteLength));
                } catch (error) {
                    phrase.failed = (error as Error).message;
                }
                return;
            }
            const phrase = heard;
            if (!phrase) return;
            if (event.type === 'audio') {
                phrase.audio.push(event.audio);
                phrase.transcription?.write(Buffer.from(event.audio.buffer, event.audio.byteOffset, event.audio.byteLength));
                return;
            }
            heard = null;
            send({ type: 'speech', on: false });
            if (event.type === 'discard') {
                phrase.transcription?.close();
                return;
            }
            count++;
            phrase.transcription?.end();
            endings = endings.then(() => this.finish(phrase, rules, kept, send, after));
        };

        const onFrame = async (frame: Int16Array) => {
            const probability = await vad!.score(frame);
            if (over) return;
            for (const event of phrases.feed(frame, probability)) onPhrase(event);
            // Each frame of a phrase: enough speech pauses Jarvis talking (interrupting), without waiting for words.
            if (heard && phrases.inPhrase) {
                const actions = rules.hearing(heard.text, phrases.speechMs, Date.now());
                if (actions.length) void after(actions);
            }
        };

        const onAudio = (pcm: Int16Array) => {
            const all = new Int16Array(rest.length + pcm.length);
            all.set(rest, 0);
            all.set(pcm, rest.length);
            let at = 0;
            for (; at + VAD_FRAME <= all.length; at += VAD_FRAME) {
                const frame = all.slice(at, at + VAD_FRAME);
                frames = frames.then(() => onFrame(frame)).catch((error: unknown) => this.logger.warn({ err: error }, 'A frame could not be scored.'));
            }
            rest = all.slice(at);
        };

        socket.on('message', (data: Buffer, isBinary: boolean) => {
            if (over) return;
            if (isBinary) {
                if (data.length % 2 !== 0 || data.length > DICTATION_FRAME_MAX) return;
                const pcm = new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
                if (!vad) early.push(pcm);
                else onAudio(pcm);
                return;
            }
            let message: { type?: unknown; writing?: unknown; playback?: unknown; text?: unknown };
            try {
                message = JSON.parse(String(data)) as typeof message;
            } catch {
                return;
            }
            if (message?.type === 'activity' && typeof message.writing === 'boolean' && (message.playback === 'idle' || message.playback === 'playing' || message.playback === 'paused')) {
                rules.setActivity(message.writing, message.playback, Date.now());
                void after([]);
            } else if (message?.type === 'saying' && typeof message.text === 'string') rules.saying(message.text.slice(0, 2000), Date.now());
            else if (message?.type === 'addressed') rules.addressed();
            else if (message?.type === 'stop') end();
        });
        socket.on('close', end);
        socket.on('error', (error) => {
            this.logger.warn({ err: error }, 'The hands-free socket failed.');
            end();
        });

        void (async () => {
            model = await this.voice.listener();
            if (over) return;
            if (!model) {
                send({ type: 'error', key: 'api.dictation.noModel', params: {} });
                return end();
            }
            try {
                vad = await this.vad();
            } catch (error) {
                this.logger.error({ err: error }, 'The voice detection could not start.');
                send({ type: 'error', key: 'api.listen.noVad', params: { reason: (error as Error).message } });
                return end();
            }
            if (over) return;
            await fs.mkdir(this.dir, { recursive: true });
            this.logger.info({ model }, 'Hands-free started.');
            send({ type: 'ready', model });
            tellState();
            for (const pcm of early.splice(0)) onAudio(pcm);
        })().catch((error: unknown) => {
            this.logger.error({ err: error }, 'Hands-free could not start.');
            send({ type: 'error', key: 'api.dictation.failed', params: { name: model ?? '', reason: (error as Error).message } });
            end();
        });
    }

    /** A phrase ended: its last words awaited, the rules asked what it was, the browser told, and it is kept as the settings say. */
    private async finish(
        phrase: Heard,
        rules: ListenRules,
        kept: Map<Id, boolean>,
        send: (message: ListenServerMessage) => void,
        after: (actions: ListenAction[]) => Promise<void>
    ): Promise<void> {
        if (phrase.transcription) {
            const timeout = new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), WORDS_MS).unref());
            try {
                if ((await Promise.race([phrase.transcription.done, timeout])) === 'late') {
                    phrase.transcription.close();
                    phrase.failed = 'The last words took too long.';
                }
            } catch (error) {
                phrase.failed = (error as Error).message;
            }
        }
        if (phrase.failed) {
            this.logger.warn({ phrase: phrase.id, reason: phrase.failed }, 'A phrase could not be transcribed.');
            send({ type: 'warning', key: 'api.listen.phraseFailed', params: { reason: phrase.failed } });
        }
        const text = phrase.text.replace(/\s+/g, ' ').trim();
        const { use, actions } = rules.phrase(phrase.id, text, Date.now());
        const keep = text !== '' && (this.settings.keep === 'all' || use === 'request' || use === 'command');
        if (keep) {
            try {
                await this.save(phrase, text, use);
                kept.set(phrase.id, true);
            } catch (error) {
                this.logger.warn({ phrase: phrase.id, err: error }, 'A phrase could not be kept.');
            }
        }
        if (text) send({ type: 'heard', text, use, recording: keep && kept.get(phrase.id) ? phrase.id : null });
        await after(actions);
    }

    /** Keeps a phrase: its audio as a WAV (as a dictation is, so a message links it), and its words and what it was beside it. */
    private async save(phrase: Heard, text: string, use: PhraseUse): Promise<void> {
        const bytes = phrase.audio.reduce((sum, part) => sum + part.byteLength, 0);
        const pcm = Buffer.concat([wavHeader(bytes, DICTATION_SAMPLE_RATE), ...phrase.audio.map((part) => Buffer.from(part.buffer, part.byteOffset, part.byteLength))]);
        await fs.writeFile(path.join(this.dir, `${phrase.id}.wav`), pcm);
        await fs.writeFile(path.join(this.dir, `${phrase.id}.json`), `${JSON.stringify({ text, at: phrase.at.toISOString(), use, source: 'hands-free' }, null, 4)}\n`);
    }
}

