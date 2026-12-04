import { messageImagePaths } from '@jarvis/shared';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { toMono, type PcmAudio } from '../utility/speech.ts';
import {
    DEVICE_APP_MAX,
    DEVICE_IMAGE_MAX_BYTES,
    DEVICE_MESSAGES,
    DEVICE_MESSAGE_TEXT_MAX,
    DEVICE_SPEECH_CHUNK_MS,
    DEVICE_SPEECH_RATE,
    summarizeConversation,
    type Device,
    type DeviceActivity,
    type DeviceAlertAction,
    type DeviceConversation,
    type DeviceMessage,
    type HeardLine,
    type Id,
    type ListenMode,
    type ListenPlayback,
    type ListenSay,
    type ListenServerMessage,
    type MessageSpeaker,
    type MessageVoice,
    type PlaybackAction,
    type ToolCallView
} from '../types/index.ts';
import type { ConversationModel, ReplyEnd, ReplyEvents } from './conversation.ts';
import type { WorkspaceModel } from './workspace.ts';

// The voice turn on the server (docs/android.md, The socket, for the phone; docs/hands-free.md, Replies on the server).
// A browser's hands-free session is told `request` and sends it itself, and its reader speaks the reply. A paired device
// (a phone, later a satellite) has neither, so the server does both: the request goes to the last conversation opened
// through `ConversationModel`, as the bubble's would, with the device on the message; the reply is spoken sentence by
// sentence with the chosen voice and streamed on the socket as 24 kHz PCM between `say` begin and end; the reply's text
// and the conversation's last messages go to the device as they change, with the workspace images they show; and a tool
// that asks first asks aloud.

/** What Jarvis says on a device in place of the browser's short answers (the browser's are in `en.ts`). */
export const DEVICE_WORDS: Record<ListenSay, string> = { yes: 'Yes?', okay: 'Okay.', ended: 'Meeting ended.', sleeping: 'Going to sleep.' };

/** Said after a tool's question: how to answer it. */
const ASK_SUFFIX = 'Say yes or no.';

/** A reply that failed, said briefly: why, as far as the device's owner can act on it. */
export function sorry(error: AppError): string {
    if (error.key === 'api.conversation.noModel') return 'No model is chosen to answer with.';
    const name = error.params?.name;
    if (typeof name === 'string' && name) {
        // Which engine, and what to do: heard with the screen off, it should be enough to fix it.
        if (error.key === 'api.engine.notRunning') return `${name} isn’t running. Start it on Engines.`;
        if (error.key === 'api.engine.starting') return `${name} is still starting. Try again in a moment.`;
        if (error.key === 'api.engine.disabled') return `${name} is turned off.`;
        if (error.key === 'api.engine.unreachable') return `I can’t reach ${name}.`;
        if (error.key.startsWith('api.engine.')) return `${name} failed. The warning on the screen says why.`;
    }
    if (error.key.startsWith('api.engine.')) return 'I can’t reach the model.';
    return 'Sorry, the reply failed. The warning on the screen says why.';
}

/** Speech is sent at most this far ahead of where the device plays, so stop and pause act at once on what is left. */
export const SPEECH_LEAD_MS = 1000;
/** The reply's text is sent (and published) at most this often while it is written. */
const PROGRESS_MS = 150;
/** Words said on a device (not a reply's) that take longer than this are given up, so what follows isn't held. */
const SAY_TIMEOUT_MS = 30_000;
/** The most buttons from a phone held until its `welcome` (pressed while it was offline). */
const HELD_ALERTS_MAX = 50;
/** The bytes of one binary message of speech. */
const CHUNK_BYTES = ((DEVICE_SPEECH_RATE * DEVICE_SPEECH_CHUNK_MS) / 1000) * 2;

/** What a device's session needs of the conversations: `ConversationModel`. */
export type DeviceConversations = Pick<ConversationModel, 'lastOpened' | 'setLastOpened' | 'get' | 'create' | 'send' | 'approve' | 'speakMessage'>;

/** A device's reply as it is written, for the open screens (the event stream's `reply`): they show it live, and can answer its tool's question. */
export interface LiveReply {
    conversation: Id;
    text: string;
    thinking: string;
    tools: ToolCallView[];
    /** The reply's text has ended: the screens load the conversation again. */
    done: boolean;
}

