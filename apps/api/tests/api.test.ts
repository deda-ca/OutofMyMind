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
            const call: Seen = {
                url: String(input),
                method: init.method ?? 'GET',
                headers: new Headers(init.headers),
                body: typeof init.body === 'string' ? init.body : undefined,
                credentials: init.credentials
            };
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
        expect(client().options.baseUrl).toBe(BASE);
    });

    it('gets the health without a token', async () => {
        const seen = install(() => json({ status: 'ok', version: '1.0.0' }));
        expect(await client().health()).toEqual({ status: 'ok', version: '1.0.0' });
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ url: `${BASE}/health`, method: 'GET' });
        expect(seen[0]!.headers.has('authorization')).toBe(false);
    });

    it('sends the token with the health check when signed in, so the server tells the versions', async () => {
        const token = jwt(10 * 60_000);
        const seen = install((call) =>
            call.url.endsWith('/auth/sign-in')
                ? json({ success: true, profile: PROFILE })
                : call.url.endsWith('/auth/refresh')
                  ? json({ success: true, jwt: token })
                  : json({ status: 'ok', startedAt: 'x' })
        );
        const api = client();
        await api.auth.signIn('jo@test.ca', 'secret');
        expect(await api.health()).toEqual({ status: 'ok', startedAt: 'x' });
        expect(seen.at(-1)!.headers.get('authorization')).toBe(`Bearer ${token}`);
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

describe('log', () => {
    /** Answers the token refresh, and every other call with `reply`. */
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    /** A Server-Sent Events body, sent in two chunks that split an event, to check the reader joins them. */
    function events(text: string, status = 200): Response {
        const bytes = new TextEncoder().encode(text);
        const half = Math.floor(bytes.length / 2);
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(bytes.slice(0, half));
                controller.enqueue(bytes.slice(half));
                controller.close();
            }
        });
        return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
    }

    it('lists the latest records, and the page before them with only the set values', async () => {
        const view = { enabled: true, level: 'debug', records: [], more: false };
        const seen = withToken(() => json(view));
        const api = client();
        expect(await api.log.list()).toEqual(view);
        await api.log.list({ before: '2026-01-01T00:00:00.000Z', skip: 2 });
        expect(seen.map((call) => call.url)).toEqual([`${BASE}/auth/refresh`, `${BASE}/system/log`, `${BASE}/system/log?before=2026-01-01T00%3A00%3A00.000Z&skip=2`]);
        expect(seen[1]!.headers.get('authorization')).toMatch(/^Bearer /);
    });

    it('streams: sends the levels and where to resume, and reads start and records (skipping comments)', async () => {
        const start = { startedAt: '2026-01-01T00:00:00.000Z', level: 'debug', enabled: true, more: false };
        const record = { time: '2026-01-01T00:00:01.000Z', level: 'info', module: 'Auth', msg: 'hi', fields: {}, live: false };
        const live = { ...record, level: 'trace', live: true };
        const seen = withToken(() =>
            events(`event: start\ndata: ${JSON.stringify(start)}\n\n: keepalive\n\nid: 7\nevent: record\ndata: ${JSON.stringify(record)}\n\nevent: record\ndata: ${JSON.stringify(live)}\n\n`)
        );
        const handlers = { start: vi.fn(), record: vi.fn() };
        await client().log.stream({ levels: { Auth: 'trace', '*': 'info' }, after: 3, since: start.startedAt }, handlers, new AbortController().signal);
        expect(seen[1]!.url).toBe(`${BASE}/system/log/stream?levels=Auth%3Atrace%2C*%3Ainfo&after=3&since=2026-01-01T00%3A00%3A00.000Z`);
        expect(seen[1]!.headers.get('accept')).toBe('text/event-stream');
        expect(handlers.start).toHaveBeenCalledWith(start);
        expect(handlers.record.mock.calls).toEqual([
            [record, 7],
            [live, null]
        ]);
    });

    it('reads the screen’s event stream: ready, notifications and schedule changes', async () => {
        const notification = { _id: 4, status: 'waiting', ring: true };
        const seen = withToken(() => events(`event: ready\ndata: {}\n\nevent: notification\ndata: ${JSON.stringify({ notification })}\n\nevent: schedule\ndata: {}\n\nevent: todo\ndata: {}\n\n`));
        const handlers = { ready: vi.fn(), notification: vi.fn(), schedule: vi.fn(), todo: vi.fn() };
        await client().system.events(handlers, new AbortController().signal);
        expect(seen[1]!.url).toBe(`${BASE}/system/event`);
        expect(handlers.ready).toHaveBeenCalledOnce();
        expect(handlers.notification).toHaveBeenCalledWith(notification);
        expect(handlers.schedule).toHaveBeenCalledOnce();
        expect(handlers.todo).toHaveBeenCalledOnce();
    });

    it('streams what the models are sent and answer (System → Debug)', async () => {
        const request = { id: 1, at: '2026-12-02T10:00:00.000Z', engine: 'Llama', model: 'qwen', method: 'POST', url: 'u', headers: {}, body: { model: 'qwen' } };
        const response = { id: 1, at: '2026-12-02T10:00:01.000Z', status: 200, headers: {}, raw: 'data: [DONE]', truncated: false, firstByteMs: 5, durationMs: 9, ended: 'done', error: null };
        const seen = withToken(() => events(`event: start\ndata: {}\n\n: keepalive\n\nevent: request\ndata: ${JSON.stringify(request)}\n\nevent: response\ndata: ${JSON.stringify(response)}\n\n`));
        const handlers = { start: vi.fn(), request: vi.fn(), response: vi.fn() };
        await client().debug.stream(handlers, new AbortController().signal);
        expect(seen[1]!.url).toBe(`${BASE}/system/debug/stream`);
        expect(seen[1]!.headers.get('accept')).toBe('text/event-stream');
        expect(handlers.start).toHaveBeenCalledOnce();
        expect(handlers.request).toHaveBeenCalledWith(request);
        expect(handlers.response).toHaveBeenCalledWith(response);
    });

    it('throws the server error when the stream is refused', async () => {
        withToken(() => json({ statusCode: 429, key: 'api.log.streamBusy' }, 429));
        await expect(client().log.stream({ levels: { '*': 'info' } }, { start: vi.fn(), record: vi.fn() }, new AbortController().signal)).rejects.toMatchObject({
            statusCode: 429,
            key: 'api.log.streamBusy'
        });
    });

    it('gets a new token once when the stream refuses the token', async () => {
        let streamCalls = 0;
        const seen = withToken(() => (++streamCalls === 1 ? json({ statusCode: 401, key: 'api.auth.invalidToken' }, 401) : events('')));
        await client().log.stream({ levels: { '*': 'info' } }, { start: vi.fn(), record: vi.fn() }, new AbortController().signal);
        expect(seen.filter((call) => call.url.endsWith('/auth/refresh'))).toHaveLength(2);
        expect(streamCalls).toBe(2);
    });

    it('returns quietly when aborted', async () => {
        const abort = new AbortController();
        withToken(() => {
            abort.abort();
            throw new DOMException('aborted', 'AbortError');
        });
        await expect(client().log.stream({ levels: { '*': 'info' } }, { start: vi.fn(), record: vi.fn() }, abort.signal)).resolves.toBeUndefined();
    });
});

