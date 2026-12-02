import { ref, type Ref } from 'vue';
import type { DictationMessage, Id } from '@jarvis/api';
import { has, t } from '../i18n/index.ts';
import { audioConstraints } from './microphones.ts';

// The microphone (docs/dictation.md, In the browser): its sound, down-sampled to 16 kHz mono 16-bit by an AudioWorklet and
// sent 100 ms at a time over the dictation socket, and the words that come back. Jarvis passes the audio to the
// speech-to-text model and keeps it as a recording. Where the words go in the text is `dictation-text.ts`.

/** Where a dictation is. */
export type DictationState = 'idle' | 'starting' | 'listening' | 'finishing';

/** What a dictation says as it goes. */
export interface DictationEvents {
    /** Listening: the recording's id. */
    ready(id: Id): void;
    /** Words recognised for good. */
    text(text: string): void;
    /** The words after those, not settled yet (empty: none). */
    partial(text: string): void;
    /** It ended: null when as asked, else why, as a sentence. */
    ended(error: string | null): void;
}

/** What it needs: the socket (`api.dictation.open`), and, for the tests, the microphone and the audio context. */
export interface DictationDeps {
    open(): Promise<WebSocket>;
    microphone?(): Promise<MediaStream>;
    audioContext?(): AudioContext;
}

/** How long Stop waits for the last words before closing anyway. */
const FINISH_MS = 5000;

/** The worklet's name. */
export const WORKLET = 'jarvis-pcm16k';

/**
 * The AudioWorklet: the microphone's samples (at the context's rate, 44.1 or 48 kHz) to 16 kHz 16-bit, each output sample
 * the mean of the input samples it covers (a box filter, enough against aliasing for speech), posted 1,600 samples
 * (100 ms) at a time, or `processorOptions.chunk` (hands-free: 512, 32 ms, so the server hears speech sooner). A `flush`
 * message posts what is left, marked `last`.
 */
const WORKLET_SOURCE = `
class Pcm16k extends AudioWorkletProcessor {
    constructor(options) {
        super();
        this.size = (options && options.processorOptions && options.processorOptions.chunk) || 1600;
        this.step = sampleRate / 16000;
        this.position = 0;
        this.sum = 0;
        this.count = 0;
        this.out = new Int16Array(this.size);
        this.length = 0;
        this.port.onmessage = (event) => {
            if (event.data !== 'flush') return;
            const rest = this.out.slice(0, this.length);
            this.length = 0;
            this.port.postMessage({ pcm: rest.buffer, last: true }, [rest.buffer]);
        };
    }
    process(inputs) {
        const input = inputs[0] && inputs[0][0];
        if (!input) return true;
        for (let i = 0; i < input.length; i++) {
            this.sum += input[i];
            this.count++;
            this.position += 1;
            if (this.position < this.step) continue;
            this.position -= this.step;
            const value = Math.max(-1, Math.min(1, this.sum / this.count));
            this.sum = 0;
            this.count = 0;
            this.out[this.length++] = value < 0 ? value * 0x8000 : value * 0x7fff;
            if (this.length === this.out.length) {
                this.port.postMessage({ pcm: this.out.buffer, last: false }, [this.out.buffer]);
                this.out = new Int16Array(this.size);
                this.length = 0;
            }
        }
        return true;
    }
}
registerProcessor('${WORKLET}', Pcm16k);
`;

/** The worklet's module, as a URL: made once (an object URL, so nothing is fetched). */
let workletUrl: string | null = null;

/** The worklet's module URL (hands-free uses it too). */
export function pcmWorkletUrl(): string {
    workletUrl ??= URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
    return workletUrl;
}

/** How many dictations have the microphone now: hands-free steps aside while one does (docs/hands-free.md). */
export const dictating = ref(0);

/** A sentence for a server's error message (an i18n key and its values). */
function serverError(key: string, params: Record<string, string | number>): string {
    return has(key) ? t(key, params) : t('api.error.unknown');
}

/** A sentence for a microphone that couldn't be opened. */
export function microphoneError(error: unknown): string {
    const name = (error as { name?: string })?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') return t('assistant.dictation.micDenied');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return t('assistant.dictation.noMic');
    return t('assistant.dictation.micFailed', { reason: (error as Error)?.message ?? String(error) });
}

/**
 * One dictation at a time: `start` opens the microphone and the socket, `stop` ends it with the last words (they come
 * within a second), `cancel` ends it at once (Enter: what is on screen is sent).
 */
export class Dictation {
    readonly state: Ref<DictationState> = ref('idle');
    /** The microphone listened with (its name in the browser); null until one is open, or when it has none. */
    readonly device = ref<string | null>(null);
    private readonly deps: DictationDeps;
    private readonly events: DictationEvents;
    private stream: MediaStream | null = null;
    private context: AudioContext | null = null;
    private node: AudioWorkletNode | null = null;
    private socket: WebSocket | null = null;
    /** Audio made before the socket opened. */
    private queue: ArrayBuffer[] = [];
    /** Increased by each start and end, so a start overtaken by an end gives up. */
    private run = 0;
    private finishTimer: ReturnType<typeof setTimeout> | null = null;
    /** The server said why it stopped: the close that follows isn't news. */
    private told = false;

