import { ref, shallowRef, type Ref } from 'vue';
import type {
    HeardLine as Overheard,
    Id,
    ListenClientMessage,
    ListenMode,
    MessageSpeaker,
    MessageVoice,
    ListenMessage,
    ListenPlayback,
    ListenState,
    PhraseUse,
    PlaybackAction,
    SpeakerTag
} from '@jarvis/api';
import { has, t, type TranslationKey } from '../i18n/index.ts';
import { playChime, type ChimeKind } from './chime.ts';
import { WORKLET, microphoneError, pcmWorkletUrl } from './dictation.ts';
import { audioConstraints } from './microphones.ts';

// Hands-free in the browser (docs/hands-free.md): the microphone kept open, its sound sent as dictation's is (16 kHz mono
// 16-bit, 100 ms at a time) over the hands-free socket, and what the server decides carried out: a request sent to Jarvis,
// a word said back, a new conversation, what Jarvis is saying turned down, paused or stopped. The browser decides nothing;
// it says what it is doing (writing a reply, saying something) and the sentences it says, so the server knows Jarvis's
// own voice when the microphone hears it.
//
// The modes (docs/hands-free.md, Modes): in `wake` the microphone stays open. In `button` and `hold` Jarvis is asleep
// until the button (the bubble, its ear button, or the key) wakes it: asleep, the microphone is really stopped (its tracks
// ended, so the browser's in-use light goes off) while the socket and the audio graph stay, so waking opens it again at
// once. A rising chime on waking, a falling one on going to sleep.
/** Off; opening the microphone and the socket; listening; waiting for a click (the browser holds the sound until one); paused while a dictation has the microphone. */
export type HandsFreeStatus = 'off' | 'starting' | 'listening' | 'waiting' | 'paused';

/** A phrase as the panel shows it. */
export interface HeardLine {
    text: string;
    use: PhraseUse;
    /** Who said it; null when voices aren't told apart. */
    speaker: SpeakerTag | null;
}

/** What hands-free does with what the server decides. */
export interface HandsFreeActions {
    /** Send this to Jarvis, with the recordings it was said in, who said it (when not the owner) and what others said nearby. */
    request(text: string, recordings: Id[], about: { speaker?: MessageSpeaker; voice?: MessageVoice; heard: Overheard[] }): void;
    /** Say a short word back ("Yes?", "Okay."). */
    say(text: string): void;
    /** Start a new conversation. */
    newConversation(): void;
    /** Do this to what Jarvis is saying (or, `stop`, writing too). */
    playback(action: PlaybackAction): void;
}

/** What it needs: the socket (`api.listen.open`), and, for the tests, the microphone, the audio context and the chimes. */
export interface HandsFreeDeps {
    open(): Promise<WebSocket>;
    microphone?(): Promise<MediaStream>;
    audioContext?(): AudioContext;
    /** Waits before reconnecting a socket that dropped. */
    delay?(ms: number): Promise<void>;
    /** Plays a chime; by default made with Web Audio on the session's audio context. */
    chime?(kind: ChimeKind): void;
}

/** Where this device's choice of mode is remembered (it overrides `listen.mode`). */
export const MODE_KEY = 'jarvis.handsFree.mode';
const MODES: readonly ListenMode[] = ['wake', 'button', 'hold'];

/** This device's mode, as remembered; null when it has made no choice (the config's `listen.mode` applies). */
export function loadMode(storage: Pick<Storage, 'getItem'> | null): ListenMode | null {
    try {
        const value = storage?.getItem(MODE_KEY) ?? null;
        return MODES.includes(value as ListenMode) ? (value as ListenMode) : null;
    } catch {
        return null;
    }
}

/** Remembers this device's mode. */
export function saveMode(storage: Pick<Storage, 'setItem'> | null, mode: ListenMode): void {
    try {
        storage?.setItem(MODE_KEY, mode);
    } catch {
        // Kept until reload.
    }
}

/** A key event as the button needs it. */
export interface ButtonKeyEvent {
    key: string;
    code: string;
    repeat: boolean;
    target: EventTarget | null;
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
}

/** The input types that are not typed into. */
const NOT_TYPED = new Set(['button', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'reset', 'submit']);