/** A device's session as the `android` notification channel reaches it: which device, and how to send it a message. */
export interface DeviceLink {
    readonly device: { id: Id; name: string; kind: Device['kind'] };
    send(message: ListenServerMessage): void;
}

/**
 * The `android` notification channel (channels/android.ts), as devices' sessions reach it: a session is told to it once
 * its `welcome` is sent (it is then sent the timers and alarms coming, and the notifications still waiting), gone when
 * it closes, and the phone's ⏹ Stop, 💤 Snooze and ✓ Got it (`alert`) go to it.
 */
export interface DeviceAlerts {
    connected(link: DeviceLink): void;
    disconnected(link: DeviceLink): void;
    alert(link: DeviceLink, id: string, action: DeviceAlertAction): void;
}

/** What the listen model needs for devices' sessions. Absent: a device's session is treated as a browser's. */
export interface ListenDevices {
    /** The device as it is kept now (whether its owner's voice is trained); null once removed. */
    device(id: Id): Promise<Device | null>;
    /** The device said hello: seen now, running this app version. */
    seen(id: Id, app?: string): Promise<void>;
    /** The newest app the server has for devices (docs/devices.md, The APK); null: none. */
    appVersion(): Promise<string | null>;
    /** The conversations: a getter, as they are made after the listen model. */
    conversations(): DeviceConversations;
    /** A few words in the chosen voice and speed (`cache`: from the speech cache). */
    say(text: string, signal: AbortSignal, cache: boolean): Promise<PcmAudio>;
    /** A device's reply, as it is written, to the open screens. */
    publish?(reply: LiveReply): void;
    /** The `android` notification channel; absent when it is off. */
    alerts?: DeviceAlerts;
    /** The workspace's images, sent to the device as its messages and reply show them (docs/android.md, Images); absent: none are. */
    images?: Pick<WorkspaceModel, 'imageInfo' | 'image'>;
}

/** A sentence to say: its words, its speech (on its way), and whether it is part of a reply (a line of the transcript). */
interface Sentence {
    text: string;
    audio: Promise<PcmAudio | null>;
    reply: boolean;
}

/** What the speech stream needs from its session. */
interface SpeechContext {
    send(message: ListenServerMessage): void;
    sendAudio(pcm: Buffer): void;
    /** A sentence's speech starts: its echo is known, and a reply's is a line of the transcript. */
    saying(text: string, reply: boolean): void;
    /** What is being said changed (playing, paused, idle). */
    changed(): void;
}

/**
 * What Jarvis says on a device: sentences in order, each as `say` begin, its speech in 100 ms binary messages, `say` end.
 * Sent in step with the device's playing, at most `SPEECH_LEAD_MS` ahead, so pausing holds what is left here and stopping
 * drops it. One sentence at a time.
 */
export class DeviceSpeech {
    private readonly ctx: SpeechContext;
    private queue: Sentence[] = [];
    /** Bumped by `stop`: what was under way stops. */
    private generation = 0;
    private running = false;
    private paused = false;
    /** Called when a pause ends (or a stop). */
    private resumed: (() => void) | null = null;
    private seq = 0;
    /** When the speech sent so far ends at the device, on this clock (ms). */
    private playsUntil = 0;
    /** Paused: how much speech the device was still holding. */
    private heldMs = 0;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    /** Aborted by `stop`: the words being said for this stream (a reply's speech has its own signal). */
    private controller = new AbortController();
    private over = false;

    constructor(ctx: SpeechContext) {
        this.ctx = ctx;
    }

    /** Playing (sentences waiting, being sent, or still playing at the device), paused, or idle. */
    get state(): ListenPlayback {
        if (this.paused) return 'paused';
        return this.queue.length > 0 || this.running || Date.now() < this.playsUntil ? 'playing' : 'idle';
    }

    /** Sentences waiting or being sent: what is sent now would hold up their speech. */
    get sending(): boolean {
        return this.queue.length > 0 || this.running;
    }

    /** Aborted when what is said is stopped: for the words being said now. */
    get signal(): AbortSignal {
        return this.controller.signal;
    }

    /** One more sentence, after the others. */
    add(sentence: Sentence): void {
        if (this.over) return;
        this.queue.push(sentence);
        this.ctx.changed();
        void this.pump();
    }