describe('maintenance', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('reads the page and backs up now', async () => {
        const run = { archive: 'data-2026-11-30-031500.zip', deleted: [], bytes: 10, durationMs: 4 };
        const seen = withToken((call) => json(call.method === 'POST' ? run : { backup: {} }));
        const api = client();
        expect(await api.maintenance.get()).toEqual({ backup: {} });
        expect(await api.maintenance.backup()).toEqual(run);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/system/maintenance`, undefined],
            ['POST', `${BASE}/system/maintenance/backup`, undefined]
        ]);
    });

    it('restarts the server', async () => {
        const started = { mode: 'relaunch', runner: null, startedAt: '2026-11-30T12:00:00.000Z' };
        const seen = withToken(() => json(started));
        expect(await client().maintenance.restart()).toEqual(started);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([['POST', `${BASE}/system/maintenance/restart`, undefined]]);
    });

    it('reads the memory', async () => {
        const memory = { machine: { totalBytes: 10 }, history: [] };
        const seen = withToken(() => json(memory));
        expect(await client().maintenance.memory()).toEqual(memory);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([['GET', `${BASE}/system/maintenance/memory`, undefined]]);
    });

    it('throws a backup already running as its key', async () => {
        withToken(() => json({ statusCode: 409, key: 'api.backup.running' }, 409));
        await expect(client().maintenance.backup()).rejects.toMatchObject({ statusCode: 409, key: 'api.backup.running' });
    });
});

describe('todo: stages, the Now board and dragging (docs/todos.md)', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('reaches each route', async () => {
        const seen = withToken(() => json({ success: true }));
        const api = client();
        await api.todo.board();
        await api.todo.stages();
        await api.todo.setStages({ stages: [{ id: 'doing', name: 'Doing' }, { name: 'Review' }], confirm: true });
        await api.todo.moveStage(5, { stage: 'next', index: 0 });
        await api.todo.move(5, { listId: 2, headingId: null, index: 1 });
        await api.todo.moveList(2, 0);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/assistant/todo/now`, undefined],
            ['GET', `${BASE}/assistant/todo/stages`, undefined],
            ['PUT', `${BASE}/assistant/todo/stages`, JSON.stringify({ stages: [{ id: 'doing', name: 'Doing' }, { name: 'Review' }], confirm: true })],
            ['POST', `${BASE}/assistant/todo/item/5/stage`, JSON.stringify({ stage: 'next', index: 0 })],
            ['POST', `${BASE}/assistant/todo/item/5/move`, JSON.stringify({ listId: 2, headingId: null, index: 1 })],
            ['POST', `${BASE}/assistant/todo/list/2/move`, JSON.stringify({ index: 0 })]
        ]);
    });
});

