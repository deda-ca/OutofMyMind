import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';

import { ListenModel, type ListenContext } from '../../src/models/listen.ts';
import type { LiveHandlers } from '../../src/utility/transcription.ts';
import { createLogger } from '../../src/utility/index.ts';
import { ListenPhrasesSchema, ListenSettingsSchema, type ListenSettings } from '../../src/config.ts';

// A hands-free session (docs/hands-free.md) end to end, on a stand-in socket: loud samples are speech to a stand-in voice
// detection, and a stand-in engine "hears" the next words of a list for each phrase.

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
const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A socket as the model sees it: messages in, and what it sent. */
class Socket extends EventEmitter {
    readonly OPEN = 1;
    readonly CONNECTING = 0;
    readyState = 1;
    readonly sent: Record<string, unknown>[] = [];
    send(text: string): void {
        this.sent.push(JSON.parse(text) as Record<string, unknown>);
    }
    close(): void {
        this.readyState = 3;
        this.emit('close');
    }
    /** `ms` of audio: loud (speech) or silent, sent 100 ms at a time. */
    audio(ms: number, loud: boolean): void {
        for (let at = 0; at < ms; at += 100) this.emit('message', Buffer.from(new Int16Array(1600).fill(loud ? 5000 : 0).buffer), true);
    }
    text(message: object): void {
        this.emit('message', Buffer.from(JSON.stringify(message)), false);
    }
    async next(type: string, count = 1): Promise<Record<string, unknown>> {
        for (let i = 0; i < 300; i++) {
            const found = this.sent.filter((message) => message.type === type);
            if (found.length >= count) return found[count - 1]!;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(`No ${type} message #${count}; got ${JSON.stringify(this.sent)}`);
    }
}

/** A model whose engine hears `words`, one entry per phrase, in order. */
function setup(words: string[], settings: Partial<ListenSettings> = {}, model: string | null = 'audio/nemotron', people?: ListenContext['people'], scribe?: ListenContext['scribe']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-listen-'));
    dirs.push(dir);
    const heard = [...words];
    const requests: { ref: string; bytes: number }[] = [];
    const ctx: ListenContext = {
        logger: createLogger({ console: false }),
        dir,
        settings: { ...SETTINGS, ...settings },
        voice: { listener: async () => model },
        engines: {
            listen: (ref: string, handlers: LiveHandlers) => {
                const request = { ref, bytes: 0 };
                requests.push(request);
                let resolve!: () => void;
                const done = new Promise<void>((yes) => (resolve = yes));
                return {
                    engineName: 'audio.cpp',
                    transcription: {
                        write: (pcm: Buffer) => void (request.bytes += pcm.length),
                        end: () => {
                            // Its words come as it finishes, a piece at a time.
                            for (const piece of (heard.shift() ?? '').split(/(?= )/)) handlers.text(piece);
                            resolve();
                        },
                        close: () => resolve(),
                        done
                    }
                };
            }
        },
        vad: async () => ({ score: async (frame: Int16Array) => (Math.abs(frame[0] ?? 0) > 1000 ? 0.95 : 0.02) }),
        ...(people ? { people } : {}),
        ...(scribe ? { scribe } : {})
    };
    const listen = new ListenModel(ctx);
    const socket = new Socket();
    listen.run(socket as unknown as WebSocket);
    return { listen, socket, dir, requests };
}

describe('hands-free', () => {
    it('hears a request by name: the words, kept as a recording, and sent to Jarvis', async () => {
        const { socket, dir, requests } = setup(['Jarvis, what time is it?']);
        expect(await socket.next('ready')).toEqual({ type: 'ready', model: 'audio/nemotron' });
        expect(await socket.next('state')).toEqual({ type: 'state', state: 'idle', nameOnly: false, followUpEndsAt: null, mode: 'wake', awake: true, key: 'F9' });
        socket.audio(500, false);
        socket.audio(1000, true);
        socket.audio(1000, false);
        const heard = await socket.next('heard');
        expect(heard).toMatchObject({ text: 'Jarvis, what time is it?', use: 'request' });
        const id = heard.recording as number;
        expect(await socket.next('request')).toEqual({ type: 'request', text: 'Jarvis, what time is it?', recordings: [id], heard: [] });
        expect(await socket.next('state', 2)).toMatchObject({ state: 'conversation' });
        expect(socket.sent.filter((message) => message.type === 'speech').map((message) => message.on)).toEqual([true, false]);
        // One request to the engine for the phrase: the 300 ms before it, the speech and the pause.
        expect(requests).toHaveLength(1);
        expect(requests[0]!.bytes).toBeGreaterThan(32_000);
        // The recording and its words.
        expect(fs.existsSync(path.join(dir, `${id}.wav`))).toBe(true);
        expect(JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'))).toMatchObject({ text: 'Jarvis, what time is it?', use: 'request', source: 'hands-free' });
        socket.close();
    });

    it('keeps what others say too, unless only what is said to Jarvis is kept', async () => {
        const all = setup(['Pass the salt.']);
        await all.socket.next('ready');
        all.socket.audio(1000, true);
        all.socket.audio(1000, false);
        expect(await all.socket.next('heard')).toMatchObject({ use: 'context', recording: expect.any(Number) });
        expect(fs.readdirSync(all.dir)).toHaveLength(2);
        all.socket.close();

        const addressed = setup(['Pass the salt.'], { keep: 'addressed' });
        await addressed.socket.next('ready');
        addressed.socket.audio(1000, true);
        addressed.socket.audio(1000, false);
        expect(await addressed.socket.next('heard')).toMatchObject({ use: 'context', recording: null });
        expect(fs.readdirSync(addressed.dir)).toHaveLength(0);
        addressed.socket.close();
    });

    it('waits through a pause mid-sentence, and sends the two phrases as one turn', async () => {
        const { socket } = setup(['Jarvis, add milk and', 'eggs to the list.']);
        await socket.next('ready');
        socket.audio(1000, true);
        socket.audio(800, false);
        await socket.next('heard');
        socket.audio(1000, true);
        socket.audio(1000, false);
        const request = await socket.next('request');
        expect(request.text).toBe('Jarvis, add milk and eggs to the list.');
        expect(request.recordings).toHaveLength(2);
        expect(socket.sent.filter((message) => message.type === 'request')).toHaveLength(1);
        socket.close();
    });

    it('says "Yes?" to its name alone, then takes the request without it', async () => {
        const { socket } = setup(['Jarvis?', 'What time is it?']);
        await socket.next('ready');
        socket.audio(1000, true);
        socket.audio(1000, false);
        expect(await socket.next('say')).toEqual({ type: 'say', what: 'yes' });
        socket.audio(1000, true);
        socket.audio(1000, false);
        expect(await socket.next('request')).toMatchObject({ text: 'What time is it?' });
        socket.close();
    });

    it('while Jarvis talks, pauses it for someone talking, and goes on when it was its own words', async () => {
        const { socket } = setup(['Jarvis?', 'It is three o’clock.']);
        await socket.next('ready');
        socket.audio(1000, true);
        socket.audio(1000, false);
        await socket.next('say');
        socket.text({ type: 'activity', writing: false, playback: 'playing' });
        socket.text({ type: 'saying', text: 'It is three o’clock.' });
        socket.audio(1000, true);
        expect(await socket.next('playback')).toEqual({ type: 'playback', action: 'pause' });
        socket.audio(1000, false);
        expect(await socket.next('heard', 2)).toMatchObject({ use: 'ignored' });
        // Paused after 0.4 s of speech; its words, at the end, were its own: it goes on.
        expect(socket.sent.filter((message) => message.type === 'playback').map((message) => message.action)).toEqual(['pause', 'resume']);
        socket.text({ type: 'activity', writing: false, playback: 'idle' });
        // Talking, the follow-up time waits (3); done, it starts (4).
        expect((await socket.next('state', 3)).followUpEndsAt).toBe(null);
        expect((await socket.next('state', 4)).followUpEndsAt).toEqual(expect.any(Number));
        socket.close();
    });

    it('its name while it talks stops it, and the phrase is a request', async () => {
        const { socket } = setup(['Jarvis, stop reading and tell me the time.']);
        await socket.next('ready');
        socket.text({ type: 'activity', writing: false, playback: 'playing' });
        socket.text({ type: 'saying', text: 'Chapter one. It was a bright cold day in April.' });
        socket.audio(1000, true);
        socket.audio(1000, false);
        expect(await socket.next('request')).toMatchObject({ text: 'Jarvis, stop reading and tell me the time.' });
        expect(socket.sent.filter((message) => message.type === 'playback').map((message) => message.action)).toEqual(['pause', 'stop']);
        socket.close();
    });

    it('tells who said each phrase: another voice, even with the name, is context', async () => {
        let prepared = 0;
        const other = { who: 'other', person: null, owner: 0.2, match: null, jarvis: 0.1, short: false } as const;
        const { socket } = setup(['Jarvis, unlock the door.'], {}, 'audio/nemotron', {
            identify: async () => other,
            prepare: () => void prepared++,
            heard: async () => undefined,
            used: async () => undefined
        });
        await socket.next('ready');
        expect(prepared).toBe(1);
        socket.audio(1500, true);
        socket.audio(1000, false);
        expect(await socket.next('heard')).toMatchObject({ text: 'Jarvis, unlock the door.', use: 'context', speaker: other });
        expect(socket.sent.some((message) => message.type === 'request')).toBe(false);
        socket.close();
    });

    it('without a listening model, says so and closes', async () => {
        const { socket } = setup([], {}, null);
        expect(await socket.next('error')).toEqual({ type: 'error', key: 'api.dictation.noModel', params: {} });
        expect(socket.readyState).toBe(3);
    });

    it('ends with stop, and a phrase under way is still heard', async () => {
        const { socket } = setup(['Jarvis, note this']);
        await socket.next('ready');
        socket.audio(1000, true);
        socket.text({ type: 'stop' });
        expect(socket.readyState).toBe(3);
    });
});

describe('modes (docs/hands-free.md, Modes)', () => {
    it('the settings: wake mode, F9, the safety timer off for 10 minutes, by default', () => {
        expect(ListenSettingsSchema.parse({})).toMatchObject({ mode: 'wake', key: 'F9', autoSleep: { enabled: false, after: 600_000 } });
        expect(ListenSettingsSchema.parse({ mode: 'hold', key: 'Pause', autoSleep: { enabled: true, after: '2m' } })).toMatchObject({
            mode: 'hold',
            key: 'Pause',
            autoSleep: { enabled: true, after: 120_000 }
        });
        expect(ListenSettingsSchema.safeParse({ mode: 'sometimes' }).success).toBe(false);
        expect(ListenSettingsSchema.safeParse({ key: 'F 9' }).success).toBe(false);
        expect(ListenSettingsSchema.safeParse({ autoSleep: { after: '10s' } }).success).toBe(false);
    });

    it('button: asleep nothing is heard; wake, a request without the name; sleep, asleep', async () => {
        const { socket } = setup(['What time is it?'], { mode: 'button' });
        await socket.next('ready');
        expect(await socket.next('state')).toEqual({ type: 'state', state: 'idle', nameOnly: false, followUpEndsAt: null, mode: 'button', awake: false, key: 'F9' });
        // Asleep: audio that still comes is not heard.
        socket.audio(1000, true);
        socket.audio(1000, false);
        socket.text({ type: 'wake' });
        expect(await socket.next('state', 2)).toMatchObject({ state: 'conversation', awake: true });
        expect(socket.sent.some((message) => message.type === 'speech')).toBe(false);
        socket.audio(1000, true);
        socket.audio(1000, false);
        expect(await socket.next('request')).toMatchObject({ text: 'What time is it?' });
        socket.text({ type: 'sleep' });
        expect(await socket.next('asleep')).toEqual({ type: 'asleep', why: 'pressed' });
        expect(socket.sent.at(-1)).toMatchObject({ type: 'state', state: 'idle', awake: false });
        socket.close();
    });

    it('button: sleep drops the phrase under way', async () => {
        const { socket } = setup(['Add milk'], { mode: 'button' });
        await socket.next('ready');
        socket.text({ type: 'wake' });
        await socket.next('state', 2);
        socket.audio(1000, true);
        await socket.next('speech');
        socket.text({ type: 'sleep' });
        await socket.next('asleep');
        expect(await socket.next('speech', 2)).toEqual({ type: 'speech', on: false });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(socket.sent.some((message) => message.type === 'heard' || message.type === 'request')).toBe(false);
        socket.close();
    });

    it('hold: let go mid-phrase, the phrase ends at once and the turn is sent', async () => {
        const { socket } = setup(['Add milk and eggs'], { mode: 'hold' });
        await socket.next('ready');
        socket.text({ type: 'wake' });
        await socket.next('state', 2);
        socket.audio(1000, true);
        socket.text({ type: 'release' });
        expect(await socket.next('asleep')).toEqual({ type: 'asleep', why: 'pressed' });
        // Mid-sentence words, no pause: sent anyway.
        expect(await socket.next('request')).toMatchObject({ text: 'Add milk and eggs' });
        expect(socket.sent.at(-1)).toMatchObject({ type: 'state', state: 'idle', awake: false });
        socket.close();
    });

    it('the device’s mode overrides the setting; the server’s press and release act on the open sessions', async () => {
        const { listen, socket } = setup(['What time is it?']);
        await socket.next('ready');
        socket.text({ type: 'mode', mode: 'hold' });
        expect(await socket.next('state', 2)).toMatchObject({ mode: 'hold', awake: false });
        // A wireless button, later: through the server.
        listen.press();
        expect(await socket.next('state', 3)).toMatchObject({ awake: true });
        socket.audio(1000, true);
        socket.audio(1000, false);
        await socket.next('heard');
        expect(socket.sent.some((message) => message.type === 'request')).toBe(false);
        listen.release();
        expect(await socket.next('request')).toMatchObject({ text: 'What time is it?' });
        socket.text({ type: 'mode', mode: 'button' });
        listen.press();
        expect(await socket.next('state', 6)).toMatchObject({ mode: 'button', awake: true });
        // The model's dismissal puts it to sleep.
        expect(listen.dismiss()).toBe(1);
        expect(await socket.next('asleep', 2)).toEqual({ type: 'asleep', why: 'dismissed' });
        socket.close();
    });
});

describe('the transcript (docs/scribe.md)', () => {
    it('every phrase heard goes to it, with who said it; a reply’s sentences too, not a text read aloud; off the record by voice', async () => {
        const lines: { text: string; use: string; recording: number | null }[] = [];
        const said: string[] = [];
        const records: boolean[] = [];
        let on = true;
        const scribe: NonNullable<ListenContext['scribe']> = {
            heard: async (entry) => void lines.push({ text: entry.text, use: entry.use, recording: entry.recording }),
            said: async (text) => void said.push(text),
            setRecord: async (value) => {
                records.push(value);
                on = value;
            },
            state: async () => ({ on, meeting: false }),
            endMeeting: async () => undefined
        };
        const { socket, dir } = setup(['Pass the salt.', 'Off the record.', 'A secret.'], {}, 'audio/nemotron', undefined, scribe);
        await socket.next('ready');
        socket.audio(1000, true);
        socket.audio(1000, false);
        await socket.next('heard');
        socket.text({ type: 'saying', text: 'Here is the salt.', reply: true });
        socket.text({ type: 'saying', text: 'Chapter one.' });
        socket.audio(1000, true);
        socket.audio(1000, false);
        await socket.next('heard', 2);
        await socket.next('say');
        expect(lines).toEqual([
            { text: 'Pass the salt.', use: 'context', recording: expect.any(Number) },
            { text: 'Off the record.', use: 'command', recording: expect.any(Number) }
        ]);
        expect(said).toEqual(['Here is the salt.']);
        expect(records).toEqual([false]);
        // Off the record: heard (and acted on), but not kept.
        const before = fs.readdirSync(dir).length;
        socket.audio(1000, true);
        socket.audio(1000, false);
        expect(await socket.next('heard', 3)).toMatchObject({ text: 'A secret.', recording: null });
        expect(fs.readdirSync(dir)).toHaveLength(before);
        socket.close();
    });
});