/** Whether `target` is somewhere text is typed: a text box, a text area, a list, or anything editable. */
export function isTyping(target: EventTarget | null): boolean {
    const element = target as (HTMLElement & { type?: string }) | null;
    if (!element || typeof element.tagName !== 'string') return false;
    const tag = element.tagName.toLowerCase();
    if (tag === 'textarea' || tag === 'select') return true;
    if (tag === 'input') return !NOT_TYPED.has((element.type ?? 'text').toLowerCase());
    return element.isContentEditable === true || element.closest?.('[contenteditable]:not([contenteditable="false"])') != null;
}

/** Whether the event is `key` (`listen.key`): by its name ("F9", " ") or its code ("F9", "Space"), case aside. */
export function isButtonKey(event: Pick<ButtonKeyEvent, 'key' | 'code'>, key: string): boolean {
    const wanted = key.toLowerCase();
    return event.key?.toLowerCase() === wanted || event.code?.toLowerCase() === wanted;
}

/** The names `listen.key` gives mouse buttons, by `MouseEvent.button`: the middle one (the wheel). */
const MOUSE_BUTTONS: Record<number, string> = { 1: 'MouseMiddle' };

/** A mouse button press or release as a key event (its name for both `key` and `code`), or null for a button with no name (left, right). */
export function mouseButtonKey(event: Pick<MouseEvent, 'button' | 'target' | 'ctrlKey' | 'altKey' | 'metaKey'>): ButtonKeyEvent | null {
    const name = MOUSE_BUTTONS[event.button];
    return name ? { key: name, code: name, repeat: false, target: event.target, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey } : null;
}

/** The last phrases kept for the panel. */
const HEARD_LINES = 6;
/** How long before a dropped socket is opened again. */
const RECONNECT_MS = 2000;

/** The words Jarvis says back, by what the server asks for. */
const SAY_TEXT: Record<Extract<ListenMessage, { type: 'say' }>['what'], TranslationKey> = {
    yes: 'ui.handsFree.yes',
    okay: 'ui.handsFree.okay',
    ended: 'ui.handsFree.meetingEnded',
    sleeping: 'ui.handsFree.sleeping'
};

/** A sentence for a server's error message (an i18n key and its values). */
function serverError(key: string, params: Record<string, string | number>): string {
    return has(key) ? t(key, params) : t('api.error.unknown');
}

export class HandsFree {
    readonly status: Ref<HandsFreeStatus> = ref('off');
    /** Idle (listening for the name) or in a conversation. */
    readonly state: Ref<ListenState> = ref('idle');
    readonly nameOnly = ref(false);
    /** When the conversation ends unless followed up; null when it isn't waiting. */
    readonly followUpEndsAt = ref<number | null>(null);
    /** Someone is talking now. */
    readonly speech = ref(false);
    /** The words of the phrase being said. */
    readonly hearing = ref('');
    /** The last phrases heard, newest last. */
    readonly heard = shallowRef<HeardLine[]>([]);
    /** Why it stopped, or a phrase that went wrong; '' when all is well. */
    readonly error = ref('');
    /** How a conversation starts and ends: this device's choice, or the server's (`listen.mode`). */
    readonly mode = ref<ListenMode>('wake');
    /** Awake: listening (always in `wake` mode); asleep in `button` and `hold`, the microphone closed. */
    readonly awake = ref(true);
    /** The key that is the button (`listen.key`). */
    readonly key = ref('F9');
    /** The button (or a tap) made the next phrase for Jarvis without its name (`wake` mode), until something is heard. */
    readonly forYou = ref(false);
    private readonly deps: HandsFreeDeps;
    private readonly actions: HandsFreeActions;
    private stream: MediaStream | null = null;
    private context: AudioContext | null = null;
    private node: AudioWorkletNode | null = null;
    private socket: WebSocket | null = null;
    /** Turned on (it goes on listening, reconnecting, until turned off). */
    private wanted = false;
    /** A dictation has the microphone. */
    private held = false;
    /** Increased by each start and end, so a start overtaken by an end gives up. */
    private run = 0;
    /** What the browser is doing, told to the server when it changes and whenever the socket opens. */
    private activity: { writing: boolean; playback: ListenPlayback } = { writing: false, playback: 'idle' };
    private resumeOnGesture: (() => void) | null = null;
    /** The microphone's sound into the audio graph, while it is open. */
    private source: MediaStreamAudioSourceNode | null = null;
    /** Increased by each opening and closing of the microphone, so an opening overtaken by a closing gives up. */
    private micRun = 0;
    /** The mode this device chose (told to the server whenever the socket opens); null: the server's. */
    private chosen: ListenMode | null = null;
    /** The mode is known: this device chose one, or the server said. Until then the microphone waits. */
    private known = false;
    /** Pressed here, the server not yet agreeing: awake (true) or asleep (false). Its older `state` is not taken. */
    private expecting: boolean | null = null;
    /** The key is held down. */
    private keyHeld = false;
    /** Turned on by the ear button in `button` mode: it wakes once the server is ready. */
    private wakeSoon = false;

