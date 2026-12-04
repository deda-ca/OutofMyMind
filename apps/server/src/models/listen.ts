import fs from 'node:fs/promises';
import path from 'node:path';
import type WebSocket from 'ws';

import { ListenSettingsSchema, readConfigFile, type ListenSettings } from '../config.ts';
import { AppError, generateId, type Logger } from '../utility/index.ts';
import { Phrases, type PhraseEvent } from '../utility/phrases.ts';
import { wavHeader } from '../utility/speech.ts';
import type { LiveTranscription } from '../utility/transcription.ts';
import { Vad, VAD_FRAME } from '../utility/vad.ts';
import {
    DICTATION_FRAME_MAX,
    DICTATION_SAMPLE_RATE,
    HEARD_TEXT_MAX,
    LISTEN_MODES,
    type HeardLine,
    type Id,
    type ListenMode,
    type ListenServerMessage,
    type Device,
    type MessageVoice,
    type PhraseUse,
    type SpeakerTag
} from '../types/index.ts';
import type { DictationEngines, DictationVoice } from './dictation.ts';
import { ListenRules, UNKNOWN_SPEAKER, type ListenAction } from './listen-rules.ts';
import { SHORT_SPEECH_MS } from './person.ts';
import { ListenPhrases } from '../utility/wake.ts';
import { DeviceSession, type ListenDevices } from './listen-device.ts';

/** Who is speaking (the person model): a phrase's speech tagged, and Jarvis's own voice learned ahead. */
export interface ListenPeople {
    /** Given the phrase once it has ended (its recording and words), a voice clearly new becomes a new speaker. */
    identify(pcm: Int16Array, speechMs: number, phrase?: { recording: Id; text: string }): Promise<SpeakerTag>;
    prepare(): void;
    /** A phrase heard and kept (its recording), with who said it: kept in mind, and learned from. */
    heard(recording: Id, text: string, tag: SpeakerTag, speechMs: number, pcm: Int16Array): Promise<void>;
    /** A request was sent for a person let in: a once-only grant is used up. */
    used(person: Id): Promise<void>;
}

/** A phrase's match, for the screen: to the person's clips for a person, to the owner's for anyone else; absent when there is nothing to match. */
function scoreOf(speaker: SpeakerTag): { score?: number } {
    const score = speaker.who === 'person' ? speaker.match : speaker.owner;
    return score === null ? {} : { score };
}

/** How a request's voice matched (jarvis's own voice makes no request). */
function voiceOf(speaker: SpeakerTag): MessageVoice | null {
    const { score } = scoreOf(speaker);
    if (score === undefined || speaker.who === 'jarvis') return null;
    return { who: speaker.who, name: speaker.person?.name ?? null, score, short: speaker.short };
}

/** The transcript (docs/scribe.md): every phrase heard, every sentence of a reply, and off or on the record. */
export interface ListenScribe {
    heard(entry: { at: Date; text: string; tag: SpeakerTag | null; recording: Id | null; use: 'request' | 'command' | 'context' }): Promise<void>;
    said(text: string): Promise<void>;
    setRecord(on: boolean): Promise<unknown>;
    /** On the record (off: nothing heard is kept, learned from, or made a speaker), and in a meeting (Jarvis answers nothing). */
    state(): Promise<{ on: boolean; meeting: boolean }>;
    /** "End the meeting". */
    endMeeting(by: 'jarvis'): Promise<unknown>;
}

/** An open session, as the model reaches it: to end it, end its conversation, press its button, or apply new settings. */
interface Session {
    end(): void;
    /** Ends its conversation (`people__dismiss`): true when it had one. */
    dismiss(): boolean;
    /** The button pressed: wakes or sleeps (`button`), wakes (`hold`), or makes the next phrase for Jarvis (`wake`). */
    press(): void;
    /** The button let go (`hold`): the turn is sent. */
    release(): void;
    /** The settings were saved: the mode (unless the device chose one) and the key. */
    refresh(): void;
    /** The conversation opened last changed: a device is sent it (docs/android.md). */
    conversation(): void;
}

/**
 * Who is at the other end of a session: a browser (the owner signed in, `device` null), or a paired device signed in with
 * its token (docs/devices.md), as the device was when its socket opened. A device's session is the voice turn on the
 * server (docs/android.md, The socket, for the phone): its requests go to the last conversation opened, and its reply is
 * spoken on the server and streamed on the socket (`DeviceSession`).
 */
export interface ListenClient {
    device: Device | null;
}

