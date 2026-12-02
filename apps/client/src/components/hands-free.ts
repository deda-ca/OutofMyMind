import { ref, shallowRef, type Ref } from 'vue';
import type { HeardLine as Overheard, Id, ListenClientMessage, MessageSpeaker, MessageVoice, ListenMessage, ListenPlayback, ListenState, PhraseUse, PlaybackAction, SpeakerTag } from '@jarvis/api';
import { has, t } from '../i18n/index.ts';
import { WORKLET, microphoneError, pcmWorkletUrl } from './dictation.ts';
import { audioConstraints } from './microphones.ts';

// Hands-free in the browser (docs/hands-free.md): the microphone kept open, its sound sent as dictation's is (16 kHz mono
// 16-bit, 100 ms at a time) over the hands-free socket, and what the server decides carried out: a request sent to Jarvis,
// a word said back, a new conversation, what Jarvis is saying turned down, paused or stopped. The browser decides nothing;
// it says what it is doing (writing a reply, saying something) and the sentences it says, so the server knows Jarvis's
// own voice when the microphone hears it.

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

/** What it needs: the socket (`api.listen.open`), and, for the tests, the microphone and the audio context. */
export interface HandsFreeDeps {
    open(): Promise<WebSocket>;
    microphone?(): Promise<MediaStream>;
    audioContext?(): AudioContext;
    /** Waits before reconnecting a socket that dropped. */
    delay?(ms: number): Promise<void>;
}

/** The last phrases kept for the panel. */
const HEARD_LINES = 6;
/** How long before a dropped socket is opened again. */
const RECONNECT_MS = 2000;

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

    constructor(deps: HandsFreeDeps, actions: HandsFreeActions) {
        this.deps = deps;
        this.actions = actions;
    }

    /** Turns it on: the microphone, then the socket. Best from a click (the browser lets sound start then). */
    async start(): Promise<void> {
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
        this.send({ type: 'addressed' });
    }

    private async open(): Promise<void> {
        const run = ++this.run;
        this.status.value = 'starting';
        try {
            this.stream = await (this.deps.microphone?.() ?? navigator.mediaDevices.getUserMedia({ audio: audioConstraints() }));
        } catch (error) {
            if (run === this.run) this.fail(microphoneError(error));
            return;
        }
        if (run !== this.run) return this.release();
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
            this.context.createMediaStreamSource(this.stream).connect(this.node);
        } catch (error) {
            if (run === this.run) this.fail(t('assistant.dictation.micFailed', { reason: (error as Error).message }));
            return;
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
        socket.onopen = () => this.send({ type: 'activity', ...this.activity });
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
            // Dropped (a restart, the network): it listens again when the server is back.
            this.status.value = 'starting';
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
                this.actions.say(t(message.what === 'yes' ? 'ui.handsFree.yes' : message.what === 'ended' ? 'ui.handsFree.meetingEnded' : 'ui.handsFree.okay'));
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
    }

    private release(): void {
        this.clearGesture();
        for (const track of this.stream?.getTracks() ?? []) track.stop();
        this.stream = null;
        this.node?.port.close();
        this.node?.disconnect();
        this.node = null;
        void this.context?.close().catch(() => undefined);
        this.context = null;
    }
}
