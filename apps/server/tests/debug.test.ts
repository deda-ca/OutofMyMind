import { afterEach, describe, expect, it, vi } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';
import { DEBUG_STREAMS } from '../src/models/debug.ts';

// System → Debug's route (docs/debug.md) on a real server.

let t: TestServer;
let streams: AbortController[] = [];

afterEach(async () => {
    for (const abort of streams.splice(0)) abort.abort();
    await t?.close();
});

async function setup(): Promise<string> {
    t = await startTestServer({ log: { output: [], level: 'info' } });
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const refresh = await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } });
    return ((await refresh.json()) as { jwt: string }).jwt;
}

/** Opens the stream; `messages` fills as it reads. */
async function open(jwt: string) {
    const abort = new AbortController();
    streams.push(abort);
    const response = await fetch(`${t.url}/system/debug/stream`, { headers: { authorization: `Bearer ${jwt}` }, signal: abort.signal });
    const messages: { event: string; data: any }[] = [];
    void (async () => {
        if (!response.ok || !response.body) return;
        const decoder = new TextDecoder();
        let text = '';
        try {
            for await (const chunk of response.body) {
                text += decoder.decode(chunk, { stream: true });
                let end: number;
                while ((end = text.indexOf('\n\n')) >= 0) {
                    const block = text.slice(0, end);
                    text = text.slice(end + 2);
                    const fields = Object.fromEntries(block.split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]));
                    if (fields.data != null) messages.push({ event: fields.event, data: JSON.parse(fields.data) });
                }
            }
        } catch {
            // Aborted by the test.
        }
    })();
    return { response, messages };
}

describe('GET /system/debug/stream', () => {
    it('needs the access token', async () => {
        await setup();
        expect((await fetch(`${t.url}/system/debug/stream`)).status).toBe(401);
    });

    it('starts, then sends each request and its answer from then on', async () => {
        const jwt = await setup();
        const debug = t.server.model.debug;
        expect(debug.begin({ engine: 'E', model: 'm', url: 'u', headers: {}, body: {} })).toBeNull();
        const stream = await open(jwt);
        expect(stream.response.headers.get('content-type')).toBe('text/event-stream');
        await vi.waitFor(() => expect(stream.messages[0]?.event).toBe('start'));
        const exchange = debug.begin({ engine: 'E', model: 'm', url: 'u', headers: { Authorization: 'Bearer k' }, body: { model: 'm' } })!;
        exchange.answered(200, new Headers());
        exchange.received('data: [DONE]\n\n');
        exchange.end('done');
        await vi.waitFor(() => expect(stream.messages.map((message) => message.event)).toEqual(['start', 'request', 'response']));
        expect(stream.messages[1]!.data).toMatchObject({ engine: 'E', headers: { Authorization: '(hidden)' }, body: { model: 'm' } });
        expect(stream.messages[2]!.data).toMatchObject({ status: 200, raw: 'data: [DONE]\n\n', ended: 'done' });
    });

    it(`allows ${DEBUG_STREAMS} pages at once, and a closed one frees its place`, async () => {
        const jwt = await setup();
        const opened = await Promise.all(Array.from({ length: DEBUG_STREAMS }, () => open(jwt)));
        expect(opened.every((stream) => stream.response.status === 200)).toBe(true);
        const extra = await open(jwt);
        expect(extra.response.status).toBe(429);
        expect(await extra.response.json()).toMatchObject({ key: 'api.debug.busy' });
        streams[0]!.abort();
        await vi.waitFor(() => expect(t.server.model.debug.count).toBe(DEBUG_STREAMS - 1));
    });
});
