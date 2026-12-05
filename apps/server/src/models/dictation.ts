import fs from 'node:fs/promises';
import path from 'node:path';
import type WebSocket from 'ws';

import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { wavHeader } from '../utility/speech.ts';
import type { LiveHandlers, LiveTranscription } from '../utility/transcription.ts';
import { DICTATION_FRAME_MAX, DICTATION_MAX_MS, DICTATION_SAMPLE_RATE, type DictationServerMessage, type Id } from '../types/index.ts';

/** How long a whole recording's last words are waited for, once it is all sent (docs/messengers.md, Voice notes). */
const TRANSCRIBE_WAIT_MS = 120_000;

/** What the dictation model needs from the engines: a live transcription with a model. */
export interface DictationEngines {
    listen(ref: string, handlers: LiveHandlers): { transcription: LiveTranscription; engineName: string };
}

/** What it needs from the voice model: the speech-to-text model chosen (else the default). */
export interface DictationVoice {
    listener(): Promise<string | null>;
    /** Why Jarvis can't listen or speak now (a model missing, its engine not running); null when it can. Hands-free checks it on waking. */
    problem?(): Promise<AppError | null>;
}

/** What the dictation model receives. */
export interface DictationContext {
    logger: Logger;
    /** The recordings: a WAV per dictation. */
    dir: string;
    engines: DictationEngines;
    voice: DictationVoice;
    /** The longest dictation. Tests shorten it. */
    maxMs?: number;
}

/**
 * A recording written as the audio arrives: a WAV header with no sizes, then the samples, and the sizes filled in at the
 * end. So what was said is on disk even if Jarvis stops mid-way. An empty one is deleted.
 */
class Recording {
    private readonly file: string;
    private readonly handle: fs.FileHandle;
    private bytes = 0;
    /** The writes, one after another. */
    private chain: Promise<unknown>;

    private constructor(file: string, handle: fs.FileHandle) {
        this.file = file;
        this.handle = handle;
        this.chain = handle.write(wavHeader(0, DICTATION_SAMPLE_RATE), 0, 44, 0);
    }

    static async create(file: string): Promise<Recording> {
        return new Recording(file, await fs.open(file, 'w'));
    }

    write(pcm: Buffer): void {
        const at = 44 + this.bytes;
        this.bytes += pcm.length;
        this.chain = this.chain.then(() => this.handle.write(pcm, 0, pcm.length, at));
    }

    /** Its length, in seconds. */
    seconds(): number {
        return this.bytes / 2 / DICTATION_SAMPLE_RATE;
    }

    /** Fills in the sizes and closes it; deletes it when it has no audio. */
    async finish(): Promise<void> {
        await this.chain.catch(() => undefined);
        try {
            if (this.bytes > 0) await this.handle.write(wavHeader(this.bytes, DICTATION_SAMPLE_RATE), 0, 44, 0);
        } finally {
            await this.handle.close();
        }
        if (this.bytes === 0) await fs.rm(this.file, { force: true });
    }
}

/**
 * Dictation (docs/dictation.md): what the user says, typed into the message box as they say it. Each WebSocket is one
 * dictation: the PCM it sends is passed to the speech-to-text model chosen (`EngineModel.listen`) and written to a
 * recording, and the words the model recognises are sent back as they come. The recordings are kept, a WAV each, by id.
 */
export class DictationModel {
    private readonly logger: Logger;
    private readonly dir: string;
    private readonly engines: DictationEngines;
    private readonly voice: DictationVoice;
    private readonly maxMs: number;
    /** The dictations in progress, so a shutdown ends them. */
    private readonly running = new Set<() => Promise<void>>();

    constructor(ctx: DictationContext) {
        this.logger = ctx.logger;
        this.dir = ctx.dir;
        this.engines = ctx.engines;
        this.voice = ctx.voice;
        this.maxMs = ctx.maxMs ?? DICTATION_MAX_MS;
    }

