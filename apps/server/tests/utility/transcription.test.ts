import http from 'node:http';
import type net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import { audiocppEvent, audiocppLive, realtimeEvent, realtimeLive, type LiveHandlers } from '../../src/utility/transcription.ts';

// The live transcription connectors (docs/dictation.md, The engines), against small stand-ins for audio.cpp's live endpoint
// and llama.cpp's realtime WebSocket, in this process.

let server: http.Server | null = null;

afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    server = null;
});

async function listen(handler: http.RequestListener): Promise<string> {
    server = http.createServer(handler);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
}

/** Handlers that record what they were told. */
function recorder(): LiveHandlers & { said: string[] } {
    const said: string[] = [];
    return { said, text: (text) => said.push(`text:${text}`), partial: (text) => said.push(`partial:${text}`) };
}

const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

describe('audiocppEvent', () => {
    it('appends deltas, shows partials without what is already written, and gives what done adds', () => {
        const state = { committed: '', partial: false };
        const handlers = recorder();
        expect(audiocppEvent({ type: 'transcript.text.delta', delta: 'Hello' }, state, handlers)).toBeNull();
        expect(audiocppEvent({ type: 'transcript.text.partial', text: 'Hello wor' }, state, handlers)).toBeNull();
        expect(audiocppEvent({ type: 'transcript.text.delta', delta: ' world.' }, state, handlers)).toBeNull();
        expect(audiocppEvent({ type: 'transcript.text.done', text: 'Hello world. Bye.' }, state, handlers)).toBe('done');
        expect(handlers.said).toEqual(['text:Hello', 'partial: wor', 'partial:', 'text: world.', 'text: Bye.']);
    });

    it('reads an error event', () => {
        expect(audiocppEvent({ type: 'error', error: { message: 'model is busy' } }, { committed: '', partial: false }, recorder())).toEqual({ error: 'model is busy' });
    });
});

describe('audiocppLive', () => {
    it('streams the PCM as a chunked body and gets the words while it is still sending', async () => {
        let query: URLSearchParams | null = null;
        let received = 0;
        let ended = false;
        const url = await listen((request, response) => {
            query = new URL(request.url!, 'http://x').searchParams;
            expect(request.headers['transfer-encoding']).toBe('chunked');
            expect(request.headers.expect).toBeUndefined();
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            let words = '';
            request.on('data', (chunk: Buffer) => {
                received += chunk.length;
                const word = `w${received} `;
                words += word;
                response.write(`data: ${JSON.stringify({ type: 'transcript.text.delta', delta: word })}\n\n`);
            });
            request.on('end', () => {
                ended = true;
                response.write(`data: ${JSON.stringify({ type: 'transcript.text.done', text: words })}\n\n`);
                response.end('data: [DONE]\n\n');
            });
        });
        const handlers = recorder();
        const live = audiocppLive({ url, model: 'r2t2', rate: 16000, options: { language: 'English' } }, handlers);
        live.write(Buffer.alloc(3200));
        // The words of the first piece come back before the audio has ended.
        await until(() => handlers.said.length > 0);
        expect(handlers.said).toEqual(['text:w3200 ']);
        expect(ended).toBe(false);
        live.write(Buffer.alloc(3200));
        await until(() => handlers.said.length > 1);
        live.end();
        await live.done;
        expect(handlers.said).toEqual(['text:w3200 ', 'text:w6400 ']);
        expect(Object.fromEntries(query!)).toEqual({ model: 'r2t2', sample_rate: '16000', channels: '1', sample_format: 's16le', language: 'English' });
    });

    it("fails with the engine's reason when it refuses", async () => {
        const url = await listen((_request, response) => {
            response.writeHead(400, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ error: { message: 'model r2t2 is not configured for streaming' } }));
        });
        const live = audiocppLive({ url, model: 'r2t2', rate: 16000 }, recorder());
        live.write(Buffer.alloc(320));
        live.end();
        await expect(live.done).rejects.toThrow('model r2t2 is not configured for streaming');
    });

    it('fails on an error event, and when the stream stops without its end', async () => {
        const url = await listen((request, response) => {
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            request.once('data', () => response.end(`data: ${JSON.stringify({ type: 'error', error: { message: 'idle timeout' } })}\n\n`));
        });
        const live = audiocppLive({ url, model: 'm', rate: 16000 }, recorder());
        live.write(Buffer.alloc(320));
        await expect(live.done).rejects.toThrow('idle timeout');
    });

    it('close ends the body properly (audio.cpp refuses a cut one) and says nothing more', async () => {
        let ended = false;
        const url = await listen((request, response) => {
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            request.on('data', () => response.write(`data: ${JSON.stringify({ type: 'transcript.text.delta', delta: 'x' })}\n\n`));
            request.on('end', () => {
                ended = true;
                response.end('data: [DONE]\n\n');
            });
        });
        const handlers = recorder();
        const live = audiocppLive({ url, model: 'm', rate: 16000 }, handlers);
        live.close();
        await live.done;
        expect(ended).toBe(true);
        expect(handlers.said).toEqual([]);
    });
});