describe('change (System → History, docs/undo.md)', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('reaches each route, with who as one comma list', async () => {
        const seen = withToken(() => json({ changes: [], next: null }));
        const api = client();
        await api.change.list({ by: ['owner', 'jarvis'], app: 'todo', before: 40, limit: 20 });
        await api.change.list();
        await api.change.get(12);
        await api.change.undo(12);
        await api.change.revert('assistant.todo', 3, 1);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/system/change?app=todo&before=40&limit=20&by=owner%2Cjarvis`, undefined],
            ['GET', `${BASE}/system/change`, undefined],
            ['GET', `${BASE}/system/change/12`, undefined],
            ['POST', `${BASE}/system/change/12/undo`, undefined],
            ['POST', `${BASE}/system/change/revert`, JSON.stringify({ collection: 'assistant.todo', id: 3, version: 1 })]
        ]);
    });

    it('tells the change listeners of a call’s Jarvis-Change header, and stops when told', async () => {
        withToken((call) =>
            call.method === 'GET' ? json({ todos: [] }) : new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json', 'Jarvis-Change': '41,42' } })
        );
        const api = client();
        const listener = vi.fn();
        api.on('change', listener);
        await api.todo.lists();
        expect(listener).not.toHaveBeenCalled();
        await api.todo.deleteList(3);
        expect(listener).toHaveBeenCalledWith([41, 42]);
        api.off('change', listener);
        await api.todo.deleteList(3);
        expect(listener).toHaveBeenCalledOnce();
    });

    it('reads a change event from the screen’s stream', async () => {
        const body = `event: change\ndata: ${JSON.stringify({ change: 9, collections: ['assistant.todo'] })}\n\n`;
        withToken((call) => (call.url.endsWith('/system/event') ? new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }) : json({})));
        const handlers = { change: vi.fn() };
        await client().system.events(handlers, new AbortController().signal);
        expect(handlers.change).toHaveBeenCalledWith(9, ['assistant.todo']);
    });
});

describe('vault', () => {
    it('reaches each of the Vault’s routes', async () => {
        const seen = install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : json({ success: true })));
        const api = client();
        const account = { name: 'Gmail', email: 'ada@gmail.com', servers: { imap: null, smtp: null, caldav: 'https://example.com/dav/', carddav: null }, uses: ['calendar' as const], password: 'pw' };
        await api.vault.get();
        await api.vault.unlock('a passphrase');
        await api.vault.lock();
        await api.vault.setPassphrase('new passphrase', 'old passphrase');
        await api.vault.removePassphrase('new passphrase');
        await api.vault.reset();
        await api.vault.discover('ada@gmail.com');
        await api.vault.try(account);
        await api.vault.add(account);
        await api.vault.change('gmail', account);
        await api.vault.account('gmail');
        await api.vault.choose('gmail', 'mail', { watch: false });
        await api.vault.delete('gmail');
        await api.vault.restore('gmail', 0);
        await api.vault.startGoogle({ uses: ['mail'] });
        await api.vault.finishGoogle('abcdefgh12', 'http://127.0.0.1:5555/?state=s&code=c');
        await api.vault.cancelGoogle('abcdefgh12');
        expect(seen.slice(1).map((call) => [call.method, call.url.slice(BASE.length), call.body])).toEqual([
            ['GET', '/system/vault', undefined],
            ['POST', '/system/vault/unlock', JSON.stringify({ passphrase: 'a passphrase' })],
            ['POST', '/system/vault/lock', undefined],
            ['PUT', '/system/vault/passphrase', JSON.stringify({ current: 'old passphrase', passphrase: 'new passphrase' })],
            ['DELETE', '/system/vault/passphrase', JSON.stringify({ current: 'new passphrase' })],
            ['POST', '/system/vault/reset', JSON.stringify({ confirm: 'reset' })],
            ['POST', '/system/vault/discover', JSON.stringify({ email: 'ada@gmail.com', ispdb: false })],
            ['POST', '/system/vault/account/try', JSON.stringify(account)],
            ['POST', '/system/vault/account', JSON.stringify(account)],
            ['PUT', '/system/vault/account/gmail', JSON.stringify(account)],
            ['GET', '/system/vault/gmail', undefined],
            ['PUT', '/system/vault/account/gmail/choices', JSON.stringify({ plugin: 'mail', values: { watch: false } })],
            ['DELETE', '/system/vault/gmail', undefined],
            ['POST', '/system/vault/gmail/restore', JSON.stringify({ version: 0 })],
            ['POST', '/system/vault/account/google', JSON.stringify({ uses: ['mail'] })],
            ['POST', '/system/vault/account/google/abcdefgh12', JSON.stringify({ address: 'http://127.0.0.1:5555/?state=s&code=c' })],
            ['DELETE', '/system/vault/account/google/abcdefgh12', undefined]
        ]);
    });
});

describe('monitor', () => {
    it('reads the machine', async () => {
        const view = { system: {}, gpus: [] };
        const seen = install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : json(view)));
        expect(await client().monitor.get()).toEqual(view);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([['GET', `${BASE}/system/monitor`, undefined]]);
    });
});

describe('config', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('reads, checks and saves the config file', async () => {
        const seen = withToken((call) =>
            json(call.method === 'GET' ? { text: '{}' } : call.method === 'POST' ? { issues: [] } : { version: 'v2', backup: 'config-20261130-120000.jsonc', issues: [] })
        );
        const api = client();
        expect(await api.config.get()).toEqual({ text: '{}' });
        expect(await api.config.validate('{ "port": 1 }')).toEqual({ issues: [] });
        expect(await api.config.save('{ "port": 1 }', 'v1')).toEqual({ version: 'v2', backup: 'config-20261130-120000.jsonc', issues: [] });
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/system/config`, undefined],
            ['POST', `${BASE}/system/config/validate`, JSON.stringify({ text: '{ "port": 1 }' })],
            ['PUT', `${BASE}/system/config`, JSON.stringify({ text: '{ "port": 1 }', version: 'v1' })]
        ]);
    });

    it('throws a file changed since it was read as its key', async () => {
        withToken(() => json({ statusCode: 409, key: 'api.config.changed' }, 409));
        await expect(client().config.save('{}', 'old')).rejects.toMatchObject({ statusCode: 409, key: 'api.config.changed' });
    });
});