    /** Called when the server starts: makes the recordings' folder. */
    public async start(): Promise<void> {
        await fs.mkdir(this.dir, { recursive: true });
        this.logger.debug({ dir: this.dir }, 'Dictation model started.');
    }

    /** Ends the dictations in progress (their recordings are saved). */
    public async stop(): Promise<void> {
        await Promise.all([...this.running].map((end) => end()));
    }

    /** A recording, as a WAV. `404 notFound`. */
    public async audio(id: Id): Promise<Buffer> {
        try {
            return await fs.readFile(this.file(id));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError(StatusCode.NotFound, 'api.dictation.notFound');
            throw error;
        }
    }

    /**
     * Runs one dictation on an open, authenticated socket, until it ends: `stop` from the browser (the last words are sent,
     * then `done`), the socket closing (the rest isn't wanted), a failure (an `error` message), or `maxMs`.
     */
    public run(socket: WebSocket): void {
        const id = generateId();
        const send = (message: DictationServerMessage) => {
            if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
        };
        let transcription: LiveTranscription | null = null;
        let recording: Recording | null = null;
        /** Audio that came before the engine was asked: passed on once it is. */
        const early: Buffer[] = [];
        let over = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const started = Date.now();
        let characters = 0;
        /** The engine's name, for the messages. */
        let engineName = '';

        /** The end, once: the transcription is ended (and its last words awaited when `wanted`), then the recording saved. */
        const end = async (how: 'stop' | 'closed' | { key: string; params?: Record<string, string | number> }): Promise<void> => {
            if (over) return;
            over = true;
            this.running.delete(shutdown);
            if (timer) clearTimeout(timer);
            if (how === 'stop' && transcription) {
                transcription.end();
                try {
                    await transcription.done;
                    send({ type: 'done' });
                } catch (error) {
                    send({ type: 'error', key: 'api.dictation.failed', params: { name: engineName, reason: (error as Error).message } });
                }
            } else {
                transcription?.close();
                if (typeof how === 'object') send({ type: 'error', key: how.key, params: how.params ?? {} });
                else if (how === 'stop') send({ type: 'done' });
            }
            if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close(1000);
            try {
                await recording?.finish();
            } catch (error) {
                this.logger.warn({ dictation: id, err: error }, 'The recording could not be finished.');
            }
            this.logger.info(
                { dictation: id, seconds: Math.round((recording?.seconds() ?? 0) * 10) / 10, characters, ms: Date.now() - started, end: typeof how === 'object' ? how.key : how },
                'Dictation ended.'
            );
        };
        const shutdown = () => end({ key: 'api.dictation.stopped' });
        this.running.add(shutdown);

        socket.on('message', (data: Buffer, isBinary: boolean) => {
            if (over) return;
            if (isBinary) {
                if (data.length % 2 !== 0 || data.length > DICTATION_FRAME_MAX) return void end({ key: 'api.dictation.badAudio' });
                if (!transcription || !recording) return void early.push(Buffer.from(data));
                recording.write(data);
                transcription.write(data);
                return;
            }
            let message: { type?: unknown };
            try {
                message = JSON.parse(String(data)) as { type?: unknown };
            } catch {
                return;
            }
            if (message?.type === 'stop') void end('stop');
        });
        socket.on('close', () => void end('closed'));
        socket.on('error', (error) => {
            this.logger.warn({ dictation: id, err: error }, 'The dictation socket failed.');
            void end('closed');
        });

        void (async () => {
            const ref = await this.voice.listener();
            if (over) return;
            if (!ref) return void end({ key: 'api.dictation.noModel' });
            const handlers: LiveHandlers = {
                text: (text) => {
                    characters += text.length;
                    send({ type: 'text', text });
                },
                partial: (text) => send({ type: 'partial', text })
            };
            try {
                await fs.mkdir(this.dir, { recursive: true });
                recording = await Recording.create(this.file(id));
                if (over) return void (await recording.finish());
                const opened = this.engines.listen(ref, handlers);
                transcription = opened.transcription;
                engineName = opened.engineName;
            } catch (error) {
                if (error instanceof AppError) return void end({ key: error.key, params: error.params });
                this.logger.error({ dictation: id, err: error }, 'A dictation could not start.');
                return void end({ key: 'api.dictation.failed', params: { name: ref, reason: (error as Error).message } });
            }
            // The engine failed while listening (a stop awaits `done` itself).
            transcription.done.catch((error: Error) => void end({ key: 'api.dictation.failed', params: { name: engineName, reason: error.message } }));
            if (over) return void transcription.close();
            timer = setTimeout(() => void end('stop'), this.maxMs);
            timer.unref();
            this.logger.info({ dictation: id, model: ref }, 'Dictation started.');
            send({ type: 'ready', id, model: ref });
            for (const pcm of early.splice(0)) {
                recording.write(pcm);
                transcription.write(pcm);
            }
        })().catch((error: unknown) => {
            this.logger.error({ dictation: id, err: error }, 'A dictation failed.');
            void end({ key: 'api.dictation.failed', params: { name: '', reason: (error as Error).message } });
        });
    }

