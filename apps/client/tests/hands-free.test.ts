import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@jarvis/api';
import { HandsFree } from '../src/components/hands-free.ts';
import { t } from '../src/i18n/index.ts';

// Hands-free in the browser (docs/hands-free.md), with stand-ins for the microphone, the audio graph and the socket.

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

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
    /** The text messages sent, parsed. */
    texts(): unknown[] {
        return this.sent.filter((item): item is string => typeof item === 'string').map((item) => JSON.parse(item) as unknown);
    }
}

class FakeNode {
    static last: FakeNode;
    port = { onmessage: null as ((event: { data: { pcm: ArrayBuffer } }) => void) | null, postMessage: () => undefined, close: () => undefined };
    constructor() {
        FakeNode.last = this;
    }
    disconnect(): void {}
    audio(bytes: number): void {
        this.port.onmessage?.({ data: { pcm: new ArrayBuffer(bytes) } });
    }
}

let sockets: FakeSocket[];
let track: { stopped: boolean; stop(): void };
let done: string[];
let contextState: 'running' | 'suspended';
let resumed: number;

function handsFree(): HandsFree {
    return new HandsFree(
        {
            open: async () => {
                const socket = new FakeSocket();
                sockets.push(socket);
                return socket as unknown as WebSocket;
            },
            microphone: async () => ({ getTracks: () => [track] }) as unknown as MediaStream,
            audioContext: () =>
                ({
                    state: contextState,
                    resume: async () => void resumed++,
                    audioWorklet: { addModule: async () => undefined },
                    createMediaStreamSource: () => ({ connect: () => undefined }),
                    close: async () => undefined
                }) as unknown as AudioContext,
            delay: async () => undefined
        },
        {
            request: (text: string, recordings: Id[]) => void done.push(`request ${text} ${recordings.join(',')}`),
            say: (text: string) => void done.push(`say ${text}`),
            newConversation: () => void done.push('new'),
            playback: (action) => void done.push(`playback ${action}`)
        }
    );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    sockets = [];
    track = { stopped: false, stop: () => void (track.stopped = true) };
    done = [];
    contextState = 'running';
    resumed = 0;
    vi.stubGlobal('AudioWorkletNode', FakeNode);
    vi.stubGlobal('WebSocket', { CONNECTING, OPEN, CLOSING: 2, CLOSED });
});

afterEach(() => vi.unstubAllGlobals());

describe('HandsFree', () => {
    it('sends the audio, tells the server when Jarvis is busy, and carries out what it decides', async () => {
        const ear = handsFree();
        await ear.start();
        const socket = sockets[0]!;
        socket.open();
        socket.say({ type: 'ready', model: 'audio/nemotron' });
        expect(ear.status.value).toBe('listening');
        FakeNode.last.audio(3200);
        expect(socket.sent.filter((item) => typeof item !== 'string')).toHaveLength(1);

        socket.say({ type: 'speech', on: true });
        socket.say({ type: 'hearing', text: 'Jarvis, what' });
        expect(ear.speech.value).toBe(true);
        expect(ear.hearing.value).toBe('Jarvis, what');
        socket.say({ type: 'speech', on: false });
        const speaker = { who: 'owner', owner: 0.71, jarvis: 0.05, short: false };
        socket.say({ type: 'heard', text: 'Jarvis, what time is it?', use: 'request', recording: 4, speaker });
        expect(ear.heard.value).toEqual([{ text: 'Jarvis, what time is it?', use: 'request', speaker }]);
        socket.say({ type: 'request', text: 'Jarvis, what time is it?', recordings: [4] });
        socket.say({ type: 'state', state: 'conversation', nameOnly: false, followUpEndsAt: null });
        socket.say({ type: 'say', what: 'yes' });
        socket.say({ type: 'new' });
        socket.say({ type: 'playback', action: 'pause' });
        expect(done).toEqual(['request Jarvis, what time is it? 4', `say ${t('ui.handsFree.yes')}`, 'new', 'playback pause']);
        expect(ear.state.value).toBe('conversation');
        // What the app is doing, and what it says, go to the server.
        ear.setActivity(true, 'playing');
        ear.saying('It is three.');
        ear.saying('Here is the answer.', true);
        ear.addressed();
        expect(socket.texts()).toEqual([
            { type: 'activity', writing: false, playback: 'idle' },
            { type: 'activity', writing: true, playback: 'playing' },
            { type: 'saying', text: 'It is three.' },
            // A reply's sentence: a line of the transcript too.
            { type: 'saying', text: 'Here is the answer.', reply: true },
            { type: 'addressed' }
        ]);

        ear.stop();
        expect(socket.texts().at(-1)).toEqual({ type: 'stop' });
        expect(socket.closed).toBe(true);
        expect(track.stopped).toBe(true);
        expect(ear.status.value).toBe('off');
    });

    it('waits for a click when the browser holds the sound', async () => {
        contextState = 'suspended';
        vi.stubGlobal('window', new EventTarget());
        const ear = handsFree();
        await ear.start();
        sockets[0]!.open();
        sockets[0]!.say({ type: 'ready', model: 'audio/nemotron' });
        expect(ear.status.value).toBe('waiting');
        window.dispatchEvent(new Event('pointerdown'));
        await settle();
        expect(resumed).toBe(1);
        expect(ear.status.value).toBe('listening');
    });

    it('opens the socket again when it drops, and stops for good on an error', async () => {
        const ear = handsFree();
        await ear.start();
        sockets[0]!.open();
        sockets[0]!.drop();
        expect(ear.status.value).toBe('starting');
        await settle();
        await settle();
        expect(sockets).toHaveLength(2);
        sockets[1]!.open();
        sockets[1]!.say({ type: 'error', key: 'api.dictation.noModel', params: {} });
        expect(ear.status.value).toBe('off');
        expect(ear.error.value).toBe(t('api.dictation.noModel'));
        expect(track.stopped).toBe(true);
    });

    it('steps aside while a dictation has the microphone', async () => {
        const ear = handsFree();
        await ear.start();
        sockets[0]!.open();
        ear.hold(true);
        expect(ear.status.value).toBe('paused');
        expect(track.stopped).toBe(true);
        ear.hold(false);
        await settle();
        expect(sockets).toHaveLength(2);
        expect(ear.status.value).toBe('starting');
    });
});