describe('conversation', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    /** A reply stream, in two chunks that split an event. */
    function stream(text: string): Response {
        const bytes = new TextEncoder().encode(text);
        const half = Math.floor(bytes.length / 2);
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(bytes.slice(0, half));
                controller.enqueue(bytes.slice(half));
                controller.close();
            }
        });
        return new Response(body, { status: 201, headers: { 'content-type': 'text/event-stream' } });
    }
    const user = { _id: 2, role: 'user', text: 'Hi', createdAt: '2026-11-30T12:00:00.000Z' };
    const reply = { _id: 3, role: 'assistant', text: 'Hello there', createdAt: '2026-11-30T12:00:01.000Z', model: 'llama/q', stats: { durationMs: 900, outputTokens: 2 } };
    const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

    it('calls each route with its method and body', async () => {
        const seen = withToken((call) =>
            call.method === 'GET' ? json([]) : call.url.match(/\/(message|reply)$|conversation$/) && call.method === 'POST' ? stream(event('done', { message: null })) : json({ success: true })
        );
        const api = client();
        await api.conversation.list();
        await api.conversation.get(5);
        await api.conversation.create({ text: 'Hi', model: 'llama/q' });
        await api.conversation.update(5, { title: 'Named', pinned: true, model: 'llama/q' });
        await api.conversation.delete(5);
        await api.conversation.send(5, { text: 'More' });
        await api.conversation.retry(5);
        await api.conversation.retry(5, {}, { goOn: true });
        await api.conversation.stop(5);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/assistant/conversation`, undefined],
            ['GET', `${BASE}/assistant/conversation/5`, undefined],
            ['POST', `${BASE}/assistant/conversation`, JSON.stringify({ text: 'Hi', model: 'llama/q' })],
            ['PUT', `${BASE}/assistant/conversation/5`, JSON.stringify({ title: 'Named', pinned: true, model: 'llama/q' })],
            ['DELETE', `${BASE}/assistant/conversation/5`, undefined],
            ['POST', `${BASE}/assistant/conversation/5/message`, JSON.stringify({ text: 'More' })],
            ['POST', `${BASE}/assistant/conversation/5/reply`, undefined],
            ['POST', `${BASE}/assistant/conversation/5/reply`, JSON.stringify({ goOn: true })],
            ['POST', `${BASE}/assistant/conversation/5/stop`, undefined]
        ]);
    });

    it('reads a streamed reply: the saved message, each piece, then the reply', async () => {
        const seen = withToken(() =>
            stream(
                ':keepalive\n\n' + event('message', { conversationId: 9, message: user }) + event('delta', { text: 'Hello' }) + event('delta', { text: ' there' }) + event('done', { message: reply })
            )
        );
        const saved = vi.fn();
        const pieces: string[] = [];
        const end = await client().conversation.create({ text: 'Hi' }, { saved, delta: (text) => pieces.push(text) });
        expect(seen[1]!.headers.get('accept')).toBe('text/event-stream');
        expect(saved).toHaveBeenCalledWith(user, 9);
        expect(pieces).toEqual(['Hello', ' there']);
        expect(end).toEqual({ message: reply, error: null });
    });

    it('reads the tool calls of a reply as they start and end', async () => {
        const running = {
            id: 'c1',
            round: 1,
            at: 0,
            provider: 'workspace',
            tool: 'list',
            args: '{}',
            result: '',
            isError: false,
            durationMs: 0,
            status: 'running',
            providerName: 'Files',
            providerIcon: '📁'
        };
        const done = { ...running, status: 'done', result: 'There are no notes yet.', durationMs: 2 };
        withToken(() => stream(event('tool', { call: running }) + event('tool', { call: done }) + event('delta', { text: 'None.' }) + event('done', { message: reply })));
        const calls: unknown[] = [];
        const end = await client().conversation.send(9, { text: 'Notes?' }, { tool: (call) => calls.push(call) });
        expect(calls).toEqual([running, done]);
        expect(end.message).toEqual(reply);
    });

    it('reads the audio of a spoken reply, and a speech failure', async () => {
        const audio = { seq: 0, rate: 24000, channels: 1, pcm: 'AAA=', text: 'Hello there.' };
        const seen = withToken(() =>
            stream(event('delta', { text: 'Hello there.' }) + event('audio', audio) + event('audio-error', { statusCode: 502, key: 'api.engine.speechFailed' }) + event('done', { message: reply }))
        );
        const chunks: unknown[] = [];
        const failures: unknown[] = [];
        const end = await client().conversation.retry(9, { audio: (chunk) => chunks.push(chunk), audioError: (error) => failures.push(error) }, { speak: true });
        expect(seen[1]!.body).toBe(JSON.stringify({ speak: true }));
        expect(chunks).toEqual([audio]);
        expect(failures).toEqual([expect.objectContaining({ statusCode: 502, key: 'api.engine.speechFailed' })]);
        expect(failures[0]).toBeInstanceOf(ApiError);
        expect(end.message).toEqual(reply);
    });

    it('says a reply again: its audio, then the end; aborting ends it quietly', async () => {
        const audio = { seq: 0, rate: 24000, channels: 1, pcm: 'AAA=', text: 'Hello there.' };
        const seen = withToken(() => stream(event('audio', audio) + event('done', { message: null })));
        const chunks: unknown[] = [];
        const end = await client().conversation.speak(9, 3, { audio: (chunk) => chunks.push(chunk) });
        expect(seen[1]).toMatchObject({ method: 'POST', url: `${BASE}/assistant/conversation/9/message/3/speak`, body: undefined });
        expect(chunks).toEqual([audio]);
        expect(end).toEqual({ message: null, error: null });

        // Aborted while it plays: the fetch fails, and that is no error.
        withToken(() => {
            throw new DOMException('aborted', 'AbortError');
        });
        const controller = new AbortController();
        controller.abort();
        expect(await client().conversation.speak(9, 3, {}, controller.signal)).toEqual({ message: null, error: null });
    });

    it('ends with the error when the reply failed, with what was written when there was any', async () => {
        withToken(() => stream(event('message', { conversationId: 9, message: user }) + event('error', { statusCode: 409, key: 'api.engine.notRunning', params: { name: 'llama.cpp' } })));
        const failed = await client().conversation.send(9, { text: 'Hi' });
        expect(failed.message).toBeNull();
        expect(failed.error).toBeInstanceOf(ApiError);
        expect(failed.error).toMatchObject({ statusCode: 409, key: 'api.engine.notRunning', params: { name: 'llama.cpp' } });

        withToken(() => stream(event('error', { statusCode: 502, key: 'api.engine.replyFailed', message: { ...reply, stopped: true } })));
        const partial = await client().conversation.retry(9);
        expect(partial.message).toMatchObject({ text: 'Hello there', stopped: true });
        expect(partial.error?.key).toBe('api.engine.replyFailed');
    });

    it('says the connection broke when the stream ends early, and throws when the message was not saved', async () => {
        withToken(() => stream(event('message', { conversationId: 9, message: user }) + event('delta', { text: 'Hel' })));
        expect((await client().conversation.send(9, { text: 'Hi' })).error).toMatchObject({ statusCode: 0, key: 'api.error.network' });

        withToken(() => json({ statusCode: 404, key: 'api.conversation.notFound' }, 404));
        await expect(client().conversation.send(9, { text: 'Hi' })).rejects.toMatchObject({ statusCode: 404, key: 'api.conversation.notFound' });
        await expect(client().conversation.get(9)).rejects.toMatchObject({ statusCode: 404, key: 'api.conversation.notFound' });
    });
});

describe('tool', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body', async () => {
        const seen = withToken(() => json({ success: true }));
        const api = client();
        await api.tool.list();
        await api.tool.update('weather__forecast', { enabled: true, effect: null });
        await api.tool.setEffects({ external: false });
        await api.tool.setProvider('workspace', false);
        await api.tool.reload();
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/assistant/tool`, undefined],
            ['PUT', `${BASE}/assistant/tool/weather__forecast`, JSON.stringify({ enabled: true, effect: null })],
            ['PUT', `${BASE}/assistant/tool/effects`, JSON.stringify({ external: false })],
            ['PUT', `${BASE}/assistant/tool/provider/workspace`, JSON.stringify({ enabled: false })],
            ['POST', `${BASE}/assistant/tool/reload`, undefined]
        ]);
    });
});

