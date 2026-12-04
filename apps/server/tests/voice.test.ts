import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';
import { VoiceWaitSchema } from '../src/types/index.ts';

// The voice routes (docs/voices.md) on a real server, speaking through the fake engine (tests/fixtures/fake-engine.ts),
// run as a llama.cpp engine Jarvis only talks to.

const FAKE = path.join(import.meta.dirname, 'fixtures/fake-engine.ts');

let t: TestServer;
let jwt: string;
let engine: ChildProcess | null = null;

afterEach(async () => {
    await t?.close();
    engine?.kill('SIGKILL');
    engine = null;
});

async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

/** A server with the fake engine as its voice (`fake/tts`), which refuses to speak without one. */
async function setup(): Promise<void> {
    const port = await freePort();
    engine = spawn(process.execPath, [FAKE, '--port', String(port), '--need-voice'], { stdio: 'ignore' });
    const url = `http://127.0.0.1:${port}`;
    for (
        let tries = 0;
        tries < 100 &&
        !(await fetch(`${url}/health`).then(
            (response) => response.ok,
            () => false
        ));
        tries++
    )
        await new Promise((resolve) => setTimeout(resolve, 50));
    t = await startTestServer({ ai: { voice: { tts: 'fake/tts' }, engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const call = (path: string, init: { method?: string; body?: unknown; token?: boolean } = {}) =>
    fetch(`${t.url}/ai/voice${path}`, {
        method: init.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });

/** A 16-bit PCM WAV, 24 kHz mono, of `frames` silent frames. */
function wav(frames: number): Buffer {
    const data = Buffer.alloc(frames * 2);
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVEfmt ', 8, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(24000, 24);
    header.writeUInt32LE(48000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}

const keyOf = async (response: Response) => ((await response.json()) as { key: string }).key;

describe('voice routes', () => {
    it('adds a voice, lists it, serves its recording, and deletes it', async () => {
        await setup();
        expect(await (await call('')).json()).toEqual({
            dir: path.join(t.dir, 'system', 'media', 'voices'),
            voices: [],
            model: null,
            defaultModel: 'fake/tts',
            voice: null,
            speed: 1,
            stt: null,
            sttDefault: null,
            wait: VoiceWaitSchema.parse({})
        });

        // A recording of 4 MB, as base64: past the default body limit.
        const big = wav(2 * 1024 * 1024);
        const added = await call('', { method: 'POST', body: { name: 'Zoe Bright', transcript: 'I am Zoe.', audio: big.toString('base64') } });
        expect(added.status).toBe(201);
        const list = (await (await call('')).json()) as { voices: { name: string; transcript: string; seconds: number }[] };
        expect(list.voices).toEqual([{ name: 'Zoe Bright', transcript: 'I am Zoe.', bytes: big.length, seconds: 87.4, rate: 24000, channels: 1 }]);
        expect(fs.existsSync(path.join(t.dir, 'system', 'media', 'voices', 'Zoe Bright', 'reference.wav'))).toBe(true);

        const audio = await call('/Zoe%20Bright/audio');
        expect(audio.headers.get('content-type')).toBe('audio/wav');
        expect(Buffer.from(await audio.arrayBuffer()).equals(big)).toBe(true);

        expect((await call('/Zoe%20Bright', { method: 'DELETE' })).status).toBe(200);
        expect(await keyOf(await call('/Zoe%20Bright', { method: 'DELETE' }))).toBe('api.voice.notFound');
    });

    it('takes texts to say ahead, checked', async () => {
        await setup();
        expect(await (await call('/prepare', { method: 'POST', body: { texts: ['One moment.', 'One moment.', 'Just a second.'] } })).json()).toEqual({ added: 2 });
        expect(await keyOf(await call('/prepare', { method: 'POST', body: { texts: [] } }))).toBe('api.error.validation');
    });

    it('refuses a bad name, a taken one, a recording that is not a WAV, and a call without a token', async () => {
        await setup();
        const audio = wav(10).toString('base64');
        expect(await keyOf(await call('', { method: 'POST', body: { name: '../up', transcript: 'Hi.', audio } }))).toBe('api.error.validation');
        expect((await call('', { method: 'POST', body: { name: 'zoe', transcript: 'Hi.', audio } })).status).toBe(201);
        const taken = await call('', { method: 'POST', body: { name: 'Zoe', transcript: 'Hi.', audio } });
        expect(taken.status).toBe(409);
        expect(await keyOf(taken)).toBe('api.voice.nameTaken');
        const bad = await call('', { method: 'POST', body: { name: 'mp3', transcript: 'Hi.', audio: Buffer.from('ID3...').toString('base64') } });
        expect(bad.status).toBe(422);
        expect(await keyOf(bad)).toBe('api.voice.badAudio');
        expect((await call('', { token: false })).status).toBe(401);
    });

    it('chooses a voice, which every speech request then carries, and tries one', async () => {
        await setup();
        // No voice: the engine refuses.
        const refused = await call('/speak', { method: 'POST', body: { text: 'Hello.' } });
        expect(refused.status).toBe(502);
        expect(await keyOf(refused)).toBe('api.engine.speechFailed');

        await call('', { method: 'POST', body: { name: 'zoe', transcript: 'I am Zoe.', audio: wav(10).toString('base64') } });
        expect((await call('/choice', { method: 'PUT', body: { voice: 'zoe', model: 'fake/tts' } })).status).toBe(200);
        expect(await (await call('')).json()).toMatchObject({ model: 'fake/tts', voice: 'zoe' });
        const spoken = (await (await call('/speak', { method: 'POST', body: { text: 'Hello.' } })).json()) as { rate: number; channels: number; pcm: string };
        expect(spoken).toMatchObject({ rate: 24000, channels: 1 });
        expect(Buffer.from(spoken.pcm, 'base64').length).toBe('Hello.'.length * 2);

        expect(await keyOf(await call('/choice', { method: 'PUT', body: { voice: 'nobody' } }))).toBe('api.voice.notFound');
        expect(await keyOf(await call('/choice', { method: 'PUT', body: { model: 'no-slash' } }))).toBe('api.error.validation');
        expect(await keyOf(await call('/choice', { method: 'PUT', body: { speed: 3 } }))).toBe('api.error.validation');
        expect((await call('/choice', { method: 'PUT', body: { speed: 1.5 } })).status).toBe(200);
        expect(await (await call('')).json()).toMatchObject({ model: 'fake/tts', voice: 'zoe', speed: 1.5 });
    });
});