    /** Holds it: the device is told, and nothing more is sent until `resume`. False when nothing is being said. */
    pause(): boolean {
        if (this.paused || this.state === 'idle') return false;
        this.paused = true;
        this.heldMs = Math.max(0, this.playsUntil - Date.now());
        this.clearIdle();
        this.ctx.send({ type: 'playback', action: 'pause' });
        this.ctx.changed();
        return true;
    }

    /** Goes on from where it was held. */
    resume(): void {
        if (!this.paused) return;
        this.paused = false;
        this.playsUntil = Date.now() + this.heldMs;
        this.ctx.send({ type: 'playback', action: 'resume' });
        this.wake();
        this.scheduleIdle();
        this.ctx.changed();
    }

    /**
     * Drops what is left: the sentences waiting, the one being sent, and what the device holds (it is told `stop` when
     * something was being said, or always with `tell`).
     */
    stop(tell = false): void {
        const sounding = tell || this.state !== 'idle';
        this.generation++;
        this.controller.abort();
        this.controller = new AbortController();
        this.queue = [];
        this.paused = false;
        this.playsUntil = Date.now();
        this.wake();
        this.clearIdle();
        if (sounding) this.ctx.send({ type: 'playback', action: 'stop' });
        this.ctx.changed();
    }

    /** The session ended: nothing more is sent. */
    end(): void {
        this.over = true;
        this.generation++;
        this.controller.abort();
        this.queue = [];
        this.wake();
        this.clearIdle();
    }

    private wake(): void {
        const resumed = this.resumed;
        this.resumed = null;
        resumed?.();
    }

    private async pump(): Promise<void> {
        if (this.running || this.over) return;
        this.running = true;
        const generation = this.generation;
        try {
            while (this.queue.length > 0 && generation === this.generation) {
                const sentence = this.queue[0]!;
                const audio = await sentence.audio.catch(() => null);
                if (generation !== this.generation) return;
                this.queue.shift();
                if (!audio || audio.pcm.length < 2) continue;
                const pcm = toMono(audio, DEVICE_SPEECH_RATE).pcm;
                const seq = this.seq++;
                this.ctx.saying(sentence.text, sentence.reply);
                this.ctx.send({ type: 'say', begin: { seq, text: sentence.text } });
                this.ctx.changed();
                for (let at = 0; at < pcm.length; at += CHUNK_BYTES) {
                    await this.ready(generation);
                    if (generation !== this.generation) return;
                    const chunk = pcm.subarray(at, Math.min(pcm.length, at + CHUNK_BYTES));
                    this.ctx.sendAudio(chunk);
                    this.playsUntil = Math.max(this.playsUntil, Date.now()) + (chunk.length / 2 / DEVICE_SPEECH_RATE) * 1000;
                }
                this.ctx.send({ type: 'say', end: { seq } });
            }
        } finally {
            this.running = false;
            if (!this.over) {
                // Stopped while it waited: what was added since is said now.
                if (this.queue.length > 0) void this.pump();
                this.scheduleIdle();
                this.ctx.changed();
            }
        }
    }

    /** Waits until the next piece may be sent: not paused, and the device less than `SPEECH_LEAD_MS` from the end of what it has. */
    private async ready(generation: number): Promise<void> {
        for (;;) {
            if (generation !== this.generation) return;
            if (this.paused) {
                await new Promise<void>((resolve) => (this.resumed = resolve));
                continue;
            }
            const wait = this.playsUntil - SPEECH_LEAD_MS - Date.now();
            if (wait <= 0) return;
            await new Promise((resolve) => setTimeout(resolve, wait).unref());
        }
    }

    /** When the device has played what it was sent, what is said is idle: the session is told. */
    private scheduleIdle(): void {
        this.clearIdle();
        const left = this.playsUntil - Date.now();
        if (this.paused || left <= 0) return;
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            this.ctx.changed();
        }, left + 5);
        this.idleTimer.unref();
    }

    private clearIdle(): void {
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = null;
    }
}

/** A request said on the device, as the rules made it: the words, the recordings they were said in, who said them, and what others said. */
export interface DeviceRequest {
    text: string;
    recordings: Id[];
    speaker?: MessageSpeaker;
    voice?: MessageVoice;
    heard: HeardLine[];
}

/** The reply being written for the device. */
interface Turn {
    controller: AbortController;
    /** Known once the message is saved. */
    conversation: Id | null;
    text: string;
    thinking: string;
    tools: ToolCallView[];
    /** Its text is still being written. */
    writing: boolean;
    /** It failed (said, and sent as `warning`): no longer thinking. */
    failed: boolean;
    timer: ReturnType<typeof setTimeout> | null;
}

