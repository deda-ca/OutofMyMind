import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import { startTestServer, type TestServer } from './helpers.ts';
import { parseWav } from '../src/utility/speech.ts';

// The dictation socket (docs/dictation.md) on a real server, streaming to a stand-in for audio.cpp's live endpoint in
// this process: a delta for each piece of audio (its size), the end when the body ends.

let t: TestServer;
let jwt: string;
let engine: http.Server | null = null;
/** What the stand-in saw: the query, the bytes, whether the body ended. */
let seen: { query: string; bytes: number; ended: boolean };

afterEach(async () => {
    await t?.close();
    engine?.closeAllConnections();
    await new Promise((resolve) => (engine ? engine.close(resolve) : resolve(undefined)));
    engine = null;
});

/** The stand-in audio.cpp. `refuse`: answers 400 with this message. */
async function startEngine(options: { refuse?: string } = {}): Promise<string> {
    seen = { query: '', bytes: 0, ended: false };
    engine = http.createServer((request, response) => {
        seen.query = request.url!;
        if (options.refuse) {
            response.writeHead(400, { 'Content-Type': 'application/json' });
            return void response.end(JSON.stringify({ error: { message: options.refuse } }));
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        request.on('data', (chunk: Buffer) => {
            seen.bytes += chunk.length;
            response.write(`data: ${JSON.stringify({ type: 'transcript.text.delta', delta: `${chunk.length} ` })}\n\n`);
        });
        request.on('end', () => {
            seen.ended = true;
            response.write(`data: ${JSON.stringify({ type: 'transcript.text.done', text: '' })}\n\n`);
            response.end('data: [DONE]\n\n');
        });
    });
    await new Promise<void>((resolve) => engine!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(engine.address() as net.AddressInfo).port}`;
}

/** A server whose speech-to-text model is the stand-in's (`audio/r2t2`), unless `stt` is false. */
async function setup(options: { refuse?: string; stt?: boolean } = {}): Promise<void> {
    const url = await startEngine(options);
    t = await startTestServer({
        ai: { voice: { ...(options.stt === false ? {} : { stt: 'audio/r2t2' }), sttOptions: { language: 'English' } }, engines: [{ id: 'audio', name: 'audio.cpp', kind: 'audiocpp', url }] }
    });
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

/** A dictation socket, with the messages it gets. */
function open(token: string | null = jwt): { socket: WebSocket; messages: Record<string, unknown>[]; closed: Promise<void>; next: (type: string) => Promise<Record<string, unknown>> } {
    const protocols = token === null ? ['jarvis'] : ['jarvis', `bearer.${token}`];
    const socket = new WebSocket(`${t.url.replace('http:', 'ws:')}/assistant/dictation`, protocols);
    const messages: Record<string, unknown>[] = [];
    socket.on('message', (data) => messages.push(JSON.parse(String(data)) as Record<string, unknown>));
    const closed = new Promise<void>((resolve) => socket.on('close', () => resolve()));
    const next = async (type: string) => {
        for (let i = 0; i < 300; i++) {
            const found = messages.find((message) => message.type === type);
            if (found) return found;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(`No ${type} message; got ${JSON.stringify(messages)}`);
    };
    return { socket, messages, closed, next };
}

const opened = (socket: WebSocket) => new Promise<void>((resolve, reject) => (socket.once('open', resolve), socket.once('error', reject)));

describe('/assistant/dictation', () => {
    it('needs the access token, and is a 401 without it', async () => {
        await setup();
        for (const token of [null, 'not-a-token']) {
            const { socket } = open(token);
            const status = await new Promise<number>((resolve) => socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0)));
            expect(status).toBe(401);
        }
        const nowhere = new WebSocket(`${t.url.replace('http:', 'ws:')}/assistant/elsewhere`, ['jarvis', `bearer.${jwt}`]);
        expect(await new Promise<number>((resolve) => nowhere.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0)))).toBe(404);
    });

    it('streams the audio to the model, sends the words as they come, and on stop the rest, then done', async () => {
        await setup();
        const { socket, messages, closed, next } = open();
        await opened(socket);
        expect(socket.protocol).toBe('jarvis');
        // Sent before ready: kept and passed on.
        socket.send(Buffer.alloc(3200));
        const ready = await next('ready');
        expect(ready).toMatchObject({ model: 'audio/r2t2' });
        expect(await next('text')).toEqual({ type: 'text', text: '3200 ' });
        socket.send(Buffer.alloc(1600));
        socket.send(JSON.stringify({ type: 'stop' }));
        await next('done');
        await closed;
        expect(messages.map((message) => message.type)).toEqual(['ready', 'text', 'text', 'done']);
        expect(messages[2]).toEqual({ type: 'text', text: '1600 ' });
        expect(seen).toMatchObject({ bytes: 4800, ended: true });
        expect(seen.query).toBe('/v1/audio/transcriptions/live?model=r2t2&sample_rate=16000&channels=1&sample_format=s16le&language=English');

        // The recording, as a 16 kHz WAV of what was sent.
        const response = await fetch(`${t.url}/assistant/dictation/${ready.id}/audio`, { headers: { authorization: `Bearer ${jwt}` } });
        expect(response.headers.get('content-type')).toContain('audio/wav');
        const wav = parseWav(Buffer.from(await response.arrayBuffer()));
        expect({ rate: wav.rate, channels: wav.channels, bytes: wav.pcm.length }).toEqual({ rate: 16000, channels: 1, bytes: 4800 });
        expect((await fetch(`${t.url}/assistant/dictation/${ready.id}/audio`)).status).toBe(401);
        expect((await fetch(`${t.url}/assistant/dictation/1/audio`, { headers: { authorization: `Bearer ${jwt}` } })).status).toBe(404);
    });

    it('ends the audio properly and keeps the recording when the socket closes without stop', async () => {
        await setup();
        const { socket, next } = open();
        await opened(socket);
        const ready = await next('ready');
        socket.send(Buffer.alloc(3200));
        await next('text');
        socket.close();
        for (let i = 0; i < 300 && !seen.ended; i++) await new Promise((resolve) => setTimeout(resolve, 10));
        expect(seen.ended).toBe(true);
        const file = path.join(t.dir, 'system', 'media', 'dictations', `${ready.id}.wav`);
        for (let i = 0; i < 300 && parseWav(fs.readFileSync(file)).pcm.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
        expect(parseWav(fs.readFileSync(file)).pcm.length).toBe(3200);
    });

    it('says why when the engine refuses, and deletes a recording with no audio', async () => {
        await setup({ refuse: 'model r2t2 is not configured for streaming' });
        const { socket, closed, next } = open();
        await opened(socket);
        const ready = await next('ready');
        socket.send(Buffer.alloc(320));
        expect(await next('error')).toEqual({ type: 'error', key: 'api.dictation.failed', params: { name: 'audio.cpp', reason: 'model r2t2 is not configured for streaming' } });
        await closed;
        expect(fs.existsSync(path.join(t.dir, 'system', 'media', 'dictations', `${ready.id}.wav`))).toBe(true);

        const quiet = open();
        await opened(quiet.socket);
        const second = await quiet.next('ready');
        quiet.socket.send(JSON.stringify({ type: 'stop' }));
        await quiet.closed;
        for (let i = 0; i < 100 && fs.existsSync(path.join(t.dir, 'system', 'media', 'dictations', `${second.id}.wav`)); i++) await new Promise((resolve) => setTimeout(resolve, 10));
        expect(fs.existsSync(path.join(t.dir, 'system', 'media', 'dictations', `${second.id}.wav`))).toBe(false);
    });

    it('says so when there is no speech-to-text model, and listens with the one chosen', async () => {
        await setup({ stt: false });
        const { socket, closed, next } = open();
        await opened(socket);
        expect(await next('error')).toEqual({ type: 'error', key: 'api.dictation.noModel', params: {} });
        await closed;

        const choose = await fetch(`${t.url}/ai/voice/choice`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', authorization: `Bearer ${jwt}` },
            body: JSON.stringify({ stt: 'audio/r2t2' })
        });
        expect(choose.status).toBe(200);
        expect(await (await fetch(`${t.url}/ai/voice`, { headers: { authorization: `Bearer ${jwt}` } })).json()).toMatchObject({ stt: 'audio/r2t2', sttDefault: null });
        const again = open();
        await opened(again.socket);
        expect(await again.next('ready')).toMatchObject({ model: 'audio/r2t2' });
        again.socket.close();
    });

    it('stops a dictation whose audio arrives damaged', async () => {
        await setup();
        const { socket, closed, next } = open();
        await opened(socket);
        await next('ready');
        socket.send(Buffer.alloc(3));
        expect(await next('error')).toMatchObject({ key: 'api.dictation.badAudio' });
        await closed;
    });
});