describe('realtimeEvent', () => {
    it('appends deltas and reads errors', () => {
        const handlers = recorder();
        expect(realtimeEvent({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: 'Hi' }, handlers)).toBeNull();
        expect(realtimeEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'Hi' }, handlers)).toBeNull();
        expect(realtimeEvent({ type: 'error', error: { message: 'The current model does not support realtime transcription.' } }, handlers)).toEqual({
            error: 'The current model does not support realtime transcription.'
        });
        expect(handlers.said).toEqual(['text:Hi']);
    });
});

describe('realtimeLive', () => {
    /** A stand-in for llama.cpp's `/v1/realtime`: a delta per append (the bytes it carried), the end after a final commit. */
    async function realtimeServer(options: { refuse?: string } = {}): Promise<{ url: string; seen: { path: string; auth: string | undefined; events: Record<string, unknown>[] } }> {
        const seen = { path: '', auth: undefined as string | undefined, events: [] as Record<string, unknown>[] };
        const url = await listen((_request, response) => response.writeHead(404).end());
        const sockets = new WebSocketServer({ server: server! });
        sockets.on('connection', (socket, request) => {
            seen.path = request.url!;
            seen.auth = request.headers.authorization;
            if (options.refuse) {
                socket.send(JSON.stringify({ type: 'error', error: { message: options.refuse } }));
                return socket.close();
            }
            socket.send(JSON.stringify({ type: 'session.created', session: {} }));
            socket.on('message', (data) => {
                const event = JSON.parse(String(data)) as { type: string; audio?: string; final?: boolean };
                seen.events.push(event);
                if (event.type === 'input_audio_buffer.append') {
                    socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'i1', delta: `${Buffer.from(event.audio!, 'base64').length} ` }));
                } else if (event.type === 'input_audio_buffer.commit' && event.final) {
                    socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i1', transcript: '…' }));
                    socket.close();
                }
            });
        });
        return { url, seen };
    }

    it('sets the rate, sends the audio as base64 appends, and ends with a final commit', async () => {
        const { url, seen } = await realtimeServer();
        const handlers = recorder();
        // Written before the socket opens: kept, in order.
        const live = realtimeLive({ url, apiKey: 'secret', model: 'voxtral', rate: 16000 }, handlers);
        live.write(Buffer.alloc(3200));
        live.write(Buffer.alloc(1600));
        await until(() => handlers.said.length === 2);
        live.end();
        await live.done;
        expect(handlers.said).toEqual(['text:3200 ', 'text:1600 ']);
        expect(seen.path).toBe('/v1/realtime?model=voxtral&intent=transcription');
        expect(seen.auth).toBe('Bearer secret');
        expect(seen.events.map((event) => event.type)).toEqual(['session.update', 'input_audio_buffer.append', 'input_audio_buffer.append', 'input_audio_buffer.commit']);
        expect(seen.events[0]).toEqual({ type: 'session.update', session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 16000 } } } } });
        expect(seen.events[3]).toEqual({ type: 'input_audio_buffer.commit', final: true });
    });

    it("fails with the engine's reason when the model doesn't stream", async () => {
        const { url } = await realtimeServer({ refuse: 'The current model does not support realtime transcription.' });
        const live = realtimeLive({ url, model: 'qwen3-asr', rate: 16000 }, recorder());
        await expect(live.done).rejects.toThrow('The current model does not support realtime transcription.');
    });

    it('fails when the engine closes before the end, and when it cannot be reached', async () => {
        const url = await listen((_request, response) => response.writeHead(404).end());
        new WebSocketServer({ server: server! }).on('connection', (socket) => socket.close(1011, 'slot died'));
        const live = realtimeLive({ url, model: 'm', rate: 16000 }, recorder());
        await expect(live.done).rejects.toThrow('slot died');

        const nowhere = realtimeLive({ url: 'http://127.0.0.1:1', model: 'm', rate: 16000 }, recorder());
        await expect(nowhere.done).rejects.toThrow();
    });
});