/** What a device's session receives from the listen model's session. */
export interface DeviceSessionContext {
    device: Device;
    logger: Logger;
    devices: ListenDevices;
    send(message: ListenServerMessage): void;
    sendAudio(pcm: Buffer): void;
    /** What Jarvis is doing for the device changed: writing a reply, and saying something (or holding it). */
    activity(writing: boolean, playback: ListenPlayback): void;
    /** The device's activity (`activityFor`) changed: `state` is sent again. */
    state(): void;
    /** A sentence about to be said: its echo is known; a reply's is a line of the transcript. */
    saying(text: string, reply: boolean): void;
    /** A tool is asking first on this device, or no longer: a yes or a no by voice answers it. */
    asking(on: boolean): void;
    /** The mode, and awake or asleep, for `welcome`. */
    listening(): { mode: ListenMode; awake: boolean };
}

/** A message's text, cut for a phone's screen. */
function cut(text: string): string {
    return text.length > DEVICE_MESSAGE_TEXT_MAX ? `${text.slice(0, DEVICE_MESSAGE_TEXT_MAX - 1)}…` : text;
}

/** A tool's summary as a spoken question: "Send the mail to Bob? Say yes or no." */
export function question(summary: string): string {
    const plain = summary.replace(/\s+/g, ' ').replace(/[\s.!?…:;,]+$/u, '');
    return `${plain}? ${ASK_SUFFIX}`;
}

/**
 * A paired device's side of a hands-free session (docs/android.md): `hello` and `welcome`, the requests sent to the last
 * conversation opened, the reply written to the device and the screens and spoken on the socket, interrupting acting on
 * that speech, the conversation's last messages, and tools that ask first asking aloud.
 */
export class DeviceSession {
    private readonly ctx: DeviceSessionContext;
    private readonly logger: Logger;
    private readonly speech: DeviceSpeech;
    private device: Device;
    /** What the device's player says it is doing. */
    private reported: ListenPlayback = 'idle';
    private turn: Turn | null = null;
    /** The tool asking first, in which conversation, waiting for an answer. */
    private asked: { conversation: Id; id: string } | null = null;
    /** A `say` begin was sent and the device hasn't played it all yet (nor was it stopped): speaking. */
    private sounding = false;
    /** The activity last told (the rules', and the device's), and the conversation last sent: each only when it changes. */
    private lastActivity = '';
    private lastShown = '';
    private lastConversation = '';
    private over = false;
    /** Told to the notification channel (after `welcome`). */
    private linked = false;
    /** Each workspace image sent on this socket, as it was then (`<bytes>:<mtime>`, or `missing`): sent once, again once it changed. */
    private readonly sentImages = new Map<string, string>();
    /** The images to check and send, once nothing is waiting to be said. */
    private readonly imageQueue = new Set<string>();
    private sendingImages = false;
    /** The phone's buttons sent before `welcome`: passed on then. */
    private readonly held: [string, DeviceAlertAction][] = [];
    /** This session, as the notification channel sends to it. */
    readonly link: DeviceLink;

    constructor(ctx: DeviceSessionContext) {
        this.ctx = ctx;
        this.device = ctx.device;
        this.logger = ctx.logger;
        const device = ctx.device;
        this.link = { device: { id: device._id, name: device.name, kind: device.kind }, send: (message) => this.send(message) };
        this.speech = new DeviceSpeech({
            send: (message) => this.send(message),
            sendAudio: (pcm) => {
                if (!this.over) ctx.sendAudio(pcm);
            },
            saying: (text, reply) => {
                // Speaking from this sentence's `say` begin (sent next, then `changed`).
                this.sounding = true;
                ctx.saying(text, reply);
            },
            changed: () => this.changed()
        });
    }

    /**
     * Until the owner's voice is trained on this device, a press of its button is the proof: what is said while it is
     * awake (in `button` or `hold`) counts as the owner's, whatever the voiceprint says (docs/android.md, Decided).
     */
    get trustsPress(): boolean {
        return !this.device.voiceTrained;
    }

