import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dictation, type DictationEvents } from '../src/components/dictation.ts';
import { t } from '../src/i18n/index.ts';

// The microphone (docs/dictation.md, In the browser), with stand-ins for the microphone, the audio graph and the socket.

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

/** A socket the test drives: what was sent, and the server's side. */
class FakeSocket {
    readyState = CONNECTING;
    sent: (ArrayBuffer | string)[] = [];
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: (() => void) | null = null;
    send(data: ArrayBuffer | string): void {
        this.sent.push(data);
    }
    close(): void {
        this.closed = true;
        this.readyState = CLOSED;
    }
    open(): void {
        this.readyState = OPEN;
        this.onopen?.();
    }
    say(message: object): void {
        this.onmessage?.({ data: JSON.stringify(message) });
    }
    drop(): void {
        this.readyState = CLOSED;
        this.onclose?.();
    }
}

/** The worklet node: its port is how audio comes, and how `flush` is asked for. */
class FakeNode {
    static last: FakeNode;
    asked: unknown[] = [];
    port = {
        onmessage: null as ((event: { data: { pcm: ArrayBuffer; last: boolean } }) => void) | null,
        postMessage: (message: unknown) => this.asked.push(message),
        close: () => undefined
    };
    constructor() {
        FakeNode.last = this;
    }
    disconnect(): void {}
    /** The worklet posts 100 ms of audio. */
    audio(bytes: number, last = false): void {
        this.port.onmessage?.({ data: { pcm: new ArrayBuffer(bytes), last } });
    }
}

let socket: FakeSocket;
let track: { stopped: boolean; stop(): void };
let said: string[];

function events(): DictationEvents {
    return {
        ready: (id) => said.push(`ready ${id}`),
        text: (text) => said.push(`text ${text}`),
        partial: (text) => said.push(`partial ${text}`),
        ended: (error) => said.push(`ended ${error}`)
    };
}

function dictation(options: { microphone?: () => Promise<MediaStream> } = {}): Dictation {
    return new Dictation(
        {
            open: async () => socket as unknown as WebSocket,
            microphone: options.microphone ?? (async () => ({ getTracks: () => [track] }) as unknown as MediaStream),
            audioContext: () =>
                ({ audioWorklet: { addModule: async () => undefined }, createMediaStreamSource: () => ({ connect: () => undefined }), close: async () => undefined }) as unknown as AudioContext
        },
        events()
    );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    socket = new FakeSocket();
    track = { stopped: false, stop: () => void (track.stopped = true) };
    said = [];
    vi.stubGlobal('AudioWorkletNode', FakeNode);
    vi.stubGlobal('WebSocket', { CONNECTING, OPEN, CLOSING: 2, CLOSED });
});

afterEach(() => vi.unstubAllGlobals());

describe('Dictation', () => {
    it('sends the audio (kept until the socket opens), passes the words on, and on stop sends the rest, then stop', async () => {
        const mic = dictation();
        await mic.start();
        expect(mic.state.value).toBe('starting');
        FakeNode.last.audio(3200);
        expect(socket.sent).toEqual([]);
        socket.open();
        expect(socket.sent.map((item) => (typeof item === 'string' ? item : item.byteLength))).toEqual([3200]);
        socket.say({ type: 'ready', id: 7, model: 'audio/r2t2' });
        expect(mic.state.value).toBe('listening');
        socket.say({ type: 'text', text: 'Hello' });
        socket.say({ type: 'partial', text: ' wor' });

        mic.stop();
        expect(mic.state.value).toBe('finishing');
        expect(FakeNode.last.asked).toEqual(['flush']);
        FakeNode.last.audio(640, true);
        expect(socket.sent.slice(1).map((item) => (typeof item === 'string' ? item : item.byteLength))).toEqual([640, '{"type":"stop"}']);
        // The microphone is released at once; the words still come.
        expect(track.stopped).toBe(true);
        socket.say({ type: 'text', text: ' world.' });
        socket.say({ type: 'done' });
        expect(mic.state.value).toBe('idle');
        expect(said).toEqual(['ready 7', 'text Hello', 'partial  wor', 'text  world.', 'ended null']);
        expect(socket.closed).toBe(true);
    });

    it("says why the server stopped it, in the server's words", async () => {
        const mic = dictation();
        await mic.start();
        socket.open();
        socket.say({ type: 'error', key: 'api.dictation.noModel', params: {} });
        socket.drop();
        expect(said).toEqual([`ended ${t('api.dictation.noModel')}`]);
        expect(mic.state.value).toBe('idle');
        expect(track.stopped).toBe(true);
    });

    it('says when the microphone is not allowed, or the socket is refused or lost', async () => {
        const denied = dictation({ microphone: async () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })) });
        await denied.start();
        expect(said).toEqual([`ended ${t('assistant.dictation.micDenied')}`]);

        said = [];
        const refused = dictation();
        await refused.start();
        socket.drop();
        expect(said).toEqual([`ended ${t('assistant.dictation.connectFailed')}`]);

        said = [];
        socket = new FakeSocket();
        const lost = dictation();
        await lost.start();
        socket.open();
        socket.say({ type: 'ready', id: 1, model: 'm' });
        socket.drop();
        expect(said).toEqual(['ready 1', `ended ${t('assistant.dictation.lost')}`]);
    });

    it('cancel ends it at once: the socket closes, nothing more is said', async () => {
        const mic = dictation();
        await mic.start();
        socket.open();
        socket.say({ type: 'ready', id: 3, model: 'm' });
        mic.cancel();
        socket.say({ type: 'text', text: 'late' });
        await settle();
        expect(said).toEqual(['ready 3', 'ended null']);
        expect(socket.closed).toBe(true);
        expect(track.stopped).toBe(true);
        expect(mic.state.value).toBe('idle');
    });
});
