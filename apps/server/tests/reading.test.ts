import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

// The read aloud routes (docs/reading.md) on a real server.

let t: TestServer;
let jwt: string;

afterEach(async () => {
    await t?.close();
});

async function setup(): Promise<void> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const call = (path: string, init: { method?: string; body?: unknown; token?: boolean } = {}) =>
    fetch(`${t.url}/app/reading${path}`, {
        method: init.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });

const keyOf = async (response: Response) => ((await response.json()) as { key: string }).key;

describe('/app/reading', () => {
    it('needs the access token', async () => {
        await setup();
        expect((await call('', { token: false })).status).toBe(401);
    });

    it('creates, lists, reads, changes and deletes a text', async () => {
        await setup();
        const created = await call('', { method: 'POST', body: {} });
        expect(created.status).toBe(201);
        const { _id } = (await created.json()) as { _id: number };

        // A long text: past the default 100 KB body limit.
        const text = 'A sentence to read aloud. '.repeat(10_000);
        expect((await call(`/${_id}`, { method: 'PUT', body: { text } })).status).toBe(200);
        expect((await call(`/${_id}`, { method: 'PUT', body: { sentence: 7 } })).status).toBe(200);
        const reading = (await (await call(`/${_id}`)).json()) as { text: string; sentence: number };
        expect(reading).toMatchObject({ text, sentence: 7 });

        const list = (await (await call('')).json()) as { _id: number; preview: string; length: number }[];
        expect(list).toEqual([expect.objectContaining({ _id, length: text.length })]);
        expect(list[0]!.preview.startsWith('A sentence to read aloud.')).toBe(true);

        expect((await call(`/${_id}`, { method: 'DELETE' })).status).toBe(200);
        const missing = await call(`/${_id}`);
        expect(missing.status).toBe(404);
        expect(await keyOf(missing)).toBe('api.reading.notFound');
    });

    it('checks what it is sent', async () => {
        await setup();
        const { _id } = (await (await call('', { method: 'POST', body: { text: 'Hi.' } })).json()) as { _id: number };
        expect((await call(`/${_id}`, { method: 'PUT', body: { sentence: -1 } })).status).toBe(400);
        expect((await call(`/${_id}`, { method: 'PUT', body: { title: 'x'.repeat(121) } })).status).toBe(400);
        expect((await call('/abc')).status).toBe(400);
    });
});