    /**
     * What Jarvis is doing for the device, for its `state` (docs/android.md, The socket, for the phone): saying something,
     * from its first `say` begin until the device has played it all (or it was stopped); writing the reply to a request with
     * nothing of it sounding, unless it failed or waits on a tool's question (the owner is to answer); else listening while
     * awake, idle asleep. Speaking and thinking show asleep too: in `hold`, the reply comes after the button is let go.
     */
    activityFor(awake: boolean): DeviceActivity {
        if (this.sounding) return 'speaking';
        const turn = this.turn;
        if (turn && !turn.controller.signal.aborted && !turn.failed && !this.asked) return 'thinking';
        return awake ? 'listening' : 'idle';
    }

    /** `hello`: the app's version noted, and `welcome` with where things stand. */
    async hello(message: { app?: unknown; firmware?: unknown }): Promise<void> {
        const said = typeof message.app === 'string' ? message.app : typeof message.firmware === 'string' ? message.firmware : '';
        const app = said.trim().slice(0, DEVICE_APP_MAX) || undefined;
        try {
            await this.ctx.devices.seen(this.device._id, app);
            this.device = (await this.ctx.devices.device(this.device._id)) ?? this.device;
        } catch (error) {
            this.logger.warn({ err: error, deviceId: this.device._id }, 'The device’s hello could not be noted.');
        }
        const appVersion = await this.ctx.devices.appVersion().catch(() => null);
        const shown = await this.conversation();
        this.lastConversation = JSON.stringify(shown);
        this.send({ type: 'welcome', device: { id: this.device._id, name: this.device.name }, ...this.ctx.listening(), appVersion, ...shown });
        this.queueImages(shown.messages, true);
        // Then the notifications' part (the `android` channel), once a session: the buttons pressed on the phone while it
        // was offline first (sent as it connects), so what they ended isn't sent to it again; then the alarms coming, and
        // what still waits.
        const alerts = this.ctx.devices.alerts;
        if (!this.linked && !this.over && alerts) {
            this.linked = true;
            for (const [id, action] of this.held.splice(0)) alerts.alert(this.link, id, action);
            alerts.connected(this.link);
        }
    }

    /** ⏹ Stop, 💤 Snooze or ✓ Got it pressed on the phone: to the notification channel (ignored when it is off); held until `welcome`. */
    alert(id: string, action: DeviceAlertAction): void {
        if (this.over || !this.ctx.devices.alerts) return;
        if (this.linked) this.ctx.devices.alerts.alert(this.link, id, action);
        else if (this.held.length < HELD_ALERTS_MAX) this.held.push([id, action]);
    }

    /**
     * Sends the conversation and its last messages, unless the device has them as they are, then the images they show that
     * it doesn't have as they are. `force`: it asked (the page opened, and has none of them), so all are sent again.
     */
    async sendConversation(force = false): Promise<void> {
        const shown = await this.conversation();
        const key = JSON.stringify(shown);
        if (!force && key === this.lastConversation) return;
        this.lastConversation = key;
        if (force) this.sentImages.clear();
        this.send({ type: 'conversation', ...shown });
        this.queueImages(shown.messages, true);
    }

    /** The device's player says what it is doing. */
    reportPlayback(state: ListenPlayback): void {
        this.reported = state;
        this.changed();
    }

    /** A request heard on the device: to the last conversation opened (none: a new one, which becomes the last opened). */
    request(request: DeviceRequest): void {
        // The rules stopped what was going on first; a turn still writing is stopped now.
        this.turn?.controller.abort();
        const turn: Turn = { controller: new AbortController(), conversation: null, text: '', thinking: '', tools: [], writing: true, failed: false, timer: null };
        this.turn = turn;
        this.changed();
        void this.run(turn, request)
            .catch((error: unknown) => {
                if (turn.controller.signal.aborted) return;
                const failure = error instanceof AppError ? error : new AppError(StatusCode.ServerError, 'api.conversation.replyFailed', { cause: error });
                this.logger.warn({ err: error, deviceId: this.device._id }, 'A device’s request could not be sent.');
                this.failed(turn, failure);
            })
            .finally(() => {
                turn.writing = false;
                if (turn.timer) clearTimeout(turn.timer);
                if (this.turn === turn) this.turn = null;
                this.changed();
            });
    }

    /** Pause, resume, stop (what is said, and the reply being written) or say the last reply again: on this device's speech. */
    playback(action: PlaybackAction): void {
        if (action === 'pause') this.speech.pause();
        else if (action === 'resume') this.speech.resume();
        else if (action === 'stop') this.stop(false);
        else void this.repeat();
    }

