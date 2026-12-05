import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Database } from '../../src/db/index.ts';
import { ConversationModel, type ConversationResponder, type ReplyOptions, type ReplyPiece } from '../../src/models/conversation.ts';
import { ListenModel, type ListenContext } from '../../src/models/listen.ts';
import { DeviceSpeech, SPEECH_LEAD_MS, question, type DeviceAlerts, type LiveReply } from '../../src/models/listen-device.ts';
import { ListenPhrasesSchema, type ListenSettings } from '../../src/config.ts';
import { WorkspaceModel } from '../../src/models/workspace.ts';
import type { LiveHandlers } from '../../src/utility/transcription.ts';
import { AppError, StatusCode, createLogger } from '../../src/utility/index.ts';
import { toMono } from '../../src/utility/speech.ts';
import { DEVICE_IMAGE_MAX_BYTES, type Conversation, type Device, type ListenServerMessage, type SpeakerTag, type ToolCallView } from '../../src/types/index.ts';

// The voice turn on the server (docs/android.md, The socket, for the phone): a paired device's session, end to end on a
// stand-in socket. Loud samples are speech to a stand-in voice detection, a stand-in engine "hears" the next words of a
// list for each phrase, a stand-in responder writes the reply, and stand-in speech is 100 ms of silence a sentence.

const SETTINGS: ListenSettings = {
    keep: 'all',
    speechThreshold: 0.5,
    pause: 700,
    pauseMid: 1500,
    speakerThreshold: 0.43,
    followUp: 30_000,
    mode: 'wake',
    key: 'F9',
    autoSleep: { enabled: false, after: 600_000 },
    phrases: ListenPhrasesSchema.parse({})
};
const logger = createLogger({ console: false });

let dir: string;
let db: Database;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-listen-device-'));
    db = new Database(path.join(dir, 'db.json'), logger);
    await db.connect();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** What the socket was sent, in order: the JSON messages, and `{ type: 'binary', bytes }` for speech. */
class Socket extends EventEmitter {
    readonly OPEN = 1;
    readonly CONNECTING = 0;
    readyState = 1;
    readonly sent: Record<string, unknown>[] = [];
    send(data: string | Buffer): void {
        this.sent.push(typeof data === 'string' ? (JSON.parse(data) as Record<string, unknown>) : { type: 'binary', bytes: data.length });
    }
    close(): void {
        this.readyState = 3;
        this.emit('close');
    }
    audio(ms: number, loud: boolean): void {
        for (let at = 0; at < ms; at += 100) this.emit('message', Buffer.from(new Int16Array(1600).fill(loud ? 5000 : 0).buffer), true);
    }
    /** A phrase: a second of speech, then a second of silence. */
    say(): void {
        this.audio(1000, true);
        this.audio(1000, false);
    }
    text(message: object): void {
        this.emit('message', Buffer.from(JSON.stringify(message)), false);
    }
    of(type: string): Record<string, unknown>[] {
        return this.sent.filter((message) => message.type === type);
    }
    async next(type: string, count = 1, where: (message: Record<string, unknown>) => boolean = () => true): Promise<Record<string, unknown>> {
        for (let i = 0; i < 400; i++) {
            const found = this.sent.filter((message) => message.type === type && where(message));
            if (found.length >= count) return found[count - 1]!;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(`No ${type} message #${count}; got ${JSON.stringify(this.sent.filter((message) => message.type !== 'binary'))}`);
    }
}

/** A tool call as the loop reports it. */
function call(status: ToolCallView['status'], decision?: 'allowed' | 'denied'): ToolCallView {
    return {
        id: 'c1',
        round: 1,
        at: 0,
        provider: 'shop',
        tool: 'buy',
        args: '{}',
        result: status === 'done' ? (decision === 'allowed' ? 'Bought.' : 'Not done.') : '',
        isError: false,
        durationMs: 0,
        providerName: 'Shop',
        providerIcon: '🛒',
        status,
        approval: { summary: 'Buy the shoes for $50', ...(decision ? { decision, at: new Date() } : {}) }
    };
}

/** Writes what it is set to; can fail, or ask the owner about a call first. */
class Responder implements ConversationResponder {
    text = 'It is three. Have a nice day.';
    failWith: Error | null = null;
    asks = false;
    /** A pause before each word, so a reply can be stopped while it is written. */
    wordMs = 0;
    seen: Conversation[] = [];