describe('skill', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body', async () => {
        const seen = withToken(() => json({ success: true, _id: 7 }));
        const api = client();
        await api.skill.list();
        await api.skill.create({ name: 'Shopping list', tools: ['workspace__read'] });
        await api.skill.update(7, { alwaysLoad: true });
        await api.skill.delete(7);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/assistant/skill`, undefined],
            ['POST', `${BASE}/assistant/skill`, JSON.stringify({ name: 'Shopping list', tools: ['workspace__read'] })],
            ['PUT', `${BASE}/assistant/skill/7`, JSON.stringify({ alwaysLoad: true })],
            ['DELETE', `${BASE}/assistant/skill/7`, undefined]
        ]);
    });
});

describe('memory', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body', async () => {
        const seen = withToken(() => json({ success: true, _id: 7 }));
        const api = client();
        await api.memory.list();
        await api.memory.create({ text: 'My wife is Lisa.', kind: 'fact', topic: 'family' });
        await api.memory.update(7, { enabled: false });
        await api.memory.delete(7);
        await api.memory.restore(7);
        await api.memory.restore(7, 2);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/assistant/memory`, undefined],
            ['POST', `${BASE}/assistant/memory`, JSON.stringify({ text: 'My wife is Lisa.', kind: 'fact', topic: 'family' })],
            ['PUT', `${BASE}/assistant/memory/7`, JSON.stringify({ enabled: false })],
            ['DELETE', `${BASE}/assistant/memory/7`, undefined],
            ['POST', `${BASE}/assistant/memory/7/restore`, JSON.stringify({})],
            ['POST', `${BASE}/assistant/memory/7/restore`, JSON.stringify({ version: 2 })]
        ]);
    });
});