    /**
     * A control from the device (a press while Jarvis speaks, the page's buttons). `stop` stops for good: what is being said
     * and queued is dropped, the reply being written stops (saved as it was, as the screens' Stop does), and the device is
     * told `playback` `stop` whatever it holds; nothing is held, so a `continue` after it has nothing to go on with. Unlike
     * the phrase "stop", which only holds what is said (docs/hands-free.md, Interrupting).
     */
    control(action: 'stop' | 'continue' | 'repeat'): void {
        if (action === 'continue') this.playback('resume');
        else if (action === 'repeat') this.playback('repeat');
        else this.stop(true);
    }

    /** Stops what is said and the reply being written (`tell`: the device is told `stop` even if nothing seemed to be playing). */
    private stop(tell: boolean): void {
        // The device drops what it holds on `stop`: nothing sounds from now on.
        this.sounding = false;
        this.reported = 'idle';
        this.turn?.controller.abort();
        this.speech.stop(tell);
        this.changed();
    }

    /** One of Jarvis's short answers ("Okay.", "Yes?"), said on the device. */
    sayWord(what: ListenSay): void {
        this.say(DEVICE_WORDS[what], true);
    }

    /** A new conversation (`new`, or "new conversation"): the next request starts one, and it is the last opened everywhere. */
    async newConversation(): Promise<void> {
        try {
            await this.ctx.devices.conversations().setLastOpened(null);
        } catch (error) {
            this.logger.warn({ err: error }, 'A new conversation could not be started.');
        }
        await this.sendConversation();
    }

    /** The answer to the tool asking first: from the device (`answer`, its id) or by voice (null: the one asking now). */
    answer(id: string | null, yes: boolean): void {
        const asked = this.asked;
        if (!asked || (id !== null && id !== asked.id)) return;
        try {
            this.ctx.devices.conversations().approve(asked.conversation, asked.id, yes);
        } catch (error) {
            // Answered on a screen first, or no longer waiting: the tool's next step says so.
            this.logger.debug({ err: error }, 'A device’s answer came too late.');
        }
    }

    /** The socket closed: the reply being written stops (as a browser closing its stream stops it), and nothing more is sent. */
    end(): void {
        this.over = true;
        if (this.linked) this.ctx.devices.alerts?.disconnected(this.link);
        this.speech.end();
        this.turn?.controller.abort();
        if (this.turn?.timer) clearTimeout(this.turn.timer);
    }

    private send(message: ListenServerMessage): void {
        if (!this.over) this.ctx.send(message);
    }

    /** Some words to say after what is being said (`cache`: the same few words, kept in the speech cache). */
    private say(text: string, cache: boolean): void {
        const audio = this.ctx.devices.say(text, AbortSignal.any([this.speech.signal, AbortSignal.timeout(SAY_TIMEOUT_MS)]), cache).catch((error: unknown) => {
            if (this.speech.signal.aborted) return null;
            this.logger.warn({ err: error, text }, 'Words could not be said on the device.');
            // Not heard, so shown: why Jarvis is silent ("audio.cpp is not running.").
            if (error instanceof AppError) this.send({ type: 'warning', key: error.key, params: error.params ?? {} });
            return null;
        });
        this.speech.add({ text, audio, reply: false });
    }

    /**
     * The workspace images Jarvis's messages show (docs/android.md, Images), to send after the message that shows them.
     * `recheck`: one already sent is looked at again, and sent again if it changed (a reply as it is written only adds new ones).
     */
    private queueImages(messages: { role: string; text: string }[], recheck: boolean): void {
        if (!this.ctx.devices.images) return;
        for (const message of messages) {
            if (message.role !== 'assistant') continue;
            for (const path of messageImagePaths(message.text)) if (recheck || !this.sentImages.has(path)) this.imageQueue.add(path);
        }
        void this.sendImages();
    }

    /**
     * Sends the images queued, one at a time, while nothing is waiting to be said: an image is one big text message, which
     * would hold up the speech behind it, so it goes between what is said (`changed` goes on once speech is sent).
     */
    private async sendImages(): Promise<void> {
        const images = this.ctx.devices.images;
        if (this.sendingImages || !images) return;
        this.sendingImages = true;
        try {
            for (const path of this.imageQueue) {
                if (this.over || this.speech.sending) return;
                this.imageQueue.delete(path);
                const image = await this.readImage(images, path);
                if (!image || this.over) continue;
                // Speech started meanwhile: after it.
                if (this.speech.sending) {
                    this.imageQueue.add(path);
                    return;
                }
                this.sentImages.set(path, image.key);
                this.send(image.message);
            }
        } finally {
            this.sendingImages = false;
        }
    }