    async *reply(conversation: Conversation, signal: AbortSignal, options: ReplyOptions = {}): AsyncIterable<ReplyPiece> {
        this.seen.push(conversation);
        if (this.failWith) throw this.failWith;
        if (this.asks) {
            yield { toolCall: call('waiting') };
            const answer = await options.askOwner!({ id: 'c1', summary: 'Buy the shoes for $50', always: null }, signal);
            const decision = answer === 'allowed' ? 'allowed' : 'denied';
            yield { toolCall: call('done', decision) };
            yield { text: decision === 'allowed' ? 'Done, they are bought.' : 'Okay, I didn’t buy them.' };
            return;
        }
        for (const word of this.text.split(/(?<= )/)) {
            if (this.wordMs) await new Promise((resolve) => setTimeout(resolve, this.wordMs));
            if (signal.aborted) return;
            yield { text: word };
        }
    }
}

/** 100 ms of silence at 24 kHz. */
const speech = (ms = 100) => ({ rate: 24_000, channels: 1, pcm: Buffer.alloc(((24_000 * ms) / 1000) * 2) });

interface Setup {
    words: string[];
    /** How long each sentence of a reply sounds: 100 ms by default. */
    speechMs?: number;
    /** The reply's speech fails: its text goes on, unspoken. */
    mute?: boolean;
    voiceTrained?: boolean;
    speaker?: SpeakerTag;
    /** The `android` notification channel; absent: it is off. */
    alerts?: DeviceAlerts;
    /** Why Jarvis can't listen or speak, checked on waking. */
    voiceProblem?: AppError;
    /** Each phrase's transcription can't start: this. */
    listenFails?: AppError;
    /** The workspace's images are pushed to the device (from `<dir>/workspace`). */
    images?: boolean;
}

async function setup(options: Setup) {
    const device: Device = {
        _id: 7,
        kind: 'android',
        name: 'Pixel 6',
        tokenHash: 'a'.repeat(64),
        app: null,
        voiceTrained: options.voiceTrained ?? false,
        createdAt: new Date(),
        lastSeenAt: null
    };
    await db.ai.device.insertOne(device);
    const heard = [...options.words];
    const spoken: string[] = [];
    const said: string[] = [];
    const published: LiveReply[] = [];
    const responder = new Responder();
    let listen: ListenModel;
    const conversation = new ConversationModel({
        logger,
        db,
        responder,
        speaker: {
            speak: async (text) => {
                if (options.mute) throw new AppError(StatusCode.BadGateway, 'api.engine.unreachable', { params: { name: 'tts' } });
                spoken.push(text);
                return speech(options.speechMs);
            }
        },
        onLastOpened: () => listen.conversationChanged()
    });
    const recordings = path.join(dir, 'recordings');
    // The workspace, as the device's images are read from it: which were looked at and which read.
    const workspace = new WorkspaceModel({ logger, db, dir: path.join(dir, 'workspace'), watch: false });
    const looked: string[] = [];
    const read: string[] = [];
    const images = {
        imageInfo: (name: string) => (looked.push(name), workspace.imageInfo(name)),
        image: (name: string) => (read.push(name), workspace.image(name))
    };
    const ctx: ListenContext = {
        logger,
        dir: recordings,
        settings: SETTINGS,
        voice: { listener: async () => 'audio/nemotron', problem: async () => options.voiceProblem ?? null },
        engines: {
            listen: (_ref: string, handlers: LiveHandlers) => {
                if (options.listenFails) throw options.listenFails;
                let resolve!: () => void;
                const done = new Promise<void>((yes) => (resolve = yes));
                return {
                    engineName: 'audio.cpp',
                    transcription: {
                        write: () => undefined,
                        end: () => {
                            handlers.text(heard.shift() ?? '');
                            resolve();
                        },
                        close: () => resolve(),
                        done
                    }
                };
            }
        },
        vad: async () => ({ score: async (frame: Int16Array) => (Math.abs(frame[0] ?? 0) > 1000 ? 0.95 : 0.02) }),
        ...(options.speaker
            ? {
                  people: {
                      identify: async () => options.speaker!,
                      prepare: () => undefined,
                      heard: async () => undefined,
                      used: async () => undefined
                  }
              }
            : {}),
        devices: {
            device: (id) => db.ai.device.findOne(id),
            seen: async (id, app) => void (await db.ai.device.updateSeen(id, new Date(), app)),
            appVersion: async () => '2.1.0',
            conversations: () => conversation,
            say: async (text) => {
                said.push(text);
                return speech();
            },
            publish: (reply) => void published.push(reply),
            ...(options.alerts ? { alerts: options.alerts } : {}),
            ...(options.images ? { images } : {})
        }
    };
    listen = new ListenModel(ctx);
    const socket = new Socket();
    listen.run(socket as unknown as WebSocket, { device });
    await socket.next('ready');
    return { socket, conversation, responder, spoken, said, published, device, listen, looked, read };
}

/** Wakes the device (the button), and waits for it to be awake. */
async function wake(socket: Socket): Promise<void> {
    socket.text({ type: 'wake' });
    await socket.next('state', 1, (message) => message.awake === true);
}

/** The speech messages, in order: `begin <text>`, `audio`, `end`. */
function speechOf(socket: Socket): string[] {
    return socket.sent.flatMap((message) => {
        if (message.type === 'binary') return ['audio'];
        if (message.type !== 'say') return [];
        if ('begin' in message) return [`begin ${(message.begin as { text: string }).text}`];
        return ['end'];
    });
}

/** The activities the device was told on `state`, each once in a row. */
function activities(socket: Socket): string[] {
    const told = socket.of('state').map((message) => String(message.activity));
    return told.filter((activity, at) => activity !== told[at - 1]);
}

/** The activity last told before the first message of this type. */
function activityBefore(socket: Socket, type: string): unknown {
    const at = socket.sent.findIndex((message) => message.type === type);
    return socket.sent
        .slice(0, at)
        .filter((message) => message.type === 'state')
        .at(-1)?.activity;
}

/** Waits until the last `state` says this activity, with `also` true. */
async function settled(socket: Socket, activity: string, also: () => boolean = () => true): Promise<void> {
    for (let i = 0; i < 400; i++) {
        if (socket.of('state').at(-1)?.activity === activity && also()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Not ${activity}: ${JSON.stringify(activities(socket))}`);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a device’s voice turn on the server (docs/android.md)', () => {
    it('hello: the app version noted, and welcome with the device, the mode, asleep, the newest app and the conversation', async () => {
        const { socket } = await setup({ words: [] });
        socket.text({ type: 'hello', app: '1.0.3' });
        expect(await socket.next('welcome')).toEqual({
            type: 'welcome',
            device: { id: 7, name: 'Pixel 6' },
            mode: 'button',
            awake: false,
            appVersion: '2.1.0',
            conversation: null,
            messages: []
        });
        expect((await db.ai.device.findOne(7))?.app).toBe('1.0.3');
        socket.close();
    });

    it('a woken phrase becomes a message in a new conversation, the last opened, with the device on it; the reply is written and spoken', async () => {
        const { socket, conversation, spoken, published } = await setup({ words: ['What time is it?'] });
        await wake(socket);
        socket.say();
        const done = await socket.next('reply', 1, (message) => message.done === true);
        const id = await conversation.lastOpened();
        expect(id).toEqual(expect.any(Number));
        expect(done).toEqual({ type: 'reply', conversation: id, text: 'It is three. Have a nice day.', done: true });
        const saved = await conversation.get(id!);
        expect(saved.messages[0]).toMatchObject({ role: 'user', text: 'What time is it?', device: { id: 7, name: 'Pixel 6' }, dictations: [expect.any(Number)] });
        // No `request` for the device to send: the server sent it.
        expect(socket.of('request')).toHaveLength(0);
        // Each sentence: begin, its speech, end, in order.
        await socket.next('say', 4);
        expect(spoken).toEqual(['It is three.', 'Have a nice day.']);
        expect(speechOf(socket)).toEqual(['begin It is three.', 'audio', 'end', 'begin Have a nice day.', 'audio', 'end']);
        expect(socket.sent.filter((message) => message.type === 'binary').map((message) => message.bytes)).toEqual([4800, 4800]);
        // The conversation and its last messages, once it was made and once the reply was saved.
        const shown = await socket.next('conversation', 1, (message) => (message.messages as unknown[]).length === 2);
        expect(shown).toMatchObject({
            conversation: { id, title: 'What time is it?' },
            messages: [
                { role: 'user', text: 'What time is it?' },
                { role: 'assistant', text: 'It is three. Have a nice day.' }
            ]
        });
        // The screens were shown it live, and told when it ended.
        expect(published.at(-1)).toMatchObject({ conversation: id, text: 'It is three. Have a nice day.', done: true });
        socket.close();
    });

    it('goes to the last conversation opened when there is one; New starts another, made the last opened', async () => {
        const { socket, conversation, responder } = await setup({ words: ['Add milk.', 'Hello.'] });
        await conversation.create({ text: 'Earlier' }, { delta: () => undefined }, new AbortController().signal);
        const first = (await conversation.list())[0]!._id;
        await conversation.setLastOpened(first);
        expect(await socket.next('conversation', 1, (message) => message.conversation !== null)).toMatchObject({ conversation: { id: first } });
        await wake(socket);
        socket.say();
        await socket.next('reply', 1, (message) => message.done === true);
        expect((await conversation.get(first)).messages.map((message) => message.text)).toEqual(['Earlier', 'It is three. Have a nice day.', 'Add milk.', 'It is three. Have a nice day.']);
        expect((await conversation.get(first)).messages.at(-2)).toMatchObject({ text: 'Add milk.', device: { name: 'Pixel 6' } });
        expect(responder.seen.at(-1)?._id).toBe(first);

        socket.text({ type: 'new' });
        await socket.next('conversation', 1, (message) => message.conversation === null);
        expect(await conversation.lastOpened()).toBe(null);
        socket.say();
        await socket.next('reply', 2, (message) => message.done === true);
        const second = await conversation.lastOpened();
        expect(second).not.toBe(first);
        expect((await conversation.get(second!)).messages[0]).toMatchObject({ text: 'Hello.' });
        socket.close();
    });

    it('"new conversation" by voice starts one too', async () => {
        const { socket, conversation, said } = await setup({ words: ['New conversation.'] });
        await conversation.create({ text: 'Earlier' }, { delta: () => undefined }, new AbortController().signal);
        await conversation.setLastOpened((await conversation.list())[0]!._id);
        await wake(socket);
        socket.say();
        await socket.next('conversation', 1, (message) => message.conversation === null);
        expect(await conversation.lastOpened()).toBe(null);
        await socket.next('say', 1);
        expect(said).toEqual(['Okay.']);
        socket.close();
    });

    it('a press is the owner until the voice is trained on the device: another voice asks then, not after', async () => {
        const other: SpeakerTag = { who: 'other', person: null, owner: 0.1, match: null, jarvis: 0.05, short: false };
        const untrained = await setup({ words: ['What time is it?'], speaker: other });
        await wake(untrained.socket);
        untrained.socket.say();
        expect(await untrained.socket.next('heard')).toMatchObject({ use: 'request', speaker: other });
        await untrained.socket.next('reply', 1, (message) => message.done === true);
        untrained.socket.close();
        await db.ai.device.deleteOne(7);

        const trained = await setup({ words: ['What time is it?'], speaker: other, voiceTrained: true });
        await wake(trained.socket);
        trained.socket.say();
        expect(await trained.socket.next('heard')).toMatchObject({ use: 'context' });
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(trained.socket.of('reply')).toHaveLength(0);
        // Only the conversation the untrained device made: nothing was sent from the trained one.
        expect((await trained.conversation.list()).map((summary) => summary.messageCount)).toEqual([2]);
        trained.socket.close();
    });

    it('a tool asking first asks aloud; answered with `answer`', async () => {
        const { socket, responder, said, published } = await setup({ words: ['Order the shoes.'] });
        responder.asks = true;
        await wake(socket);
        socket.say();
        expect(await socket.next('ask')).toEqual({ type: 'ask', id: 'c1', text: 'Buy the shoes for $50' });
        await socket.next('say', 1);
        expect(said).toEqual(['Buy the shoes for $50? Say yes or no.']);
        // The screens see the question too, so their buttons work.
        expect(published.some((reply) => reply.tools.some((shown) => shown.status === 'waiting'))).toBe(true);
        socket.text({ type: 'answer', id: 'c1', yes: true });
        expect(await socket.next('answered')).toEqual({ type: 'answered', id: 'c1', yes: true });
        expect(await socket.next('reply', 1, (message) => message.done === true)).toMatchObject({ text: 'Done, they are bought.' });
        socket.close();
    });

    it('a tool asking first is answered by voice, and a screen’s answer settles it for the device', async () => {
        const voice = await setup({ words: ['Order the shoes.', 'No.'] });
        voice.responder.asks = true;
        await wake(voice.socket);
        voice.socket.say();
        await voice.socket.next('ask');
        voice.socket.say();
        expect(await voice.socket.next('answered')).toEqual({ type: 'answered', id: 'c1', yes: false });
        expect(await voice.socket.next('heard', 2)).toMatchObject({ text: 'No.', use: 'command' });
        expect(await voice.socket.next('reply', 1, (message) => message.done === true)).toMatchObject({ text: 'Okay, I didn’t buy them.' });
        voice.socket.close();
        await db.ai.device.deleteOne(7);

        const screen = await setup({ words: ['Order the shoes.'] });
        screen.responder.asks = true;
        await wake(screen.socket);
        screen.socket.say();
        await screen.socket.next('ask');
        const id = (await screen.conversation.lastOpened())!;
        screen.conversation.approve(id, 'c1', true);
        expect(await screen.socket.next('answered')).toEqual({ type: 'answered', id: 'c1', yes: true });
        // The device's answer, late, changes nothing.
        screen.socket.text({ type: 'answer', id: 'c1', yes: false });
        expect(await screen.socket.next('reply', 1, (message) => message.done === true)).toMatchObject({ text: 'Done, they are bought.' });
        screen.socket.close();
    });

    it('a reply that fails is said briefly and sent as a warning with its key', async () => {
        const { socket, responder, said } = await setup({ words: ['What time is it?'] });
        responder.failWith = new AppError(StatusCode.BadGateway, 'api.engine.unreachable', { params: { name: 'llama' } });
        await wake(socket);
        socket.say();
        expect(await socket.next('warning')).toEqual({ type: 'warning', key: 'api.engine.unreachable', params: { name: 'llama' } });
        await socket.next('say', 1);
        expect(said).toEqual(['I can’t reach llama.']);
        socket.close();
    });

    it('woken while the speech engine isn’t running: says so at once, by its own key', async () => {
        const { socket } = await setup({ words: [], voiceProblem: new AppError(StatusCode.Conflict, 'api.engine.notRunning', { params: { name: 'audio.cpp' } }) });
        await wake(socket);
        expect(await socket.next('warning')).toEqual({ type: 'warning', key: 'api.engine.notRunning', params: { name: 'audio.cpp' } });
        socket.close();
    });

    it('a phrase that can’t be transcribed because its engine is down is sent with that engine’s key', async () => {
        const { socket } = await setup({ words: ['Hello.'], listenFails: new AppError(StatusCode.Conflict, 'api.engine.notRunning', { params: { name: 'audio.cpp' } }) });
        await wake(socket);
        socket.say();
        expect(await socket.next('warning')).toEqual({ type: 'warning', key: 'api.engine.notRunning', params: { name: 'audio.cpp' } });
        socket.close();
    });

    it('talking over the reply with a request stops it: what was left isn’t sent', async () => {
        const { socket, responder } = await setup({ words: ['Tell me a story.', 'What time is it?'], speechMs: 1500 });
        responder.text = 'Once upon a time. There was a fox. It ran far away. The end.';
        await wake(socket);
        socket.say();
        // A second and a half a sentence: the first is under way, the rest wait.
        await socket.next('say', 1);
        socket.text({ type: 'playback', state: 'playing' });
        responder.text = 'It is three.';
        socket.say();
        await socket.next('say', 1, (message) => 'begin' in message && (message.begin as { text: string }).text === 'It is three.');
        // Stopped: the device was told, and the story's other sentences never began.
        const stopAt = socket.sent.findIndex((message) => message.type === 'playback' && message.action === 'stop');
        expect(stopAt).toBeGreaterThan(0);
        const begun = speechOf(socket).filter((line) => line.startsWith('begin'));
        expect(begun).toEqual(['begin Once upon a time.', 'begin It is three.']);
        socket.close();
    });

    it('state carries the activity: idle asleep, listening awake, thinking until the first sentence begins, speaking until the phone has played it', async () => {
        const { socket } = await setup({ words: ['What time is it?'], speechMs: 300 });
        expect(socket.of('state').at(-1)).toMatchObject({ awake: false, activity: 'idle' });
        await wake(socket);
        expect(socket.of('state').at(-1)).toMatchObject({ awake: true, activity: 'listening' });
        socket.say();
        await socket.next('state', 1, (message) => message.activity === 'thinking');
        // Speaking from the first `say` begin: the state that says so comes right after it.
        await socket.next('say', 1);
        const begin = socket.sent.findIndex((message) => message.type === 'say');
        expect(activityBefore(socket, 'say')).toBe('thinking');
        expect(socket.sent.slice(begin).find((message) => message.type === 'state')).toMatchObject({ activity: 'speaking' });
        socket.text({ type: 'playback', state: 'playing' });
        await socket.next('say', 4);
        // All sent and the server's estimate long over: still speaking while the phone plays.
        await pause(800);
        expect(socket.of('state').at(-1)).toMatchObject({ activity: 'speaking' });
        socket.text({ type: 'playback', state: 'idle' });
        await settled(socket, 'listening');
        expect(socket.of('say')).toHaveLength(4);
        expect(activities(socket)).toEqual(['idle', 'listening', 'thinking', 'speaking', 'listening']);
        socket.close();
    });

    it('a reply that ends with no speech goes from thinking back to listening', async () => {
        const { socket } = await setup({ words: ['Hello.'], mute: true });
        await wake(socket);
        socket.say();
        await socket.next('reply', 1, (message) => message.done === true);
        await settled(socket, 'listening', () => activities(socket).includes('thinking'));
        await pause(100);
        expect(activities(socket)).toEqual(['idle', 'listening', 'thinking', 'listening']);
        expect(socket.of('say')).toHaveLength(0);
        socket.close();
    });

    it('a tool asking first: listening while it waits, speaking its question, thinking again once answered', async () => {
        const { socket, responder } = await setup({ words: ['Order the shoes.'] });
        responder.asks = true;
        await wake(socket);
        socket.say();
        await socket.next('ask');
        expect(activityBefore(socket, 'ask')).toBe('listening');
        await settled(socket, 'listening', () => socket.of('say').length === 2);
        socket.text({ type: 'answer', id: 'c1', yes: true });
        await socket.next('reply', 1, (message) => message.done === true);
        await socket.next('say', 4);
        await settled(socket, 'listening');
        expect(activities(socket)).toEqual(['idle', 'listening', 'thinking', 'listening', 'speaking', 'listening', 'thinking', 'speaking', 'listening']);
        socket.close();
    });

    it('a reply that fails: listening with the warning, then speaking the apology', async () => {
        const { socket, responder } = await setup({ words: ['What time is it?'] });
        responder.failWith = new AppError(StatusCode.BadGateway, 'api.engine.unreachable', { params: { name: 'llama' } });
        await wake(socket);
        socket.say();
        await socket.next('warning');
        expect(activityBefore(socket, 'warning')).toBe('listening');
        await socket.next('say', 2);
        await settled(socket, 'listening');
        expect(activities(socket)).toEqual(['idle', 'listening', 'thinking', 'listening', 'speaking', 'listening']);
        socket.close();
    });

    it('a browser’s state has no activity', async () => {
        const listen = new ListenModel({
            logger,
            dir: path.join(dir, 'recordings'),
            settings: SETTINGS,
            voice: { listener: async () => 'audio/nemotron' },
            engines: { listen: () => ({ engineName: 'audio.cpp', transcription: { write: () => undefined, end: () => undefined, close: () => undefined, done: Promise.resolve() } }) },
            vad: async () => ({ score: async () => 0.02 })
        });
        const socket = new Socket();
        listen.run(socket as unknown as WebSocket);
        await socket.next('state');
        expect(socket.of('state')[0]).not.toHaveProperty('activity');
        socket.close();
    });

    it('control stop from the device stops for good: the queue dropped, the reply stopped and saved, playback stop sent, listening; continue does nothing', async () => {
        const { socket, responder, conversation } = await setup({ words: ['Tell me a story.'], speechMs: 1500 });
        responder.text = 'Once upon a time. There was a fox. It ran far away. And then it came back. The end.';
        responder.wordMs = 60;
        await wake(socket);
        socket.say();
        await socket.next('say', 1);
        socket.text({ type: 'playback', state: 'playing' });
        await socket.next('state', 1, (message) => message.activity === 'speaking');
        socket.text({ type: 'control', action: 'stop' });
        const done = await socket.next('reply', 1, (message) => message.done === true);
        expect(socket.of('playback')).toEqual([{ type: 'playback', action: 'stop' }]);
        expect(socket.of('state').at(-1)).toMatchObject({ awake: true, activity: 'listening' });
        // Stopped as it was written: saved as far as it got, marked stopped.
        await socket.next('conversation', 1, (message) => (message.messages as unknown[]).length === 2);
        const id = (await conversation.lastOpened())!;
        const reply = (await conversation.get(id)).messages.at(-1)!;
        expect(reply).toMatchObject({ role: 'assistant', stopped: true });
        expect(reply.text).toBe(done.text);
        expect(reply.text.length).toBeLessThan(responder.text.length);
        // Nothing held: go on has nothing to resume.
        const sent = socket.sent.length;
        socket.text({ type: 'control', action: 'continue' });
        await pause(400);
        expect(socket.sent.slice(sent)).toEqual([]);
        expect(speechOf(socket).filter((line) => line.startsWith('begin'))).toEqual(['begin Once upon a time.']);
        socket.close();
    });

    it('control stop after the reply is written still drops what is queued and tells the phone', async () => {
        const { socket, responder } = await setup({ words: ['Tell me a story.'], speechMs: 1500 });
        responder.text = 'Once upon a time. There was a fox. The end.';
        await wake(socket);
        socket.say();
        await socket.next('reply', 1, (message) => message.done === true);
        await socket.next('say', 1);
        socket.text({ type: 'control', action: 'stop' });
        await pause(300);
        expect(socket.of('playback')).toEqual([{ type: 'playback', action: 'stop' }]);
        expect(speechOf(socket).filter((line) => line.startsWith('begin'))).toEqual(['begin Once upon a time.']);
        expect(socket.of('state').at(-1)).toMatchObject({ awake: true, activity: 'listening' });
        socket.close();
    });

    it('interrupting by voice is unchanged: "stop" holds what is said, "go on" goes on', async () => {
        const { socket, responder } = await setup({ words: ['Tell me a story.', 'Stop.', 'Go on.'], speechMs: 3000 });
        responder.text = 'Once upon a time. There was a fox.';
        await wake(socket);
        socket.say();
        await socket.next('say', 1);
        socket.text({ type: 'playback', state: 'playing' });
        await pause(50);
        socket.say();
        expect(await socket.next('playback')).toEqual({ type: 'playback', action: 'pause' });
        expect(await socket.next('heard', 2)).toMatchObject({ text: 'Stop.', use: 'command' });
        expect(socket.of('playback')).toEqual([{ type: 'playback', action: 'pause' }]);
        // Held, not stopped: still speaking.
        expect(socket.of('state').at(-1)).toMatchObject({ activity: 'speaking' });
        socket.say();
        expect(await socket.next('playback', 2)).toEqual({ type: 'playback', action: 'resume' });
        expect(socket.of('playback').map((message) => message.action)).toEqual(['pause', 'resume']);
        socket.close();
    });

    it('the messages in welcome and conversation carry the device they were said on', async () => {
        const { socket, conversation } = await setup({ words: ['What time is it?'] });
        await wake(socket);
        socket.say();
        await socket.next('reply', 1, (message) => message.done === true);
        const shown = await socket.next('conversation', 1, (message) => (message.messages as unknown[]).length === 2);
        expect(shown.messages).toEqual([
            { id: expect.any(Number), role: 'user', text: 'What time is it?', device: { id: 7, name: 'Pixel 6' } },
            { id: expect.any(Number), role: 'assistant', text: 'It is three. Have a nice day.' }
        ]);
        await conversation.send((await conversation.lastOpened())!, { text: 'Typed.' }, { delta: () => undefined }, new AbortController().signal);
        socket.text({ type: 'hello' });
        const welcome = await socket.next('welcome');
        expect((welcome.messages as Record<string, unknown>[]).map((message) => message.device ?? null)).toEqual([{ id: 7, name: 'Pixel 6' }, null, null, null]);
        socket.close();
    });

    it('a browser’s session is as it was: told `request`, nothing spoken', async () => {
        const listen = new ListenModel({
            logger,
            dir: path.join(dir, 'recordings'),
            settings: SETTINGS,
            voice: { listener: async () => 'audio/nemotron' },
            engines: {
                listen: (_ref: string, handlers: LiveHandlers) => ({
                    engineName: 'audio.cpp',
                    transcription: { write: () => undefined, end: () => handlers.text('Jarvis, what time is it?'), close: () => undefined, done: Promise.resolve() }
                })
            },
            vad: async () => ({ score: async (frame: Int16Array) => (Math.abs(frame[0] ?? 0) > 1000 ? 0.95 : 0.02) }),
            devices: {
                device: async () => null,
                seen: async () => undefined,
                appVersion: async () => null,
                conversations: () => {
                    throw new Error('not for a browser');
                },
                say: async () => {
                    throw new Error('not for a browser');
                }
            }
        });
        const socket = new Socket();
        listen.run(socket as unknown as WebSocket);
        await socket.next('ready');
        socket.say();
        expect(await socket.next('request')).toMatchObject({ text: 'Jarvis, what time is it?' });
        expect(socket.of('welcome')).toHaveLength(0);
        socket.close();
    });
});

describe('workspace images pushed to a device (docs/android.md, Images)', () => {
    const workspaceDir = () => path.join(dir, 'workspace');
    const put = (name: string, bytes: Buffer) => {
        fs.mkdirSync(path.dirname(path.join(workspaceDir(), name)), { recursive: true });
        fs.writeFileSync(path.join(workspaceDir(), name), bytes);
    };
    const images = (socket: Socket, name: string) => socket.of('image').filter((message) => message.path === name);
    const SOUP = Buffer.from([137, 80, 78, 71, 1, 2, 3]);

    it('an image the reply shows is sent once with its bytes, after the text, never inside a sentence; missing and too large ones as missing; web and `..` never read', async () => {
        put('recipes/soup.png', SOUP);
        put('big.png', Buffer.alloc(DEVICE_IMAGE_MAX_BYTES + 1));
        fs.writeFileSync(path.join(dir, 'secret.png'), SOUP);
        const { socket, responder, looked, read } = await setup({ words: ['Show me the soup.'], images: true });
        responder.text = 'Here it is. ![Soup](recipes/soup.png) ![web](https://x.test/a.png) ![up](../secret.png) ![big](big.png) ![gone](gone.png) Enjoy it.';
        await wake(socket);
        socket.say();
        await socket.next('image', 3);
        expect(images(socket, 'recipes/soup.png')).toEqual([{ type: 'image', path: 'recipes/soup.png', mime: 'image/png', data: SOUP.toString('base64') }]);
        expect(images(socket, 'big.png')).toEqual([{ type: 'image', path: 'big.png', missing: true }]);
        expect(images(socket, 'gone.png')).toEqual([{ type: 'image', path: 'gone.png', missing: true }]);
        // Only the image in the workspace, small enough, is read; the web image and the one above it are never looked at.
        expect(read).toEqual(['recipes/soup.png']);
        expect(looked.some((name) => name.includes('secret') || name.includes('x.test'))).toBe(false);
        // After the reply that shows it, and between sentences, never inside one.
        const first = socket.sent.findIndex((message) => message.type === 'image');
        expect(socket.sent.findIndex((message) => message.type === 'reply' && String(message.text).includes('soup.png'))).toBeLessThan(first);
        let inSentence = false;
        for (const message of socket.sent) {
            if (message.type === 'say' && 'begin' in message) inSentence = true;
            if (message.type === 'say' && 'end' in message) inSentence = false;
            if (message.type === 'image') expect(inSentence).toBe(false);
        }
        expect(speechOf(socket).filter((line) => line.startsWith('begin'))).toHaveLength(2);
        // The conversation after the reply shows it too: the device has it as it is, so it isn't sent again.
        await socket.next('conversation', 1, (message) => (message.messages as unknown[]).length === 2);
        await pause(100);
        expect(images(socket, 'recipes/soup.png')).toHaveLength(1);
        expect(read).toEqual(['recipes/soup.png']);
        socket.close();
    });

    it('is sent again once the file changed, and all again when the page asks for the conversation', async () => {
        put('soup.png', SOUP);
        const { socket, conversation, responder, listen } = await setup({ words: ['Show me the soup.'], images: true });
        responder.text = 'Here: ![Soup](soup.png)';
        await wake(socket);
        socket.say();
        await socket.next('image', 1);
        await socket.next('conversation', 1, (message) => (message.messages as unknown[]).length === 2);

        // Another message showing it, unchanged: not sent again.
        const id = (await conversation.lastOpened())!;
        await conversation.send(id, { text: 'Again.' }, { delta: () => undefined }, new AbortController().signal);
        listen.conversationChanged();
        await socket.next('conversation', 1, (message) => (message.messages as unknown[]).length === 4);
        await pause(50);
        expect(socket.of('image')).toHaveLength(1);

        // Changed: sent again with its new bytes.
        const changed = Buffer.from([137, 80, 78, 71, 9, 9]);
        put('soup.png', changed);
        fs.utimesSync(path.join(workspaceDir(), 'soup.png'), new Date(), new Date(Date.now() + 5000));
        await conversation.send(id, { text: 'Once more.' }, { delta: () => undefined }, new AbortController().signal);
        listen.conversationChanged();
        expect(await socket.next('image', 2)).toEqual({ type: 'image', path: 'soup.png', mime: 'image/png', data: changed.toString('base64') });

        // The page opened (it has none): all of them again.
        socket.text({ type: 'conversation' });
        await socket.next('image', 3);
        socket.close();
    });

    it('a browser’s messages and a device without the workspace get no images', async () => {
        put('soup.png', SOUP);
        const { socket, responder, read } = await setup({ words: ['Show me the soup.'] });
        responder.text = 'Here: ![Soup](soup.png)';
        await wake(socket);
        socket.say();
        await socket.next('conversation', 1, (message) => (message.messages as unknown[]).length === 2);
        await pause(50);
        expect(socket.of('image')).toHaveLength(0);
        expect(read).toEqual([]);
        socket.close();
    });
});

describe('a device’s session and the android notification channel', () => {
    it('is told to the channel after welcome, its Stop, Snooze and Got it go to it, and it is gone when it closes', async () => {
        const events: string[] = [];
        const alerts: DeviceAlerts = {
            connected: (link) => {
                events.push(`connected ${link.device.id} ${link.device.kind}`);
                link.send({ type: 'finished', id: 'n:1' });
            },
            disconnected: (link) => void events.push(`disconnected ${link.device.id}`),
            alert: (link, id, action) => void events.push(`alert ${link.device.id} ${id} ${action}`)
        };
        const { socket } = await setup({ words: [], alerts });
        socket.text({ type: 'alert', id: 'n:1', action: 'stop' });
        socket.text({ type: 'hello', app: '1.0.3' });
        await socket.next('finished');
        // What the channel sends comes after welcome.
        expect(socket.sent.map((message) => message.type).slice(-2)).toEqual(['welcome', 'finished']);
        socket.text({ type: 'hello', app: '1.0.3' });
        await socket.next('welcome', 2);
        socket.text({ type: 'alert', id: 's:4:1765000000000', action: 'snooze' });
        socket.text({ type: 'alert', id: 'n:2', action: 'ack' });
        socket.text({ type: 'alert', id: 'n:3', action: 'ring' });
        socket.close();
        // A button before hello is held until welcome, and passed on before the phone is greeted; told once (a second
        // hello isn't a new phone); a wrong action is ignored.
        expect(events).toEqual(['alert 7 n:1 stop', 'connected 7 android', 'alert 7 s:4:1765000000000 snooze', 'alert 7 n:2 ack', 'disconnected 7']);
    });

    it('with the channel off, the phone’s buttons are ignored', async () => {
        const { socket } = await setup({ words: [] });
        socket.text({ type: 'hello' });
        await socket.next('welcome');
        socket.text({ type: 'alert', id: 'n:1', action: 'stop' });
        expect(socket.sent.filter((message) => message.type === 'finished' || message.type === 'upcoming' || message.type === 'notify')).toEqual([]);
        socket.close();
    });
});

describe('the speech sent to a device', () => {
    function stream() {
        const sent: (ListenServerMessage | { type: 'binary' })[] = [];
        let changes = 0;
        const speech = new DeviceSpeech({ send: (message) => void sent.push(message), sendAudio: () => void sent.push({ type: 'binary' }), saying: () => undefined, changed: () => void changes++ });
        return { speech, sent, changes: () => changes };
    }
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it('is sent at most a second ahead of the device; stop drops the rest, and the device is told', async () => {
        const { speech: out, sent } = stream();
        for (const text of ['One.', 'Two.', 'Three.']) out.add({ text, reply: true, audio: Promise.resolve(speech(1500)) });
        await wait(100);
        // The first sentence's first second (and a piece), no more: the device holds the rest of the lead.
        const binaries = sent.filter((message) => message.type === 'binary').length;
        expect(binaries).toBeGreaterThanOrEqual(SPEECH_LEAD_MS / 100);
        expect(binaries).toBeLessThan(15);
        expect(out.state).toBe('playing');
        out.stop();
        const after = sent.length;
        await wait(300);
        expect(sent.length).toBe(after);
        expect(sent.at(-1)).toEqual({ type: 'playback', action: 'stop' });
        expect(sent.filter((message) => message.type === 'say')).toHaveLength(1);
        expect(out.state).toBe('idle');
    });

    it('pause holds sending, and resume goes on', async () => {
        const { speech: out, sent } = stream();
        out.add({ text: 'Long.', reply: true, audio: Promise.resolve(speech(1600)) });
        await wait(50);
        expect(out.pause()).toBe(true);
        expect(sent.at(-1)).toEqual({ type: 'playback', action: 'pause' });
        const held = sent.length;
        await wait(800);
        expect(sent.length).toBe(held);
        expect(out.state).toBe('paused');
        out.resume();
        expect(sent.at(-1)).toEqual({ type: 'playback', action: 'resume' });
        await wait(900);
        expect(sent.at(-1)).toEqual({ type: 'say', end: { seq: 0 } });
        expect(sent.filter((message) => message.type === 'binary')).toHaveLength(16);
    });

    it('a question is said with how to answer it; speech at another rate is made 24 kHz mono', () => {
        expect(question('Send the mail to Bob.')).toBe('Send the mail to Bob? Say yes or no.');
        const stereo = { rate: 48_000, channels: 2, pcm: Buffer.alloc(48_000 * 2 * 2) };
        const mono = toMono(stereo, 24_000);
        expect(mono).toMatchObject({ rate: 24_000, channels: 1 });
        expect(mono.pcm.length).toBe(48_000);
    });
});