    constructor(deps: HandsFreeDeps, actions: HandsFreeActions) {
        this.deps = deps;
        this.actions = actions;
    }

    /** This device's mode (the bubble's menu, or what it remembered): told to the server, and asleep until the button. */
    setMode(mode: ListenMode): void {
        const changed = mode !== this.mode.value;
        this.chosen = mode;
        this.known = true;
        this.mode.value = mode;
        this.send({ type: 'mode', mode });
        if (changed) {
            this.expecting = null;
            this.awake.value = mode === 'wake';
        }
        this.syncMic();
    }

    /**
     * The button was pressed (the bubble, its ear button, the key): in `button`, wakes Jarvis or puts it to sleep; in
     * `hold`, wakes it until `unpress`; in `wake`, the next phrase is for Jarvis without its name.
     */
    press(): void {
        if (this.status.value !== 'listening' && this.status.value !== 'waiting') return;
        if (this.mode.value === 'wake') return this.addressed();
        if (this.mode.value === 'button' && this.awake.value) return this.toSleep('sleep');
        if (!this.awake.value) this.toWake();
    }

    /** The button was let go: in `hold`, the phrase ends and the turn is sent. */
    unpress(): void {
        if (this.mode.value === 'hold' && this.awake.value) this.toSleep('release');
    }