    /** An image as the device is to be sent it, with what it is now; null when the device has it as it is. */
    private async readImage(images: NonNullable<ListenDevices['images']>, path: string): Promise<{ key: string; message: ListenServerMessage } | null> {
        try {
            const info = await images.imageInfo(path);
            const key = `${info.bytes}:${info.updatedAt.getTime()}`;
            if (this.sentImages.get(path) === key) return null;
            if (info.bytes > DEVICE_IMAGE_MAX_BYTES) return { key, message: { type: 'image', path, missing: true } };
            const { type, bytes } = await images.image(path);
            return { key, message: { type: 'image', path, mime: type, data: bytes.toString('base64') } };
        } catch (error) {
            // Not there, not an image, outside the workspace: shown as missing.
            if (!(error instanceof AppError)) this.logger.warn({ err: error, path }, 'A workspace image could not be read for the device.');
            return this.sentImages.get(path) === 'missing' ? null : { key: 'missing', message: { type: 'image', path, missing: true } };
        }
    }

    /** Tells the session what Jarvis is doing for the device, when it changed. */
    private changed(): void {
        if (this.over) return;
        if (this.imageQueue.size > 0 && !this.speech.sending) void this.sendImages();
        const writing = this.turn?.writing === true;
        let playback = this.speech.state;
        if (playback === 'idle' && this.reported === 'playing') playback = 'playing';
        // Played it all: nothing left to send, and the device has said it is idle.
        if (this.sounding && this.speech.state === 'idle' && this.reported === 'idle') this.sounding = false;
        const key = `${writing}:${playback}`;
        if (key !== this.lastActivity) {
            this.lastActivity = key;
            this.ctx.activity(writing, playback);
        }
        const shown = this.activityFor(true);
        if (shown !== this.lastShown) {
            this.lastShown = shown;
            this.ctx.state();
        }
    }

    /** The conversation the device talks into, and its last messages. */
    private async conversation(): Promise<{ conversation: DeviceConversation | null; messages: DeviceMessage[] }> {
        const conversations = this.ctx.devices.conversations();
        const id = await conversations.lastOpened().catch(() => null);
        const found = id === null ? null : await conversations.get(id).catch(() => null);
        if (!found) return { conversation: null, messages: [] };
        return {
            conversation: { id: found._id, title: found.title || summarizeConversation(found).preview },
            messages: found.messages
                .slice(-DEVICE_MESSAGES)
                .map((message) => ({ id: message._id, role: message.role, text: cut(message.text), ...(message.device ? { device: { id: message.device.id, name: message.device.name } } : {}) }))
        };
    }

    /** Sends the request and follows its reply: the text to the device and the screens, its sentences spoken, a question asked. */
    private async run(turn: Turn, request: DeviceRequest): Promise<void> {
        const conversations = this.ctx.devices.conversations();
        const input = {
            text: request.text,
            ...(request.recordings.length ? { dictations: request.recordings } : {}),
            ...(request.speaker ? { speaker: request.speaker } : {}),
            ...(request.voice ? { voice: request.voice } : {}),
            ...(request.heard.length ? { heard: request.heard } : {}),
            device: { id: this.device._id, name: this.device.name },
            speak: true
        };
        let created = false;
        const events: ReplyEvents = {
            saved: (_message, conversationId) => {
                turn.conversation = conversationId;
                // A new one is the last opened: the screens move to it, and the device is sent it.
                if (created) void conversations.setLastOpened(conversationId).catch((error: unknown) => this.logger.warn({ err: error }, 'The new conversation could not be made the last opened.'));
                this.progress(turn, true);
            },
            delta: (text) => {
                turn.text += text;
                this.progress(turn);
            },
            thinking: (text) => {
                turn.thinking += text;
                this.progress(turn);
            },
            tool: (call) => {
                const at = turn.tools.findIndex((shown) => shown.id === call.id && shown.round === call.round);
                if (at >= 0) turn.tools.splice(at, 1, call);
                else turn.tools.push(call);
                this.toolCall(turn, call);
                this.progress(turn, true);
            },
            audio: (audio) => this.speech.add({ text: audio.text, reply: true, audio: Promise.resolve({ rate: audio.rate, channels: audio.channels, pcm: Buffer.from(audio.pcm, 'base64') }) }),
            audioError: (error) => this.send({ type: 'warning', key: error.key, params: error.params ?? {} }),
            written: (end) => this.written(turn, end)
        };
        const last = await conversations.lastOpened();
        const signal = turn.controller.signal;
        if (last === null) {
            created = true;
            await conversations.create(input, events, signal);
        } else {
            try {
                await conversations.send(last, input, events, signal);
            } catch (error) {
                // Deleted as it was said: a new one.
                if (!(error instanceof AppError && error.key === 'api.conversation.notFound') || turn.conversation !== null) throw error;
                created = true;
                await conversations.create(input, events, signal);
            }
        }
        await this.sendConversation();
    }