/** The most lines of what others said carried to the next request. */
const HEARD_MAX = 30;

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
    /** Who is speaking; absent (tests), every voice counts as the owner's. */
    people?: ListenPeople;
    /** The transcript; absent (tests), nothing is written. */
    scribe?: ListenScribe;
    /** What a device's session needs (the conversations, the voice, the devices); absent, a device is treated as a browser. */
    devices?: ListenDevices;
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
    /** The transcription couldn't start or failed: why, as an error's message or the error itself (shown by its own key). */
    failed: string | AppError | null;
    /** How much of it was speech, and how much silence ended it (not part of the voice). Set when it ends. */
    speechMs: number;
    trailing: number;
    /** Its voice was checked while it held Jarvis paused. */
    checked: boolean;
}

/** The parts of a phrase's audio as one, less `trailing` samples at the end. */
function joined(parts: Int16Array[], trailing = 0): Int16Array {
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Int16Array(length);
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out.subarray(0, Math.max(0, length - trailing));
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
    private readonly people: ListenPeople | null;
    private readonly scribe: ListenScribe | null;
    private readonly devices: ListenDevices | null;
    private settings: ListenSettings;
    /** The phrases of the settings, ready to match. */
    private phrases: ListenPhrases;
    /** The sessions open: a shutdown ends them, the model's dismissal ends their conversations, a button presses them. */
    private readonly sessions = new Set<Session>();

    constructor(ctx: ListenContext) {
        this.logger = ctx.logger;
        this.dir = ctx.dir;
        this.engines = ctx.engines;
        this.voice = ctx.voice;
        this.settings = ctx.settings;
        this.phrases = new ListenPhrases(ctx.settings.phrases);
        this.file = ctx.file ?? null;
        this.env = ctx.env ?? process.env;
        this.vad = ctx.vad ?? (() => Vad.create());
        this.people = ctx.people ?? null;
        this.scribe = ctx.scribe ?? null;
        this.devices = ctx.devices ?? null;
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
        for (const session of [...this.sessions]) session.end();
    }

    /**
     * The button was pressed (docs/hands-free.md, Modes), wherever it is: the bubble and the key reach a session through
     * its socket; a device (a wireless button, a satellite) can call this, for every open session (one user). In `button`
     * it wakes Jarvis or puts it to sleep; in `hold` it wakes it until `release`; in `wake` the next phrase is for Jarvis.
     */
    public press(): void {
        for (const session of this.sessions) session.press();
    }

    /** The button was let go (`hold`): the phrase under way ends now and the turn is sent, in every open session. */
    public release(): void {
        for (const session of this.sessions) session.release();
    }

    /**
     * Ends the hands-free conversation (`people__dismiss`, when the model hears "I'm not talking to you"): every open
     * session waits for Jarvis's name again. One user, so every session is theirs. Returns how many had a conversation.
     */
    public dismiss(): number {
        let ended = 0;
        for (const session of this.sessions) if (session.dismiss()) ended++;
        if (ended) this.logger.info({ sessions: ended }, 'The model ended the hands-free conversation.');
        return ended;
    }

    /** The conversation opened last changed (docs/conversations.md): the devices' sessions are sent it. */
    public conversationChanged(): void {
        for (const session of this.sessions) session.conversation();
    }

    /** Reads the `listen` section of the config file again (the config editor's save). An invalid one leaves the settings as they were. */
    public reload(): void {
        if (!this.file) return;
        try {
            const parsed = ListenSettingsSchema.safeParse(readConfigFile(this.file, this.env).listen ?? {});
            if (parsed.success) {
                this.settings = parsed.data;
                this.phrases = new ListenPhrases(parsed.data.phrases);
                for (const session of this.sessions) session.refresh();
            } else this.logger.warn({ issues: parsed.error.issues.map((issue) => issue.message) }, 'The listen settings are not valid; the previous ones stay.');
        } catch (error) {
            this.logger.warn({ error: (error as Error).message }, 'The listen settings could not be read; the previous ones stay.');
        }
    }

    /** Runs one hands-free session on an open, authenticated socket, until it closes or `stop` is sent: a browser's, or a device's (`client.device`). */
    public run(socket: WebSocket, client: ListenClient = { device: null }): void {
        const session = Date.now();
        if (client.device) this.logger.debug({ session, deviceId: client.device._id }, 'A device opened a hands-free session.');
        const send = (message: ListenServerMessage) => {
            if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
        };
        const rules = new ListenRules(
            () => ({
                pause: this.settings.pause,
                pauseMid: this.settings.pauseMid,
                followUp: this.settings.followUp,
                autoSleep: this.settings.autoSleep.enabled ? this.settings.autoSleep.after : null
            }),
            () => this.phrases
        );
        /** The mode this device chose (the bubble's menu); null: `listen.mode`. A paired device starts in `button`, its own. */
        let deviceMode: ListenMode | null = client.device ? 'button' : null;
        rules.setMode(deviceMode ?? this.settings.mode);
        /** A paired device's side: the voice turn on the server (docs/android.md). */
        const device =
            client.device && this.devices
                ? new DeviceSession({
                      device: client.device,
                      logger: this.logger,
                      devices: this.devices,
                      send,
                      sendAudio: (pcm) => {
                          if (socket.readyState === socket.OPEN) socket.send(pcm);
                      },
                      activity: (writing, playback) => {
                          rules.setActivity(writing, playback, Date.now());
                          void after([]);
                      },
                      state: () => tellState(),
                      saying: (text, reply) => {
                          rules.saying(text.slice(0, 2000), Date.now());
                          if (reply) void this.scribe?.said(text.slice(0, 2000)).catch((error: unknown) => this.logger.warn({ err: error }, 'A sentence could not be written.'));
                      },
                      asking: (on) => rules.asking(on),
                      listening: () => {
                          const { mode, awake } = rules.snapshot();
                          return { mode, awake };
                      }
                  })
                : null;
        /**
         * Who the rules take a phrase's voice to be. On a device whose owner's voice isn't trained there, a press is the
         * proof (docs/android.md, Decided): awake in `button` or `hold`, every voice but Jarvis's own is the owner's.
         */
        const trusted = (speaker: SpeakerTag): SpeakerTag => (device?.trustsPress && rules.listenMode !== 'wake' && speaker.who !== 'jarvis' ? { ...speaker, who: 'owner', person: null } : speaker);
        /** A device without a listening model stays connected (for what is sent to it), but hears nothing. */
        let deaf = false;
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
        /** What others said since the last request, for the next one (docs/hands-free.md: context, never requests). */
        let heardSince: HeardLine[] = [];
        let timer: ReturnType<typeof setTimeout> | null = null;
        let over = false;
        let lastState = '';
        let wasAwake = false;
        let count = 0;

        const tellState = () => {
            const shown = rules.snapshot();
            // A device is told what Jarvis is doing for it too (docs/android.md, The socket, for the phone).
            const snapshot = { ...shown, key: this.settings.key, ...(device ? { activity: device.activityFor(shown.awake) } : {}) };
            const text = JSON.stringify(snapshot);
            if (text === lastState) return;
            lastState = text;
            send({ type: 'state', ...snapshot });
            // Woken: a voice engine that can't be used is said at once, not after the first phrase fails (docs/android.md, Problems).
            if (shown.awake && !wasAwake) void this.checkVoice(send);
            wasAwake = shown.awake;
        };

        /** Asleep: the phrase under way is dropped (the microphone is closing), and the audio not yet a frame. */
        const drop = () => {
            rest = new Int16Array(0);
            const phrase = heard;
            if (!phrases.reset() || !phrase) return;
            heard = null;
            phrase.transcription?.close();
            send({ type: 'speech', on: false });
            void after(rules.phraseDropped(Date.now()));
        };

        /** After the rules moved: their actions done, the browser told, and the timer set to when they are next due. */
        const after = async (actions: ListenAction[]) => {
            for (const action of actions) {
                if (action.type === 'request') {
                    const person = action.speaker.who === 'person' ? action.speaker.person : null;
                    const voice = voiceOf(action.speaker);
                    const request = {
                        text: action.text,
                        recordings: action.phrases.filter((id) => kept.get(id)),
                        ...(person ? { speaker: { name: person.name, owner: false as const } } : {}),
                        ...(voice ? { voice } : {}),
                        heard: heardSince
                    };
                    // A device has no bubble to send it: the server sends it (docs/android.md).
                    if (device) device.request(request);
                    else send({ type: 'request', ...request });
                    heardSince = [];
                    if (person) void this.people?.used(person._id).catch((error: unknown) => this.logger.warn({ err: error }, 'A grant could not be used up.'));
                } else if (action.type === 'record') void this.scribe?.setRecord(action.on).catch((error: unknown) => this.logger.warn({ err: error }, 'The record could not be set.'));
                else if (action.type === 'endMeeting') void this.scribe?.endMeeting('jarvis').catch((error: unknown) => this.logger.warn({ err: error }, 'The meeting could not be ended.'));
                else if (action.type === 'say') {
                    if (device) device.sayWord(action.what);
                    else send({ type: 'say', what: action.what });
                } else if (action.type === 'playback') {
                    if (device) device.playback(action.action);
                    else send({ type: 'playback', action: action.action });
                } else if (action.type === 'asleep') {
                    send({ type: 'asleep', why: action.why });
                    drop();
                } else if (action.type === 'answer') device?.answer(null, action.yes);
                else if (device) void device.newConversation();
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

        /** After the frames already sent: what the button does applies from where the audio is. */
        const inOrder = (task: () => void) => {
            frames = frames.then(() => (over ? undefined : task())).catch((error: unknown) => this.logger.warn({ err: error }, 'The button could not be handled.'));
        };
        const wake = () =>
            inOrder(() => {
                rules.wake(Date.now());
                void after([]);
            });
        const sleep = () => inOrder(() => void after(rules.sleep('pressed')));
        /** Let go: the phrase under way ends now (its words awaited), then the turn is sent. */
        const release = () =>
            inOrder(() => {
                if (rules.listenMode !== 'hold') return;
                for (const event of phrases.flush()) onPhrase(event);
                rest = new Int16Array(0);
                void after(rules.release(Date.now()));
            });
        const setMode = () => {
            if (rules.setMode(deviceMode ?? this.settings.mode)) drop();
            void after([]);
        };

        const handle: Session = {
            end: () => end(),
            dismiss: () => {
                // In `button` and `hold`, Jarvis goes to sleep too.
                const asleep = rules.sleep('dismissed');
                const was = rules.dismiss() || asleep.length > 0;
                void after(asleep);
                return was;
            },
            press: () =>
                inOrder(() => {
                    if (rules.listenMode === 'button' && !rules.closed) return void after(rules.sleep('pressed'));
                    rules.wake(Date.now());
                    void after([]);
                }),
            release,
            refresh: setMode,
            conversation: () => void device?.sendConversation()
        };

        const end = () => {
            if (over) return;
            over = true;
            this.sessions.delete(handle);
            if (timer) clearTimeout(timer);
            device?.end();
            // The phrase under way is ended as said, so its recording is kept.
            for (const event of phrases.flush()) onPhrase(event);
            if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close(1000);
            void endings.then(() => this.logger.info({ phrases: count, ms: Date.now() - session }, 'Hands-free ended.'));
        };
        this.sessions.add(handle);

        /** A phrase's start, audio, end or discard. */
        const onPhrase = (event: PhraseEvent) => {
            if (event.type === 'start') {
                heard = { id: generateId(), at: new Date(), audio: [event.audio], text: '', transcription: null, failed: null, speechMs: 0, trailing: 0, checked: false };
                const phrase = heard;
                send({ type: 'speech', on: true });
                rules.phraseStarted();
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
                    phrase.failed = error instanceof AppError ? error : (error as Error).message;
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
                const actions = rules.phraseDropped(Date.now());
                if (actions.length) void after(actions);
                return;
            }
            count++;
            phrase.speechMs = event.speechMs;
            phrase.trailing = event.reason === 'pause' ? Math.round((this.settings.pause / 1000) * DICTATION_SAMPLE_RATE) : 0;
            phrase.transcription?.end();
            endings = endings.then(() =>
                this.finish(
                    phrase,
                    rules,
                    kept,
                    send,
                    after,
                    (line) => {
                        heardSince = [...heardSince, line].slice(-HEARD_MAX);
                    },
                    trusted
                )
            );
        };

        const onFrame = async (frame: Int16Array) => {
            // Asleep (`button`, `hold`): the microphone is closing; what is still on its way isn't heard.
            if (rules.closed) return;
            const probability = await vad!.score(frame);
            if (over || rules.closed) return;
            for (const event of phrases.feed(frame, probability)) onPhrase(event);
            // Each frame of a phrase: enough speech pauses Jarvis talking (interrupting), without waiting for words.
            const phrase = heard;
            if (phrase && phrases.inPhrase) {
                const actions = rules.hearing(phrase.text, phrases.speechMs, Date.now());
                if (actions.length) void after(actions);
                // Holding Jarvis paused, a second in: whose voice it is, so another's lets it go on now, not at the phrase's end.
                if (this.people && rules.holding && !phrase.checked && phrases.speechMs >= SHORT_SPEECH_MS) {
                    phrase.checked = true;
                    void this.people
                        .identify(joined(phrase.audio), phrases.speechMs)
                        .then((speaker) => {
                            const released = rules.early(trusted(speaker));
                            if (released.length) void after(released);
                        })
                        .catch((error: unknown) => this.logger.warn({ err: error }, 'A voice could not be checked.'));
                }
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
                if (deaf || data.length % 2 !== 0 || data.length > DICTATION_FRAME_MAX) return;
                const pcm = new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
                if (!vad) early.push(pcm);
                else onAudio(pcm);
                return;
            }
            let message: {
                type?: unknown;
                writing?: unknown;
                playback?: unknown;
                text?: unknown;
                reply?: unknown;
                mode?: unknown;
                app?: unknown;
                firmware?: unknown;
                state?: unknown;
                action?: unknown;
                id?: unknown;
                yes?: unknown;
            };
            try {
                message = JSON.parse(String(data)) as typeof message;
            } catch {
                return;
            }
            // A device's own messages (docs/android.md, The socket, for the phone). It doesn't send `activity` or `saying`:
            // the server knows what it writes and says for it.
            if (device) {
                if (message?.type === 'activity' || message?.type === 'saying') return;
                if (message?.type === 'hello') return void device.hello(message).catch((error: unknown) => this.logger.warn({ err: error }, 'The welcome could not be sent.'));
                if (message?.type === 'playback' && (message.state === 'idle' || message.state === 'playing' || message.state === 'paused')) return device.reportPlayback(message.state);
                if (message?.type === 'control' && (message.action === 'stop' || message.action === 'continue' || message.action === 'repeat')) return device.control(message.action);
                if (message?.type === 'new') {
                    device.playback('stop');
                    return void device.newConversation();
                }
                if (message?.type === 'answer' && typeof message.id === 'string' && typeof message.yes === 'boolean') return device.answer(message.id, message.yes);
                if (message?.type === 'conversation') return void device.sendConversation(true);
                if (message?.type === 'alert' && typeof message.id === 'string' && message.id.length <= 100 && (message.action === 'stop' || message.action === 'snooze' || message.action === 'ack'))
                    return device.alert(message.id, message.action);
            }
            if (message?.type === 'activity' && typeof message.writing === 'boolean' && (message.playback === 'idle' || message.playback === 'playing' || message.playback === 'paused')) {
                rules.setActivity(message.writing, message.playback, Date.now());
                void after([]);
            } else if (message?.type === 'saying' && typeof message.text === 'string') {
                rules.saying(message.text.slice(0, 2000), Date.now());
                // A sentence of a reply (not of a text read aloud) is a line of the transcript.
                if (message.reply === true) void this.scribe?.said(message.text.slice(0, 2000)).catch((error: unknown) => this.logger.warn({ err: error }, 'A sentence could not be written.'));
            } else if (message?.type === 'addressed') rules.addressed();
            else if (message?.type === 'wake') wake();
            else if (message?.type === 'sleep') sleep();
            else if (message?.type === 'release') release();
            else if (message?.type === 'mode' && LISTEN_MODES.includes(message.mode as ListenMode)) {
                deviceMode = message.mode as ListenMode;
                setMode();
            } else if (message?.type === 'stop') end();
        });
        socket.on('close', end);
        socket.on('error', (error) => {
            this.logger.warn({ err: error }, 'The hands-free socket failed.');
            end();
        });

        void (async () => {
            model = await this.voice.listener();
            if (over) return;
            if (!model && device) {
                // A device stays connected without a listening model: what is sent to it still reaches it.
                deaf = true;
                early.length = 0;
                send({ type: 'warning', key: 'api.dictation.noModel', params: {} });
                return;
            }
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
            // Jarvis's own voice, learned ahead, so its echo is known by its voice too.
            this.people?.prepare();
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
        after: (actions: ListenAction[]) => Promise<void>,
        overheard: (line: HeardLine) => void,
        trusted: (speaker: SpeakerTag) => SpeakerTag = (speaker) => speaker
    ): Promise<void> {
        if (phrase.transcription) {
            const timeout = new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), WORDS_MS).unref());
            try {
                if ((await Promise.race([phrase.transcription.done, timeout])) === 'late') {
                    phrase.transcription.close();
                    phrase.failed = 'The last words took too long.';
                }
            } catch (error) {
                phrase.failed = error instanceof AppError ? error : (error as Error).message;
            }
        }
        if (phrase.failed) {
            const failed = phrase.failed;
            this.logger.warn({ phrase: phrase.id, reason: typeof failed === 'string' ? failed : failed.key }, 'A phrase could not be transcribed.');
            // An engine that isn't running says so in its own words ("audio.cpp is not running."), not as a key in the reason.
            send(typeof failed === 'string' ? { type: 'warning', key: 'api.listen.phraseFailed', params: { reason: failed } } : { type: 'warning', key: failed.key, params: failed.params ?? {} });
        }
        const text = phrase.text.replace(/\s+/g, ' ').trim();
        // Off the record (docs/scribe.md): the phrase is acted on, but not kept, learned from, or made a new speaker.
        const scribed = this.scribe ? await this.scribe.state().catch(() => ({ on: true, meeting: false })) : { on: true, meeting: false };
        const onRecord = scribed.on;
        rules.setMeeting(scribed.meeting);
        let speaker: SpeakerTag | null = null;
        if (text && this.people) {
            try {
                speaker = await this.people.identify(joined(phrase.audio, phrase.trailing), phrase.speechMs, onRecord ? { recording: phrase.id, text } : undefined);
            } catch (error) {
                this.logger.warn({ phrase: phrase.id, err: error }, 'A phrase’s voice could not be told.');
            }
        }
        const { use, actions } = rules.phrase(phrase.id, text, Date.now(), trusted(speaker ?? UNKNOWN_SPEAKER));
        const keep = text !== '' && onRecord && (this.settings.keep === 'all' || use === 'request' || use === 'command');
        if (keep) {
            try {
                await this.save(phrase, text, use, speaker);
                kept.set(phrase.id, true);
            } catch (error) {
                this.logger.warn({ phrase: phrase.id, err: error }, 'A phrase could not be kept.');
            }
        }
        if (text) send({ type: 'heard', text, use, recording: keep && kept.get(phrase.id) ? phrase.id : null, speaker });
        // A line of the transcript: anything said, but Jarvis's own voice or words heard back.
        if (text && use !== 'ignored' && this.scribe)
            await this.scribe
                .heard({ at: phrase.at, text, tag: speaker, recording: kept.get(phrase.id) ? phrase.id : null, use })
                .catch((error: unknown) => this.logger.warn({ err: error }, 'A phrase could not be written.'));
        // Someone else's words: for the next request, with who said them (not an ignored voice: the TV, the radio).
        if (text && use === 'context' && speaker && (speaker.who === 'other' || (speaker.who === 'person' && !speaker.person?.ignored)))
            overheard({ name: speaker.person?.name ?? null, text: text.slice(0, HEARD_TEXT_MAX), at: phrase.at, ...scoreOf(speaker) });
        // Kept in mind (to name it, `people__recent`), and learned from.
        if (text && speaker && speaker.who !== 'jarvis' && kept.get(phrase.id) && this.people)
            await this.people
                .heard(phrase.id, text, speaker, phrase.speechMs, joined(phrase.audio, phrase.trailing))
                .catch((error: unknown) => this.logger.warn({ err: error }, 'A phrase could not be learned from.'));
        await after(actions);
    }

    /** Keeps a phrase: its audio as a WAV (as a dictation is, so a message links it), and its words and what it was beside it. */
    /** Woken: a voice engine that can't be used now is sent as a `warning` with its own key ("audio.cpp is not running."). */
    private async checkVoice(send: (message: ListenServerMessage) => void): Promise<void> {
        try {
            const problem = await this.voice.problem?.();
            if (!problem) return;
            this.logger.warn({ key: problem.key, params: problem.params }, 'Woken, but Jarvis can’t listen or speak.');
            send({ type: 'warning', key: problem.key, params: problem.params ?? {} });
        } catch (error) {
            this.logger.warn({ err: error }, 'The voice engines could not be checked.');
        }
    }

    private async save(phrase: Heard, text: string, use: PhraseUse, speaker: SpeakerTag | null): Promise<void> {
        const bytes = phrase.audio.reduce((sum, part) => sum + part.byteLength, 0);
        const pcm = Buffer.concat([wavHeader(bytes, DICTATION_SAMPLE_RATE), ...phrase.audio.map((part) => Buffer.from(part.buffer, part.byteOffset, part.byteLength))]);
        await fs.writeFile(path.join(this.dir, `${phrase.id}.wav`), pcm);
        await fs.writeFile(path.join(this.dir, `${phrase.id}.json`), `${JSON.stringify({ text, at: phrase.at.toISOString(), use, speaker, source: 'hands-free' }, null, 4)}\n`);
    }
}
