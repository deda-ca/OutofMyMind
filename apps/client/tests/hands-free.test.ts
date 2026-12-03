import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@jarvis/api';
import { HandsFree, isTyping, loadMode, mouseButtonKey, saveMode, MODE_KEY } from '../src/components/hands-free.ts';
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
/** How many times the microphone was opened. */
let opened: number;
let chimes: string[];

/** The server's state: the mode, awake or asleep. */
const STATE = { type: 'state', state: 'idle', nameOnly: false, followUpEndsAt: null, mode: 'wake', awake: true, key: 'F9' };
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
            microphone: async () => {
                opened++;
                track = { stopped: false, stop: () => void (track.stopped = true) };
                const mine = track;
                return { getTracks: () => [mine] } as unknown as MediaStream;
            },
            chime: (kind) => void chimes.push(kind),
            audioContext: () =>
                ({
                    state: contextState,
                    resume: async () => void resumed++,
                    audioWorklet: { addModule: async () => undefined },
                    createMediaStreamSource: () => ({ connect: () => undefined, disconnect: () => undefined }),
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
    opened = 0;
    chimes = [];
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
        // The microphone opens once the mode is known: wake, always open.
        expect(opened).toBe(0);
        socket.say(STATE);
        await settle();
        expect(opened).toBe(1);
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
        sockets[0]!.say(STATE);
        await settle();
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
        sockets[0]!.say(STATE);
        await settle();
        ear.hold(true);
        expect(ear.status.value).toBe('paused');
        expect(track.stopped).toBe(true);
        ear.hold(false);
        await settle();
        expect(sockets).toHaveLength(2);
        expect(ear.status.value).toBe('starting');
    });

    it('button mode: asleep the microphone is closed; pressed, a chime, it opens and the server is told; pressed again, it closes', async () => {
        const ear = handsFree();
        await ear.start();
        const socket = sockets[0]!;
        socket.open();
        socket.say({ type: 'ready', model: 'audio/nemotron' });
        socket.say({ ...STATE, mode: 'button', awake: false });
        await settle();
        expect(ear.mode.value).toBe('button');
        expect(ear.awake.value).toBe(false);
        expect(opened).toBe(0);
        ear.press();
        await settle();
        expect(chimes).toEqual(['wake']);
        expect(opened).toBe(1);
        expect(ear.awake.value).toBe(true);
        // An older state (sent before the server had the press) doesn't close it again.
        socket.say({ ...STATE, mode: 'button', awake: false });
        expect(ear.awake.value).toBe(true);
        socket.say({ ...STATE, mode: 'button', awake: true, state: 'conversation' });
        expect(chimes).toEqual(['wake']);
        ear.press();
        expect(chimes).toEqual(['wake', 'sleep']);
        expect(track.stopped).toBe(true);
        expect(socket.closed).toBe(false);
        socket.say({ type: 'asleep', why: 'pressed' });
        expect(chimes).toEqual(['wake', 'sleep']);
        expect(socket.texts().filter((message) => (message as { type: string }).type !== 'activity')).toEqual([{ type: 'wake' }, { type: 'sleep' }]);
    });

    it('button mode: woken or put to sleep by the server (another button, a dismissal, the timer), with the chimes', async () => {
        const ear = handsFree();
        await ear.start();
        const socket = sockets[0]!;
        socket.open();
        socket.say({ type: 'ready', model: 'audio/nemotron' });
        socket.say({ ...STATE, mode: 'button', awake: false });
        socket.say({ ...STATE, mode: 'button', awake: true });
        await settle();
        expect(chimes).toEqual(['wake']);
        expect(opened).toBe(1);
        socket.say({ type: 'asleep', why: 'timer' });
        expect(chimes).toEqual(['wake', 'sleep']);
        expect(track.stopped).toBe(true);
        expect(ear.awake.value).toBe(false);
    });

    it('hold mode: pressed, awake; let go, release is sent and the microphone closes', async () => {
        const ear = handsFree();
        await ear.start();
        const socket = sockets[0]!;
        socket.open();
        socket.say({ type: 'ready', model: 'audio/nemotron' });
        socket.say({ ...STATE, mode: 'hold', awake: false });
        ear.press();
        ear.press();
        await settle();
        expect(ear.awake.value).toBe(true);
        ear.unpress();
        expect(track.stopped).toBe(true);
        expect(socket.texts().filter((message) => (message as { type: string }).type !== 'activity')).toEqual([{ type: 'wake' }, { type: 'release' }]);
    });

    it('the key is the button, not while typing; held in hold mode, let go on key-up or when the page loses the focus', async () => {
        const ear = handsFree();
        await ear.start();
        const socket = sockets[0]!;
        socket.open();
        socket.say({ type: 'ready', model: 'audio/nemotron' });
        socket.say({ ...STATE, mode: 'hold', awake: false, key: 'F9' });
        const body = { tagName: 'BODY', isContentEditable: false, closest: () => null } as unknown as EventTarget;
        const box = { tagName: 'TEXTAREA' } as unknown as EventTarget;
        const key = (target: EventTarget, extra: object = {}) => ({ key: 'F9', code: 'F9', repeat: false, target, ...extra });
        expect(ear.keyEvent(key(box), true)).toBe(false);
        expect(ear.awake.value).toBe(false);
        expect(ear.keyEvent({ ...key(body), key: 'F8', code: 'F8' }, true)).toBe(false);
        expect(ear.keyEvent(key(body), true)).toBe(true);
        expect(ear.awake.value).toBe(true);
        // Held: the key's repeats are taken, and do nothing more.
        expect(ear.keyEvent(key(body, { repeat: true }), true)).toBe(true);
        expect(ear.keyEvent(key(body), false)).toBe(true);
        expect(ear.awake.value).toBe(false);
        ear.keyEvent(key(body), true);
        ear.blur();
        expect(ear.awake.value).toBe(false);
        expect(socket.texts().filter((message) => (message as { type: string }).type !== 'activity')).toEqual([{ type: 'wake' }, { type: 'release' }, { type: 'wake' }, { type: 'release' }]);
        // A key-up with nothing held isn't taken.
        expect(ear.keyEvent(key(body), false)).toBe(false);
    });

    it('in wake mode the key makes the next phrase for Jarvis; off, the key is not taken', async () => {
        const ear = handsFree();
        const body = { tagName: 'DIV', isContentEditable: false, closest: () => null } as unknown as EventTarget;
        expect(ear.keyEvent({ key: 'F9', code: 'F9', repeat: false, target: body }, true)).toBe(false);
        await ear.start();
        sockets[0]!.open();
        sockets[0]!.say({ type: 'ready', model: 'audio/nemotron' });
        sockets[0]!.say(STATE);
        expect(ear.keyEvent({ key: 'F9', code: 'F9', repeat: false, target: body }, true)).toBe(true);
        expect(ear.forYou.value).toBe(true);
        expect(sockets[0]!.texts().at(-1)).toEqual({ type: 'addressed' });
    });

    it('this device’s mode: remembered, told to the server when the socket opens, and the microphone waits for the button', async () => {
        const stored = new Map<string, string>();
        const storage = { getItem: (name: string) => stored.get(name) ?? null, setItem: (name: string, value: string) => void stored.set(name, value) };
        expect(loadMode(storage)).toBe(null);
        saveMode(storage, 'hold');
        expect(stored.get(MODE_KEY)).toBe('hold');
        expect(loadMode(storage)).toBe('hold');
        stored.set(MODE_KEY, 'sometimes');
        expect(loadMode(storage)).toBe(null);
        expect(loadMode(null)).toBe(null);

        const ear = handsFree();
        ear.setMode('button');
        await ear.start();
        sockets[0]!.open();
        expect(sockets[0]!.texts()).toContainEqual({ type: 'mode', mode: 'button' });
        expect(opened).toBe(0);
        // The server, not yet told, says wake: this device's choice stands.
        sockets[0]!.say(STATE);
        await settle();
        expect(ear.mode.value).toBe('button');
        expect(opened).toBe(0);
        ear.setMode('wake');
        await settle();
        expect(opened).toBe(1);
        expect(sockets[0]!.texts().at(-1)).toEqual({ type: 'mode', mode: 'wake' });
    });

    it('turned on by the bubble’s ear in button mode, it wakes once ready', async () => {
        const ear = handsFree();
        await ear.start({ wake: true });
        sockets[0]!.open();
        sockets[0]!.say({ type: 'ready', model: 'audio/nemotron' });
        sockets[0]!.say({ ...STATE, mode: 'button', awake: false });
        await settle();
        expect(ear.awake.value).toBe(true);
        expect(sockets[0]!.texts().at(-1)).toEqual({ type: 'wake' });
    });
});

describe('isTyping', () => {
    it('is a text box, a text area, a list or something editable; not a button or the page', () => {
        expect(isTyping(null)).toBe(false);
        expect(isTyping({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget)).toBe(true);
        expect(isTyping({ tagName: 'INPUT', type: 'checkbox' } as unknown as EventTarget)).toBe(false);
        expect(isTyping({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
        expect(isTyping({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true);
        expect(isTyping({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
        expect(isTyping({ tagName: 'BUTTON', isContentEditable: false, closest: () => null } as unknown as EventTarget)).toBe(false);
    });
});

describe('mouseButtonKey', () => {
    const target = null;
    const mouse = (button: number) => ({ button, target, ctrlKey: false, altKey: false, metaKey: false });

    it('names the middle button, so listen.key can be "MouseMiddle"', () => {
        expect(mouseButtonKey(mouse(1))).toMatchObject({ key: 'MouseMiddle', code: 'MouseMiddle', repeat: false });
    });

    it('leaves the left and right buttons alone', () => {
        expect(mouseButtonKey(mouse(0))).toBeNull();
        expect(mouseButtonKey(mouse(2))).toBeNull();
    });
});
