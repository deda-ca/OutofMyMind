import { afterEach, describe, expect, it, vi } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';
import { LOG_STREAMS } from '../src/models/log.ts';

// The log viewer's routes (docs/logger.md, Log viewer) on a real server, its log level at info.

let t: TestServer;
let streams: AbortController[] = [];

afterEach(async () => {
    for (const abort of streams.splice(0)) abort.abort();
    t?.server.logger.endStreams();
    await t?.close();
});

/** Starts the server with the log at info, and returns an access token for the user. */
async function setup(settings: Record<string, unknown> = {}): Promise<string> {
    t = await startTestServer({ log: { output: [], level: 'info' }, ...settings });
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const refresh = await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } });
    return ((await refresh.json()) as { jwt: string }).jwt;
}

/** Opens the stream; `messages` fills as it reads, `ended` resolves when the server ends it. */
async function open(query: string, jwt: string) {
    const abort = new AbortController();
    streams.push(abort);
    const response = await fetch(`${t.url}/system/log/stream${query}`, { headers: { authorization: `Bearer ${jwt}` }, signal: abort.signal });
    const messages: { event: string; id?: string; data: any }[] = [];
    let text = '';
    const ended = (async () => {
        if (!response.ok || !response.body) return;
        const decoder = new TextDecoder();
        try {
            for await (const chunk of response.body) {
                text += decoder.decode(chunk, { stream: true });
                let end: number;
                while ((end = text.indexOf('\n\n')) >= 0) {
                    const block = text.slice(0, end);
                    text = text.slice(end + 2);
                    const fields = Object.fromEntries(block.split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]));
                    if (fields.data != null) messages.push({ event: fields.event, id: fields.id, data: JSON.parse(fields.data) });
                }
            }
        } catch {
            // Aborted by the test.
        }
    })();
    const records = () => messages.filter((message) => message.event === 'record');
    // The server logs records of its own: the test's start with `t:`.
    const mine = () => records().filter((message) => String(message.data.msg).startsWith('t:'));
    return { response, messages, ended, records: mine, msgs: () => mine().map((message) => message.data.msg) };
}

const auth = () => t.server.logger.child({ module: 'Auth' });

describe('GET /system/log', () => {
    it('needs the access token', async () => {
        await setup();
        expect((await fetch(`${t.url}/system/log`)).status).toBe(401);
    });

    it('returns the latest records, newest first, at the server’s level', async () => {
        const jwt = await setup();
        auth().info({ id: 7 }, 't:first');
        auth().warn('t:second');
        auth().debug('t:not written');
        const res = await fetch(`${t.url}/system/log`, { headers: { authorization: `Bearer ${jwt}` } });
        expect(res.status).toBe(200);
        const view = (await res.json()) as { enabled: boolean; level: string; more: boolean; records: { msg: string; level: string; module: string; fields: object; time: string }[] };
        expect(view).toMatchObject({ enabled: true, level: 'info', more: false });
        const mine = view.records.filter((record) => record.msg.startsWith('t:'));
        expect(mine.map((record) => record.msg)).toEqual(['t:second', 't:first']);
        expect(mine[1]).toMatchObject({ level: 'info', module: 'Auth', fields: { id: 7 } });
        expect(new Date(mine[1]!.time).toISOString()).toBe(mine[1]!.time);
    });

    it('refuses a query it doesn’t know', async () => {
        const jwt = await setup();
        const res = await fetch(`${t.url}/system/log?before=soon`, { headers: { authorization: `Bearer ${jwt}` } });
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ key: 'api.error.validation' });
    });
});