describe('notification', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body', async () => {
        const seen = withToken(() => json({ success: true, _id: 7 }));
        const api = client();
        await api.notification.list();
        await api.notification.send({ text: 'Hello', every: '2min', times: 5 });
        await api.notification.test();
        await api.notification.acknowledge(7);
        await api.notification.cancel(7);
        await api.notification.snooze(7, 10);
        await api.notification.clearAway();
        await api.schedule.list();
        await api.schedule.update(7, { pause: true });
        await api.schedule.run(7);
        await api.schedule.delete(7);
        await api.todo.lists();
        await api.todo.list(7);
        await api.todo.createList({ name: 'Home' });
        await api.todo.updateList(7, { sort: 'priority' });
        await api.todo.deleteList(7);
        await api.todo.clearDone(7);
        await api.todo.importList({ markdown: '# To-do' });
        await api.todo.master();
        await api.todo.create({ listId: 7, title: 'Tap' });
        await api.todo.update(8, { done: true });
        await api.todo.delete(8);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/assistant/notification`, undefined],
            ['POST', `${BASE}/assistant/notification`, JSON.stringify({ text: 'Hello', every: '2min', times: 5 })],
            ['POST', `${BASE}/assistant/notification/test`, undefined],
            ['POST', `${BASE}/assistant/notification/7/acknowledge`, undefined],
            ['POST', `${BASE}/assistant/notification/7/cancel`, undefined],
            ['POST', `${BASE}/assistant/notification/7/snooze`, JSON.stringify({ minutes: 10 })],
            ['POST', `${BASE}/assistant/notification/away/clear`, undefined],
            ['GET', `${BASE}/assistant/schedule`, undefined],
            ['PUT', `${BASE}/assistant/schedule/7`, JSON.stringify({ pause: true })],
            ['POST', `${BASE}/assistant/schedule/7/run`, undefined],
            ['DELETE', `${BASE}/assistant/schedule/7`, undefined],
            ['GET', `${BASE}/assistant/todo/list`, undefined],
            ['GET', `${BASE}/assistant/todo/list/7`, undefined],
            ['POST', `${BASE}/assistant/todo/list`, JSON.stringify({ name: 'Home' })],
            ['PUT', `${BASE}/assistant/todo/list/7`, JSON.stringify({ sort: 'priority' })],
            ['DELETE', `${BASE}/assistant/todo/list/7`, undefined],
            ['DELETE', `${BASE}/assistant/todo/list/7/done`, undefined],
            ['POST', `${BASE}/assistant/todo/list/import`, JSON.stringify({ markdown: '# To-do' })],
            ['GET', `${BASE}/assistant/todo/master`, undefined],
            ['POST', `${BASE}/assistant/todo/item`, JSON.stringify({ listId: 7, title: 'Tap' })],
            ['PUT', `${BASE}/assistant/todo/item/8`, JSON.stringify({ done: true })],
            ['DELETE', `${BASE}/assistant/todo/item/8`, undefined]
        ]);
    });
});

describe('agent', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body', async () => {
        const seen = withToken(() => json({ success: true }));
        const api = client();
        await api.agent.list();
        await api.agent.create({ name: 'Chef', icon: '👨‍🍳' });
        await api.agent.update(5, { prompt: 'Cook.', model: null });
        await api.agent.delete(5);
        await api.agent.setDefault(5);
        await api.agent.setSharedPrompt('Be brief.');
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/assistant/agent`, undefined],
            ['POST', `${BASE}/assistant/agent`, JSON.stringify({ name: 'Chef', icon: '👨‍🍳' })],
            ['PUT', `${BASE}/assistant/agent/5`, JSON.stringify({ prompt: 'Cook.', model: null })],
            ['DELETE', `${BASE}/assistant/agent/5`, undefined],
            ['POST', `${BASE}/assistant/agent/5/default`, undefined],
            ['PUT', `${BASE}/assistant/agent/shared-prompt`, JSON.stringify({ text: 'Be brief.' })]
        ]);
    });

    it('throws a refused delete as its key', async () => {
        withToken(() => json({ statusCode: 409, key: 'api.agent.builtIn', params: { name: 'Jarvis' } }, 409));
        await expect(client().agent.delete(1)).rejects.toMatchObject({ statusCode: 409, key: 'api.agent.builtIn', params: { name: 'Jarvis' } });
    });
});