    constructor(deps: DictationDeps, events: DictationEvents) {
        this.deps = deps;
        this.events = events;
    }

    /** Opens the microphone and starts listening. A click calls it: the browser lets the microphone and audio start then. */
    async start(): Promise<void> {
        if (this.state.value !== 'idle') return;
        const run = ++this.run;
        this.state.value = 'starting';
        dictating.value++;
        this.told = false;
        try {
            this.stream = await (this.deps.microphone?.() ??
                navigator.mediaDevices.getUserMedia({ audio: audioConstraints() }));
        } catch (error) {
            if (run === this.run) this.finish(microphoneError(error));
            return;
        }
        if (run !== this.run) return this.release();
        this.device.value = this.stream.getAudioTracks?.()[0]?.label || null;
        try {
            this.context = this.deps.audioContext?.() ?? new AudioContext();
            await this.context.audioWorklet.addModule(pcmWorkletUrl());
            if (run !== this.run) return this.release();
            // No outputs: a sink, which the browser runs without it being heard.
            this.node = new AudioWorkletNode(this.context, WORKLET, { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
            this.node.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; last: boolean }>) => this.audio(event.data.pcm, event.data.last);
            this.context.createMediaStreamSource(this.stream).connect(this.node);
        } catch (error) {
            if (run === this.run) this.finish(t('assistant.dictation.micFailed', { reason: (error as Error).message }));
            return;
        }
        let socket: WebSocket;
        try {
            socket = await this.deps.open();
        } catch {
            if (run === this.run) this.finish(t('assistant.dictation.connectFailed'));
            return;
        }
        if (run !== this.run) return void socket.close();
        this.socket = socket;
        socket.onopen = () => {
            for (const pcm of this.queue.splice(0)) socket.send(pcm);
        };
        socket.onmessage = (event: MessageEvent) => {
            // Ended (a cancel): what was already on its way isn't wanted.
            if (this.socket !== socket || typeof event.data !== 'string') return;
            let message: DictationMessage;
            try {
                message = JSON.parse(event.data) as DictationMessage;
            } catch {
                return;
            }
            this.message(message);
        };
        socket.onclose = () => {
            if (this.socket !== socket) return;
            if (this.state.value === 'finishing') this.finish(null);
            // Refused before it opened (the token), or cut off.
            else if (!this.told) this.finish(this.state.value === 'starting' ? t('assistant.dictation.connectFailed') : t('assistant.dictation.lost'));
        };
    }

    /** Stops listening: the microphone now, the words still on their way when they come (or after a few seconds). */
    stop(): void {
        if (this.state.value === 'idle' || this.state.value === 'finishing') return;
        // Not listening yet: nothing is on its way.
        if (this.state.value === 'starting' || !this.socket || !this.node) return this.finish(null);
        this.state.value = 'finishing';
        // The worklet's last samples, then `stop` (in `audio`).
        this.node.port.postMessage('flush');
        this.finishTimer = setTimeout(() => this.finish(null), FINISH_MS);
    }

    /** Ends it at once: what is still coming isn't wanted. The server still saves the recording. */
    cancel(): void {
        this.finish(null);
    }

    /** A piece of audio from the worklet: to the socket, or kept until it opens; after the last, `stop`. */
    private audio(pcm: ArrayBuffer, last: boolean): void {
        const socket = this.socket;
        if (pcm.byteLength > 0) {
            if (socket?.readyState === WebSocket.OPEN) socket.send(pcm);
            else if (!socket || socket.readyState === WebSocket.CONNECTING) this.queue.push(pcm);
        }
        if (last && socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'stop' }));
            this.releaseMicrophone();
        }
    }

    private message(message: DictationMessage): void {
        switch (message.type) {
            case 'ready':
                if (this.state.value === 'starting') this.state.value = 'listening';
                this.events.ready(message.id);
                break;
            case 'text':
                this.events.text(message.text);
                break;
            case 'partial':
                this.events.partial(message.text);
                break;
            case 'error':
                this.told = true;
                this.finish(serverError(message.key, message.params));
                break;
            case 'done':
                this.finish(null);
                break;
        }
    }

    /** The end, once: the socket closed, the microphone released, and `ended` told. */
    private finish(error: string | null): void {
        if (this.state.value === 'idle') return;
        this.run++;
        if (this.finishTimer) clearTimeout(this.finishTimer);
        this.finishTimer = null;
        const socket = this.socket;
        this.socket = null;
        this.queue = [];
        if (socket && socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) socket.close(1000);
        this.release();
        this.state.value = 'idle';
        dictating.value = Math.max(0, dictating.value - 1);
        this.events.ended(error);
    }

    private releaseMicrophone(): void {
        for (const track of this.stream?.getTracks() ?? []) track.stop();
        this.stream = null;
    }

    private release(): void {
        this.releaseMicrophone();
        this.node?.port.close();
        this.node?.disconnect();
        this.node = null;
        void this.context?.close().catch(() => undefined);
        this.context = null;
    }
}