    /**
     * Keeps a recording made elsewhere (a voice note on a messenger, docs/messengers.md) as a dictation's: a WAV, by a new
     * id, so a message lists it and the transcript plays it. 16 kHz mono PCM.
     */
    public async keep(pcm: Buffer): Promise<Id> {
        const id = generateId();
        await fs.mkdir(this.dir, { recursive: true });
        await fs.writeFile(this.file(id), Buffer.concat([wavHeader(pcm.length, DICTATION_SAMPLE_RATE), pcm]));
        this.logger.info({ dictation: id, seconds: Math.round((pcm.length / 2 / DICTATION_SAMPLE_RATE) * 10) / 10 }, 'A recording was kept.');
        return id;
    }

    /**
     * Transcribes a whole recording (16 kHz mono PCM: a voice note) with the speech-to-text model chosen, as a dictation is
     * heard: the audio written to the engine's live transcription at once, then its last words awaited. Throws
     * `api.dictation.noModel`, the engine's own (`api.engine.notRunning`…), or `api.dictation.failed`; aborting stops it.
     */
    public async transcribe(pcm: Buffer, signal: AbortSignal): Promise<string> {
        const ref = await this.voice.listener();
        if (!ref) throw new AppError(StatusCode.Conflict, 'api.dictation.noModel');
        let text = '';
        const { transcription, engineName } = this.engines.listen(ref, { text: (words) => (text += words), partial: () => undefined });
        const stop = () => transcription.close();
        signal.addEventListener('abort', stop, { once: true });
        try {
            // In pieces of 100 ms, as a dictation's arrive.
            const piece = (DICTATION_SAMPLE_RATE / 10) * 2;
            for (let at = 0; at < pcm.length && !signal.aborted; at += piece) transcription.write(pcm.subarray(at, Math.min(pcm.length, at + piece)));
            transcription.end();
            const late = new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('The last words took too long.')), TRANSCRIBE_WAIT_MS).unref());
            await Promise.race([transcription.done, late]);
        } catch (error) {
            transcription.close();
            if (signal.aborted) throw error;
            throw new AppError(StatusCode.BadGateway, 'api.dictation.failed', { params: { name: engineName, reason: (error as Error).message } });
        } finally {
            signal.removeEventListener('abort', stop);
        }
        this.logger.info({ model: ref, seconds: Math.round((pcm.length / 2 / DICTATION_SAMPLE_RATE) * 10) / 10, characters: text.length }, 'A recording was transcribed.');
        return text.replace(/\s+/g, ' ').trim();
    }

    private file(id: Id): string {
        return path.join(this.dir, `${id}.wav`);
    }
}