describe('GET /system/log/stream', () => {
    it('needs the access token, and checks the levels', async () => {
        const jwt = await setup();
        expect((await fetch(`${t.url}/system/log/stream?levels=*:info`)).status).toBe(401);
        expect((await open('?levels=Nobody:info', jwt)).response.status).toBe(400);
        expect((await open('?levels=Auth:loud', jwt)).response.status).toBe(400);
    });

    it('starts, replays the buffered records the levels allow, then sends new ones', async () => {
        const jwt = await setup();
        auth().info('t:signed in');
        t.server.logger.child({ module: 'DB' }).info('t:saved');

        const stream = await open('?levels=Auth:info', jwt);
        expect(stream.response.headers.get('content-type')).toBe('text/event-stream');
        await vi.waitFor(() => expect(stream.msgs()).toEqual(['t:signed in']));
        expect(stream.messages[0]).toEqual({ event: 'start', data: { startedAt: t.server.logger.startedAt.toISOString(), level: 'info', enabled: true, more: false } });
        expect(stream.records()[0]).toMatchObject({ id: expect.any(String), data: { level: 'info', module: 'Auth', live: false } });

        auth().warn('t:locked');
        await vi.waitFor(() => expect(stream.msgs()).toEqual(['t:signed in', 't:locked']));
    });

    it('sends records below the server’s level live only, never buffered', async () => {
        const jwt = await setup();
        const stream = await open('?levels=Auth:trace', jwt);
        await vi.waitFor(() => expect(stream.messages[0]?.event).toBe('start'));
        auth().trace({ step: 'check' }, 't:detail');
        await vi.waitFor(() => expect(stream.msgs()).toEqual(['t:detail']));
        expect(stream.records()[0]!.id).toBeUndefined();
        expect(stream.records()[0]!.data).toMatchObject({ level: 'trace', live: true, fields: { step: 'check' } });
        expect(t.server.logger.recent().some((entry) => entry.msg === 't:detail')).toBe(false);
    });

    it('resumes after `after` from the same server, and replays everything when the server is another', async () => {
        const jwt = await setup();
        auth().info('t:one');
        auth().info('t:two');
        auth().info('t:three');
        const first = await open('?levels=Auth:info', jwt);
        await vi.waitFor(() => expect(first.records()).toHaveLength(3));
        const secondId = first.records()[1]!.id!;
        const startedAt = encodeURIComponent(t.server.logger.startedAt.toISOString());

        const resumed = await open(`?levels=Auth:info&after=${secondId}&since=${startedAt}`, jwt);
        await vi.waitFor(() => expect(resumed.msgs()).toEqual(['t:three']));

        const restarted = await open(`?levels=Auth:info&after=${secondId}&since=2020-01-01T00:00:00.000Z`, jwt);
        await vi.waitFor(() => expect(restarted.records()).toHaveLength(3));
    });

    it(`allows ${LOG_STREAMS} streams at once`, async () => {
        const jwt = await setup();
        const opened = await Promise.all(Array.from({ length: LOG_STREAMS }, () => open('?levels=*:info', jwt)));
        await vi.waitFor(() => expect(t.server.logger.streams).toBe(LOG_STREAMS));
        expect(opened.every((stream) => stream.response.status === 200)).toBe(true);
        const extra = await open('?levels=*:info', jwt);
        expect(extra.response.status).toBe(429);
        expect(await extra.response.json()).toMatchObject({ key: 'api.log.streamBusy' });

        // A closed stream frees its place.
        streams[0]!.abort();
        await vi.waitFor(() => expect(t.server.logger.streams).toBe(LOG_STREAMS - 1));
    });

    it('ends the stream when the access token expires, and stops building what it asked for', async () => {
        const jwt = await setup({ auth: { user: { email: 'admin@example.com' }, token: { accessTokenExpiresIn: '2s' } } });
        const stream = await open('?levels=Auth:trace', jwt);
        await vi.waitFor(() => expect(stream.messages[0]?.event).toBe('start'));
        expect(auth().isEnabled('trace')).toBe(true);
        await stream.ended;
        expect(t.server.logger.streams).toBe(0);
        expect(auth().isEnabled('trace')).toBe(false);
    }, 10_000);
});