    /** The reply's text ended: the device and the screens are told, and a failure is said. */
    private written(turn: Turn, end: ReplyEnd): void {
        turn.writing = false;
        this.progress(turn, true);
        this.changed();
        if (end.error && !turn.controller.signal.aborted) this.failed(turn, end.error);
        void this.sendConversation();
    }

    /** A reply that failed: no longer thinking, said briefly, and sent as `warning` with its key, as the browser shows it. */
    private failed(turn: Turn, error: AppError): void {
        turn.failed = true;
        this.changed();
        this.say(sorry(error), true);
        this.send({ type: 'warning', key: error.key, params: error.params ?? {} });
    }

    /** A tool call started, waits or ended: a question asked aloud, or settled. */
    private toolCall(turn: Turn, call: ToolCallView): void {
        if (call.status === 'waiting' && call.approval && turn.conversation !== null) {
            this.asked = { conversation: turn.conversation, id: call.id };
            this.ctx.asking(true);
            // Waiting on the owner's answer: listening, not thinking.
            this.changed();
            this.say(question(call.approval.summary), false);
            this.send({ type: 'ask', id: call.id, text: call.approval.summary });
            return;
        }
        if (this.asked?.id !== call.id || call.status === 'waiting') return;
        this.asked = null;
        this.ctx.asking(false);
        // Answered: the reply goes on (thinking again while it is written).
        this.changed();
        const decision = call.approval?.decision;
        this.send({ type: 'answered', id: call.id, yes: decision === 'allowed' ? true : decision === 'denied' ? false : null });
    }

    /** The reply so far, to the device and the screens: at most every `PROGRESS_MS`, or now. */
    private progress(turn: Turn, now = false): void {
        if (turn.conversation === null || this.over) return;
        const flush = () => {
            turn.timer = null;
            if (this.over || turn.conversation === null) return;
            this.send({ type: 'reply', conversation: turn.conversation, text: turn.text, done: !turn.writing });
            this.queueImages([{ role: 'assistant', text: turn.text }], false);
            this.ctx.devices.publish?.({ conversation: turn.conversation, text: turn.text, thinking: turn.thinking, tools: [...turn.tools], done: !turn.writing });
        };
        if (now) {
            if (turn.timer) clearTimeout(turn.timer);
            flush();
            return;
        }
        if (turn.timer) return;
        turn.timer = setTimeout(flush, PROGRESS_MS);
        turn.timer.unref();
    }

    /** "Say that again": the last reply of the conversation, said again. */
    private async repeat(): Promise<void> {
        this.speech.stop();
        const conversations = this.ctx.devices.conversations();
        const signal = this.speech.signal;
        try {
            const id = await conversations.lastOpened();
            if (id === null) return;
            const reply = (await conversations.get(id)).messages.filter((message) => message.role === 'assistant' && message.text).at(-1);
            if (!reply || signal.aborted) return;
            await conversations.speakMessage(
                id,
                reply._id,
                {
                    audio: (audio) => this.speech.add({ text: audio.text, reply: false, audio: Promise.resolve({ rate: audio.rate, channels: audio.channels, pcm: Buffer.from(audio.pcm, 'base64') }) })
                },
                signal
            );
        } catch (error) {
            if (signal.aborted) return;
            this.logger.warn({ err: error }, 'The last reply could not be said again.');
            if (error instanceof AppError) this.send({ type: 'warning', key: error.key, params: error.params ?? {} });
        }
    }
}