    /** A key went down (`down`) or up: the button when it is `listen.key`, not while typing. Returns whether it was taken. */
    keyEvent(event: ButtonKeyEvent, down: boolean): boolean {
        if (!isButtonKey(event, this.key.value)) return false;
        if (!down) {
            if (!this.keyHeld) return false;
            this.keyHeld = false;
            this.unpress();
            return true;
        }
        if (this.keyHeld) return true;
        if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || isTyping(event.target)) return false;
        if (this.status.value !== 'listening' && this.status.value !== 'waiting') return false;
        this.keyHeld = true;
        this.press();
        return true;
    }

    /** The page lost the focus: a key held is let go (its key-up won't come). */
    blur(): void {
        if (!this.keyHeld) return;
        this.keyHeld = false;
        this.unpress();
    }

    /** Turns it on: the microphone, then the socket. Best from a click (the browser lets sound start then). `wake`: in `button` mode, awake once ready (the click was the press). */
    async start(options: { wake?: boolean } = {}): Promise<void> {
        this.wakeSoon = options.wake === true;
        this.wanted = true;
        this.error.value = '';
        if (this.held) return void (this.status.value = 'paused');
        if (this.status.value !== 'off') return;
        await this.open();
    }

    /** Turns it off: the microphone and the socket are closed. */
    stop(): void {
        this.wanted = false;
        this.close();
        this.status.value = 'off';
    }

    /** A dictation took the microphone (true) or gave it back (false). */
    hold(held: boolean): void {
        if (held === this.held) return;
        this.held = held;
        if (!this.wanted) return;
        if (held) {
            this.close();
            this.status.value = 'paused';
        } else {
            this.status.value = 'off';
            void this.open();
        }
    }

    /** What the browser is doing: writing a reply, saying something (or holding it). Also after each request, so the server knows it was taken. */
    setActivity(writing: boolean, playback: ListenPlayback): void {
        this.activity = { writing, playback };
        this.send({ type: 'activity', writing, playback });
    }

    /** A sentence Jarvis is about to say: its echo is known for what it is. A reply's (`reply`) is a line of the transcript too. */
    saying(text: string, reply = false): void {
        this.send(reply ? { type: 'saying', text, reply } : { type: 'saying', text });
    }

    /** The next phrase is for Jarvis without its name (the bubble was tapped). */
    addressed(): void {
        this.forYou.value = true;
        this.send({ type: 'addressed' });
    }

    /** Woken here: the rising chime, the microphone opened, the server told. */
    private toWake(): void {
        this.awake.value = true;
        this.expecting = true;
        this.chime('wake');
        this.send({ type: 'wake' });
        this.syncMic();
    }

    /** Put to sleep here (`sleep`), or let go (`release`): the falling chime, the microphone closed, the server told. */
    private toSleep(type: 'sleep' | 'release'): void {
        this.awake.value = false;
        this.expecting = false;
        this.chime('sleep');
        this.send({ type });
        this.syncMic();
    }

    private chime(kind: ChimeKind): void {
        try {
            if (this.deps.chime) this.deps.chime(kind);
            else if (this.context) playChime(this.context, kind);
        } catch {
            // No sound: the bubble shows it anyway.
        }
    }

    /** The microphone open while it should be (the mode known, and awake), closed while not. */
    private syncMic(): void {
        if (!this.context || !this.node) return;
        const wanted = this.known && (this.mode.value === 'wake' || this.awake.value);
        if (wanted && !this.stream) void this.openMic();
        else if (!wanted && this.stream) this.closeMic();
    }

    /** Opens the microphone into the audio graph. */
    private async openMic(): Promise<void> {
        // A second call while this one waits wins; this one's stream is stopped.
        const run = ++this.micRun;
        let stream: MediaStream;
        try {
            stream = await (this.deps.microphone?.() ?? navigator.mediaDevices.getUserMedia({ audio: audioConstraints() }));
        } catch (error) {
            if (run === this.micRun) this.fail(microphoneError(error));
            return;
        }
        if (run !== this.micRun || !this.context || !this.node) {
            for (const track of stream.getTracks()) track.stop();
            return;
        }
        this.stream = stream;
        try {
            this.source = this.context.createMediaStreamSource(stream);
            this.source.connect(this.node);
        } catch (error) {
            this.fail(t('assistant.dictation.micFailed', { reason: (error as Error).message }));
        }
    }

    /** Stops the microphone (the browser's in-use light goes off); the audio graph and the socket stay. */
    private closeMic(): void {
        this.micRun++;
        this.source?.disconnect();
        this.source = null;
        for (const track of this.stream?.getTracks() ?? []) track.stop();
        this.stream = null;
    }

    private async open(): Promise<void> {
        const run = ++this.run;
        this.status.value = 'starting';
        try {
            this.context = this.deps.audioContext?.() ?? new AudioContext();
            await this.context.audioWorklet.addModule(pcmWorkletUrl());
            if (run !== this.run) return this.release();
            // 32 ms at a time (dictation sends 100 ms): the server hears someone start talking over Jarvis sooner.
            this.node = new AudioWorkletNode(this.context, WORKLET, {
                numberOfInputs: 1,
                numberOfOutputs: 0,
                channelCount: 1,
                channelCountMode: 'explicit',
                processorOptions: { chunk: 512 }
            });
            this.node.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer }>) => this.audio(event.data.pcm);
        } catch (error) {
            if (run === this.run) this.fail(t('assistant.dictation.micFailed', { reason: (error as Error).message }));
            return;
        }
        // Opened now when it will be wanted (asleep in `button` and `hold`, it waits for the button).
        if (this.known && (this.mode.value === 'wake' || this.awake.value)) {
            await this.openMic();
            if (run !== this.run) return;
        }
        await this.connect(run);
    }

    /** Opens the socket (again, after a drop), the microphone already open. */
    private async connect(run: number): Promise<void> {
        let socket: WebSocket;
        try {
            socket = await this.deps.open();
        } catch {
            if (run === this.run) this.fail(t('assistant.dictation.connectFailed'));
            return;
        }
        if (run !== this.run) return void socket.close();
        this.socket = socket;
        socket.onopen = () => {
            this.send({ type: 'activity', ...this.activity });
            if (this.chosen) this.send({ type: 'mode', mode: this.chosen });
        };
        socket.onmessage = (event: MessageEvent) => {
            if (this.socket !== socket || typeof event.data !== 'string') return;
            try {
                this.message(JSON.parse(event.data) as ListenMessage);
            } catch {
                // Not a message.
            }
        };
        socket.onclose = () => {
            if (this.socket !== socket) return;
            this.socket = null;
            if (!this.wanted || run !== this.run) return;
            // Dropped (a restart, the network): it listens again when the server is back, asleep (a new session).
            this.status.value = 'starting';
            this.asleepQuietly();
            void (this.deps.delay?.(RECONNECT_MS) ?? new Promise((resolve) => setTimeout(resolve, RECONNECT_MS))).then(() => {
                if (this.wanted && run === this.run && !this.socket) void this.connect(run);
            });
        };
    }

    private message(message: ListenMessage): void {
        switch (message.type) {
            case 'ready':
                this.error.value = '';
                this.listening();
                break;
            case 'state':
                this.state.value = message.state;
                this.nameOnly.value = message.nameOnly;
                this.followUpEndsAt.value = message.followUpEndsAt;
                this.serverState(message.mode ?? 'wake', message.awake ?? true, message.key);
                break;
            case 'asleep':
                // Pressed here already, or woken here since: nothing more.
                if (!this.awake.value || this.expecting === true) break;
                this.awake.value = false;
                this.chime('sleep');
                this.syncMic();
                break;
            case 'speech':
                this.speech.value = message.on;
                if (!message.on) this.hearing.value = '';
                break;
            case 'hearing':
                this.hearing.value = message.text;
                break;
            case 'heard':
                this.hearing.value = '';
                this.forYou.value = false;
                this.heard.value = [...this.heard.value, { text: message.text, use: message.use, speaker: message.speaker ?? null }].slice(-HEARD_LINES);
                break;
            case 'request':
                this.actions.request(message.text, message.recordings, {
                    ...(message.speaker ? { speaker: message.speaker } : {}),
                    ...(message.voice ? { voice: message.voice } : {}),
                    heard: message.heard ?? []
                });
                break;
            case 'playback':
                this.actions.playback(message.action);
                break;
            case 'say':
                this.actions.say(t(SAY_TEXT[message.what]));
                break;
            case 'new':
                this.actions.newConversation();
                break;
            case 'warning':
                this.error.value = serverError(message.key, message.params);
                break;
            case 'error':
                this.fail(serverError(message.key, message.params));
                break;
        }
    }

    /** The server's mode, awake or not, and key. Woken from elsewhere (a device's button): the rising chime. */
    private serverState(mode: ListenMode, awake: boolean, key: string | undefined): void {
        if (key) this.key.value = key;
        if (!this.chosen) this.mode.value = mode;
        this.known = true;
        if (this.mode.value !== mode) return this.syncMic();
        if (this.expecting !== null) {
            if (awake !== this.expecting) return this.syncMic();
            this.expecting = null;
        }
        if (mode !== 'wake' && awake && !this.awake.value) this.chime('wake');
        this.awake.value = mode === 'wake' || awake;
        this.syncMic();
        if (this.wakeSoon) {
            this.wakeSoon = false;
            if (mode === 'button' && !awake && this.status.value === 'listening') this.toWake();
        }
    }

    /** A new session (the socket opened again, or closed): asleep in `button` and `hold`, with no chime. */
    private asleepQuietly(): void {
        this.expecting = null;
        this.keyHeld = false;
        this.awake.value = this.mode.value === 'wake';
        this.forYou.value = false;
        this.syncMic();
    }

    /** The socket is ready: listening, unless the browser holds the sound until a click (a page opened with it on). */
    private listening(): void {
        const context = this.context;
        if (!context || context.state !== 'suspended') return void (this.status.value = 'listening');
        this.status.value = 'waiting';
        const resume = () => {
            this.clearGesture();
            void context.resume().then(() => {
                if (this.context === context && this.status.value === 'waiting') this.status.value = 'listening';
            });
        };
        this.resumeOnGesture = resume;
        window.addEventListener('pointerdown', resume, { once: true });
        window.addEventListener('keydown', resume, { once: true });
    }

    private clearGesture(): void {
        if (!this.resumeOnGesture) return;
        window.removeEventListener('pointerdown', this.resumeOnGesture);
        window.removeEventListener('keydown', this.resumeOnGesture);
        this.resumeOnGesture = null;
    }

    private audio(pcm: ArrayBuffer): void {
        if (pcm.byteLength > 0 && this.socket?.readyState === WebSocket.OPEN) this.socket.send(pcm);
    }

    private send(message: ListenClientMessage): void {
        if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
    }

    /** It can't go on: off, with why. */
    private fail(error: string): void {
        this.wanted = false;
        this.close();
        this.status.value = 'off';
        this.error.value = error;
    }

    private close(): void {
        this.run++;
        const socket = this.socket;
        this.socket = null;
        if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'stop' } satisfies ListenClientMessage));
        if (socket && socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) socket.close(1000);
        this.release();
        this.speech.value = false;
        this.hearing.value = '';
        this.state.value = 'idle';
        this.followUpEndsAt.value = null;
        this.asleepQuietly();
    }

    private release(): void {
        this.clearGesture();
        this.closeMic();
        this.node?.port.close();
        this.node?.disconnect();
        this.node = null;
        void this.context?.close().catch(() => undefined);
        this.context = null;
    }
}