describe('engine', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and query', async () => {
        const seen = withToken(() => json({ success: true }));
        const api = client();
        await api.engine.list();
        await api.engine.reload();
        await api.engine.start('basalt');
        await api.engine.stop('basalt');
        await api.engine.log('basalt');
        await api.engine.log('basalt', 120);
        await api.engine.preset('llama');
        await api.engine.savePreset('llama', { global: [], models: [] });
        await api.engine.setModelEnabled('llama', 'Qwen/3.6', false);
        await api.engine.setModelStartup('llama', 'Qwen/3.6', true);
        await api.engine.kinds();
        await api.engine.importPreset('basalt', '~/basalt/basalt_config.json');
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/ai/engine`, undefined],
            ['POST', `${BASE}/ai/engine/reload`, undefined],
            ['POST', `${BASE}/ai/engine/basalt/start`, undefined],
            ['POST', `${BASE}/ai/engine/basalt/stop`, undefined],
            ['GET', `${BASE}/ai/engine/basalt/log`, undefined],
            ['GET', `${BASE}/ai/engine/basalt/log?after=120`, undefined],
            ['GET', `${BASE}/ai/engine/llama/preset`, undefined],
            ['PUT', `${BASE}/ai/engine/llama/preset`, JSON.stringify({ global: [], models: [] })],
            ['POST', `${BASE}/ai/engine/llama/preset/enabled`, JSON.stringify({ name: 'Qwen/3.6', enabled: false })],
            ['POST', `${BASE}/ai/engine/llama/preset/startup`, JSON.stringify({ name: 'Qwen/3.6', loadOnStartup: true })],
            ['GET', `${BASE}/ai/engine/kinds`, undefined],
            ['POST', `${BASE}/ai/engine/basalt/preset/import`, JSON.stringify({ file: '~/basalt/basalt_config.json' })]
        ]);
    });

    it('adds, reads, changes, tests and removes an engine’s settings', async () => {
        const seen = withToken(() => json({ success: true, issues: [] }));
        const api = client();
        const settings = { id: 'claude', name: 'Claude', kind: 'anthropic' as const, url: 'https://api.anthropic.com' };
        await api.engine.add(settings, 'sk-1');
        await api.engine.settings('claude');
        await api.engine.change('claude', settings, { removeKey: true });
        await api.engine.test({ kind: 'anthropic', url: 'https://api.anthropic.com' });
        await api.engine.remove('claude');
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['POST', `${BASE}/ai/engine`, JSON.stringify({ settings, key: 'sk-1' })],
            ['GET', `${BASE}/ai/engine/claude/settings`, undefined],
            ['PUT', `${BASE}/ai/engine/claude`, JSON.stringify({ settings, removeKey: true })],
            ['POST', `${BASE}/ai/engine/test`, JSON.stringify({ settings: { kind: 'anthropic', url: 'https://api.anthropic.com' } })],
            ['DELETE', `${BASE}/ai/engine/claude`, undefined]
        ]);
    });

    it('throws a taken port as its key', async () => {
        withToken(() => json({ statusCode: 409, key: 'api.engine.portInUse', params: { name: 'Basalt', url: 'http://127.0.0.1:5554' } }, 409));
        await expect(client().engine.start('basalt')).rejects.toMatchObject({ statusCode: 409, key: 'api.engine.portInUse' });
    });
});

describe('dictation', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('opens the socket with the token in the protocol list, and gets a recording', async () => {
        const opened: { url: string; protocols: string[] }[] = [];
        vi.stubGlobal(
            'WebSocket',
            class {
                binaryType = 'blob';
                constructor(url: URL, protocols: string[]) {
                    opened.push({ url: String(url), protocols });
                }
            }
        );
        const seen = withToken(() => new Response(new Uint8Array([82, 73, 70, 70])));
        const api = client();
        const socket = await api.dictation.open();
        expect(socket.binaryType).toBe('arraybuffer');
        expect(opened).toHaveLength(1);
        expect(opened[0]!.url).toBe('ws://localhost/api/v1/assistant/dictation');
        expect(opened[0]!.protocols[0]).toBe('jarvis');
        expect(opened[0]!.protocols[1]).toMatch(/^bearer\.[\w-]+\.[\w-]+\.[\w-]*$/);
        expect(new Uint8Array(await api.dictation.audio(42))).toEqual(new Uint8Array([82, 73, 70, 70]));
        expect(seen.at(-1)).toMatchObject({ method: 'GET', url: `${BASE}/assistant/dictation/42/audio` });
    });
});

describe('voice', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body', async () => {
        const seen = withToken((call) => (call.url.endsWith('/audio') ? new Response(new Uint8Array([82, 73, 70, 70])) : json({ success: true })));
        const api = client();
        await api.voice.list();
        await api.voice.add({ name: 'Zoe Bright', transcript: 'Hi.', audio: 'UklGRg==' });
        await api.voice.choose({ model: 'llama/Qwen3-TTS', voice: null });
        await api.voice.speak('Testing.');
        await api.voice.speak('Testing.', null);
        const wav = await api.voice.audio('Zoe Bright');
        await api.voice.delete('Zoe Bright');
        expect(new Uint8Array(wav)).toEqual(new Uint8Array([82, 73, 70, 70]));
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/ai/voice`, undefined],
            ['POST', `${BASE}/ai/voice`, JSON.stringify({ name: 'Zoe Bright', transcript: 'Hi.', audio: 'UklGRg==' })],
            ['PUT', `${BASE}/ai/voice/choice`, JSON.stringify({ model: 'llama/Qwen3-TTS', voice: null })],
            ['POST', `${BASE}/ai/voice/speak`, JSON.stringify({ text: 'Testing.' })],
            ['POST', `${BASE}/ai/voice/speak`, JSON.stringify({ text: 'Testing.', voice: null })],
            ['GET', `${BASE}/ai/voice/Zoe%20Bright/audio`, undefined],
            ['DELETE', `${BASE}/ai/voice/Zoe%20Bright`, undefined]
        ]);
    });

    it('cancels saying words when its signal aborts, with the abort itself, not a network error', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
                if (String(input).endsWith('/auth/refresh')) return json({ success: true, jwt: jwt(10 * 60_000) });
                return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
            })
        );
        const controller = new AbortController();
        const said = client().voice.speak('Read this.', undefined, controller.signal);
        await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(2));
        controller.abort();
        await expect(said).rejects.toMatchObject({ name: 'AbortError' });
    });
});

