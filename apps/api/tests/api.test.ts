import { afterEach, describe, expect, it, vi } from 'vitest';
import ApiClient, { ApiError } from '../index.ts';

const BASE = 'http://localhost/api/v1';

interface Seen {
    url: string;
    method: string;
    headers: Headers;
    body: string | undefined;
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Replaces fetch. Each call is recorded and answered by `reply`. */
function install(reply: (call: Seen) => Response | Promise<Response>): Seen[] {
    const seen: Seen[] = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
            const call: Seen = { url: String(input), method: init.method ?? 'GET', headers: new Headers(init.headers), body: typeof init.body === 'string' ? init.body : undefined };
            seen.push(call);
            return reply(call);
        })
    );
    return seen;
}

const client = () => new ApiClient({ baseUrl: `${BASE}/` });

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('ApiClient', () => {
    it('strips a trailing slash from the base URL', () => {
        expect(client().config.baseUrl).toBe(BASE);
    });

    it('gets the health', async () => {
        const seen = install(() => json({ status: 'ok', version: '1.0.0' }));
        expect(await client().health()).toEqual({ status: 'ok', version: '1.0.0' });
        expect(seen[0]).toMatchObject({ url: `${BASE}/health`, method: 'GET' });
    });

    it('gets the system info', async () => {
        const info = { name: 'jarvis', version: '1.0.0', env: 'test', startedAt: '2026-01-01T00:00:00.000Z', uptimeSeconds: 1 };
        const seen = install(() => json(info));
        expect(await client().system.info()).toEqual(info);
        expect(seen[0]!.url).toBe(`${BASE}/system/info`);
    });

    it('sends a JSON body and a query string', async () => {
        const seen = install(() => json({ success: true }));
        await client().fetch('POST', '/thing', { a: 1 }, { query: { page: 2, q: 'a b' } });
        expect(seen[0]!.url).toBe(`${BASE}/thing?page=2&q=a%20b`);
        expect(seen[0]!.headers.get('content-type')).toBe('application/json');
        expect(seen[0]!.body).toBe('{"a":1}');
    });

    it('throws an ApiError with the server status and key', async () => {
        install(() => json({ statusCode: 404, key: 'api.thing.notFound' }, 404));
        const error = await client()
            .fetch('GET', '/thing')
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ApiError);
        expect(error).toMatchObject({ statusCode: 404, key: 'api.thing.notFound' });
    });

    it('throws a network error when the call never arrives', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed')));
        await expect(client().health()).rejects.toMatchObject({ statusCode: 0, key: 'api.error.network' });
    });
});
