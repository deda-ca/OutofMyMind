import { afterEach, describe, expect, it, vi } from 'vitest';
import ApiClient, { ApiError, Events } from '../index.ts';

const BASE = 'http://localhost/api/v1';
const PROFILE = { _id: 7, firstName: 'Jo', lastName: 'Smith', email: 'jo@test.ca' };

interface Seen {
    url: string;
    method: string;
    headers: Headers;
    body: string | undefined;
    credentials: RequestCredentials | undefined;
}

/** A JWT whose `exp` is `msFromNow` milliseconds from now. The signature is not real; the client only reads `exp`. */
function jwt(msFromNow: number): string {
    const exp = Math.floor((Date.now() + msFromNow) / 1000);
    const payload = btoa(JSON.stringify({ exp })).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    return `e30.${payload}.sig`;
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
            const call: Seen = { url: String(input), method: init.method ?? 'GET', headers: new Headers(init.headers), body: typeof init.body === 'string' ? init.body : undefined, credentials: init.credentials };
            seen.push(call);
            return reply(call);
        })
    );
    return seen;
}

const client = () => new ApiClient({ baseUrl: `${BASE}/` });

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('ApiClient', () => {
    it('strips a trailing slash from the base URL', () => {
        expect(client().config.baseUrl).toBe(BASE);
    });

    it('gets the health without a token', async () => {
        const seen = install(() => json({ status: 'ok', version: '1.0.0' }));
        expect(await client().health()).toEqual({ status: 'ok', version: '1.0.0' });
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ url: `${BASE}/health`, method: 'GET' });
        expect(seen[0]!.headers.has('authorization')).toBe(false);
    });

    it('sends a JSON body and a query string', async () => {
        const seen = install(() => json({ success: true }));
        await client().fetch('POST', '/thing', { a: 1 }, { query: { page: 2, q: 'a b' }, bearerToken: false });
        expect(seen[0]!.url).toBe(`${BASE}/thing?page=2&q=a%20b`);
        expect(seen[0]!.headers.get('content-type')).toBe('application/json');
        expect(seen[0]!.body).toBe('{"a":1}');
        expect(seen[0]!.credentials).toBe('include');
    });

    it('throws an ApiError with the server status and key', async () => {
        install(() => json({ statusCode: 404, key: 'api.thing.notFound' }, 404));
        const error = await client()
            .fetch('GET', '/thing', undefined, { bearerToken: false })
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ApiError);
        expect(error).toMatchObject({ statusCode: 404, key: 'api.thing.notFound' });
    });

    it('throws a network error when the call never arrives', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed')));
        await expect(client().health()).rejects.toMatchObject({ statusCode: 0, key: 'api.error.network' });
    });
});

describe('auth', () => {
    it('signs in, keeps the profile and emits the event', async () => {
        const seen = install(() => json({ success: true, profile: PROFILE }));
        const api = client();
        const listener = vi.fn();
        api.on(Events.authenticated, listener);
        expect(await api.auth.signIn('jo@test.ca', 'secret', true)).toEqual(PROFILE);
        expect(api.userProfile).toEqual(PROFILE);
        expect(listener).toHaveBeenCalledWith(PROFILE);
        expect(JSON.parse(seen[0]!.body!)).toEqual({ email: 'jo@test.ca', password: 'secret', rememberMe: true });
        expect(seen[0]!.headers.has('authorization')).toBe(false);
    });

    it('gets a token on first use and sends it as a bearer', async () => {
        const token = jwt(10 * 60_000);
        const seen = install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: token }) : json({ name: 'jarvis' })));
        await client().system.info();
        expect(seen.map((call) => call.url)).toEqual([`${BASE}/auth/refresh`, `${BASE}/system/info`]);
        expect(seen[0]!.headers.has('authorization')).toBe(false);
        expect(seen[1]!.headers.get('authorization')).toBe(`Bearer ${token}`);
    });

    it('reuses the token, and shares one refresh between calls made together', async () => {
        const seen = install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : json({})));
        const api = client();
        await Promise.all([api.system.info(), api.system.info(), api.system.info()]);
        await api.system.info();
        expect(seen.filter((call) => call.url.endsWith('/auth/refresh'))).toHaveLength(1);
    });

    it('gets a new token a minute before the old one expires', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const seen = install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : json({})));
        const api = client();
        await api.system.info();
        vi.setSystemTime(Date.now() + 8 * 60_000);
        await api.system.info();
        expect(seen.filter((call) => call.url.endsWith('/auth/refresh'))).toHaveLength(1);
        vi.setSystemTime(Date.now() + 90_000);
        await api.system.info();
        expect(seen.filter((call) => call.url.endsWith('/auth/refresh'))).toHaveLength(2);
    });

    it('emits loggedOut when the session is gone', async () => {
        install(() => json({ statusCode: 401, key: 'api.auth.invalidSession' }, 401));
        const api = client();
        const listener = vi.fn();
        api.on(Events.loggedOut, listener);
        await expect(api.system.info()).rejects.toMatchObject({ statusCode: 401 });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(api.userProfile).toBeNull();
    });

    it('gets a new token once when a token is refused, then retries', async () => {
        let infoCalls = 0;
        const seen = install((call) => {
            if (call.url.endsWith('/auth/refresh')) return json({ success: true, jwt: jwt(10 * 60_000) });
            return ++infoCalls === 1 ? json({ statusCode: 401, key: 'api.auth.invalidToken' }, 401) : json({ name: 'jarvis' });
        });
        expect(await client().system.info()).toEqual({ name: 'jarvis' });
        expect(seen.filter((call) => call.url.endsWith('/auth/refresh'))).toHaveLength(2);
    });

    it('signs out: clears the profile and emits loggedOut, even if the call fails', async () => {
        install(() => json({ statusCode: 500, key: 'api.error.unknown' }, 500));
        const api = client();
        api.userProfile = PROFILE;
        const listener = vi.fn();
        api.on(Events.loggedOut, listener);
        await expect(api.auth.signOut()).rejects.toBeInstanceOf(ApiError);
        expect(api.userProfile).toBeNull();
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('changes the password with the token', async () => {
        const seen = install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : json({ success: true })));
        await client().auth.changePassword({ currentPassword: 'a', newPassword: 'b' });
        expect(seen[1]).toMatchObject({ url: `${BASE}/auth/password`, method: 'PUT' });
        expect(JSON.parse(seen[1]!.body!)).toEqual({ currentPassword: 'a', newPassword: 'b' });
    });
});