describe('reading', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body', async () => {
        const seen = withToken(() => json({ success: true, _id: 7 }));
        const api = client();
        await api.reading.list();
        await api.reading.create();
        await api.reading.create({ text: 'Hello.' });
        await api.reading.get(7);
        await api.reading.update(7, { text: 'Hi.', sentence: 0 });
        await api.reading.delete(7);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/app/reading`, undefined],
            ['POST', `${BASE}/app/reading`, JSON.stringify({})],
            ['POST', `${BASE}/app/reading`, JSON.stringify({ text: 'Hello.' })],
            ['GET', `${BASE}/app/reading/7`, undefined],
            ['PUT', `${BASE}/app/reading/7`, JSON.stringify({ text: 'Hi.', sentence: 0 })],
            ['DELETE', `${BASE}/app/reading/7`, undefined]
        ]);
    });
});

describe('file', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body, the path in the query', async () => {
        const seen = withToken(() => json({ success: true }));
        const api = client();
        await api.workspace.list();
        await api.workspace.read('recipes/soup & bread.md');
        await api.workspace.image('recipes/images/soup.jpg');
        await api.workspace.save({ path: 'shopping.md', text: '- milk\n', updatedAt: '2026-12-02T10:00:00.000Z' });
        await api.workspace.trash();
        await api.workspace.restore(12);
        await api.workspace.restore(12, 'cat 2.png');
        await api.workspace.emptyTrash();
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body])).toEqual([
            ['GET', `${BASE}/assistant/workspace`, undefined],
            ['GET', `${BASE}/assistant/workspace/content?path=recipes%2Fsoup%20%26%20bread.md`, undefined],
            ['GET', `${BASE}/assistant/workspace/image?path=recipes%2Fimages%2Fsoup.jpg`, undefined],
            ['PUT', `${BASE}/assistant/workspace/content`, JSON.stringify({ path: 'shopping.md', text: '- milk\n', updatedAt: '2026-12-02T10:00:00.000Z' })],
            ['GET', `${BASE}/assistant/workspace/trash`, undefined],
            ['POST', `${BASE}/assistant/workspace/trash/12/restore`, '{}'],
            ['POST', `${BASE}/assistant/workspace/trash/12/restore`, JSON.stringify({ as: 'cat 2.png' })],
            ['DELETE', `${BASE}/assistant/workspace/trash`, undefined]
        ]);
    });
});

describe('attachment', () => {
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));
    const file = { _id: 4, name: 'notes 1.md', type: 'text/markdown', size: 6, kind: 'text', createdAt: '2026-11-30T12:00:00.000Z' };

    it('sends the file as it is, with its type and name', async () => {
        const bodies: unknown[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
                if (String(input).endsWith('/auth/refresh')) return json({ success: true, jwt: jwt(10 * 60_000) });
                bodies.push({ url: String(input), method: init.method, type: new Headers(init.headers).get('content-type'), body: init.body });
                return json({ success: true, attachment: file }, 201);
            })
        );
        const blob = new Blob(['# Plan'], { type: 'text/markdown' });
        expect(await client().attachment.add(blob, 'notes 1.md')).toEqual(file);
        expect(bodies).toEqual([{ url: `${BASE}/assistant/attachment?name=notes%201.md`, method: 'POST', type: 'text/markdown', body: blob }]);
        await client().attachment.add(new Blob([new Uint8Array([1])]), 'a.bin');
        expect((bodies[1] as { type: string }).type).toBe('application/octet-stream');
    });

    it('reads, downloads and deletes a file, and throws a refused one as its key', async () => {
        const seen = withToken((call) => (call.url.endsWith('/content') ? new Response(new Uint8Array([1, 2])) : call.method === 'DELETE' ? json({ success: true }) : json(file)));
        const api = client();
        expect(await api.attachment.get(4)).toEqual(file);
        expect(new Uint8Array(await api.attachment.content(4))).toEqual(new Uint8Array([1, 2]));
        await api.attachment.delete(4);
        expect(seen.slice(1).map((call) => [call.method, call.url])).toEqual([
            ['GET', `${BASE}/assistant/attachment/4`],
            ['GET', `${BASE}/assistant/attachment/4/content`],
            ['DELETE', `${BASE}/assistant/attachment/4`]
        ]);
        withToken(() => json({ statusCode: 413, key: 'api.attachment.tooLarge', params: { size: '20' } }, 413));
        await expect(client().attachment.add(new Blob(['x']), 'big.bin')).rejects.toMatchObject({ statusCode: 413, key: 'api.attachment.tooLarge' });
    });
});

describe('device', () => {
    /** Answers the token refresh, and every other call with `reply`. */
    const withToken = (reply: (call: Seen) => Response) => install((call) => (call.url.endsWith('/auth/refresh') ? json({ success: true, jwt: jwt(10 * 60_000) }) : reply(call)));

    it('calls each route with its method and body; the phone’s own without a token', async () => {
        const seen = withToken(() => json({ success: true }));
        const api = client();
        await api.device.list();
        await api.device.code();
        await api.device.rename(3, 'Kitchen');
        await api.device.remove(3);
        await api.device.pair({ code: '123456', name: 'Pixel 6', app: '1.0.0' });
        await api.device.appInfo();
        await api.conversation.last();
        await api.conversation.setLast(5);
        await api.conversation.setLast(null);
        expect(seen.slice(1).map((call) => [call.method, call.url, call.body, call.headers.has('authorization')])).toEqual([
            ['GET', `${BASE}/ai/device`, undefined, true],
            ['POST', `${BASE}/ai/device/code`, undefined, true],
            ['PUT', `${BASE}/ai/device/3`, JSON.stringify({ name: 'Kitchen' }), true],
            ['DELETE', `${BASE}/ai/device/3`, undefined, true],
            ['POST', `${BASE}/ai/device/pair`, JSON.stringify({ code: '123456', name: 'Pixel 6', app: '1.0.0' }), false],
            ['GET', `${BASE}/android/version`, undefined, false],
            ['GET', `${BASE}/assistant/conversation/last`, undefined, true],
            ['PUT', `${BASE}/assistant/conversation/last`, JSON.stringify({ conversation: 5 }), true],
            ['PUT', `${BASE}/assistant/conversation/last`, JSON.stringify({ conversation: null }), true]
        ]);
    });

    it('reads the devices’ and the last conversation’s events', async () => {
        const body = 'event: device\ndata: {}\n\nevent: lastConversation\ndata: {"conversation":7}\n\nevent: lastConversation\ndata: {"conversation":null}\n\n';
        withToken(() => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
        const handlers = { device: vi.fn(), lastConversation: vi.fn() };
        await client().system.events(handlers, new AbortController().signal);
        expect(handlers.device).toHaveBeenCalledOnce();
        expect(handlers.lastConversation.mock.calls).toEqual([[7], [null]]);
    });
});
