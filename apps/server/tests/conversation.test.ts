import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

// The conversation routes (docs/conversations.md) on a real server.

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
    fetch(`${t.url}/assistant/conversation${path}`, {
        method: init.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });

describe('/assistant/conversation', () => {
    it('needs the access token', async () => {
        await setup();
        for (const [path, method] of [
            ['', 'GET'],
            ['', 'POST'],
            ['/1', 'GET'],
            ['/1', 'PUT'],
            ['/1', 'DELETE'],
            ['/1/message', 'POST'],
            ['/1/reply', 'POST']
        ] as const) {
            expect((await call(path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : {}, token: false })).status).toBe(401);
        }
    });

    it('creates, sends, lists, renames, pins and deletes', async () => {
        await setup();
        const created = await call('', { method: 'POST', body: { text: '  Hello **Jarvis**  ' } });
        expect(created.status).toBe(201);
        const { _id, messages, success } = (await created.json()) as { _id: number; success: boolean; messages: { role: string; text: string; createdAt: string }[] };
        expect(success).toBe(true);
        expect(messages.map((m) => [m.role, m.text])).toEqual([
            ['user', 'Hello **Jarvis**'],
            ['assistant', 'You said:\n\n> Hello **Jarvis**']
        ]);
        expect(new Date(messages[0]!.createdAt).toISOString()).toBe(messages[0]!.createdAt);

        const sent = await call(`/${_id}/message`, { method: 'POST', body: { text: 'Again' } });
        expect(sent.status).toBe(201);
        expect(((await sent.json()) as { messages: unknown[] }).messages).toHaveLength(2);

        expect((await call(`/${_id}`, { method: 'PUT', body: { title: 'Greetings', pinned: true } })).status).toBe(200);
        const list = (await (await call('')).json()) as { _id: number; title: string; pinned: boolean; messageCount: number; preview: string }[];
        expect(list).toEqual([expect.objectContaining({ _id, title: 'Greetings', pinned: true, messageCount: 4, preview: 'Hello **Jarvis**' })]);

        const conversation = (await (await call(`/${_id}`)).json()) as { messages: unknown[] };
        expect(conversation.messages).toHaveLength(4);

        expect((await call(`/${_id}/reply`, { method: 'POST' })).status).toBe(409);

        expect((await call(`/${_id}`, { method: 'DELETE' })).status).toBe(200);
        const gone = await call(`/${_id}`);
        expect(gone.status).toBe(404);
        expect(((await gone.json()) as { key: string }).key).toBe('api.conversation.notFound');
    });

    it('refuses an empty or too long message, and a bad id', async () => {
        await setup();
        for (const text of ['', '   ', 'x'.repeat(32_001)]) {
            const response = await call('', { method: 'POST', body: { text } });
            expect(response.status).toBe(400);
            expect(((await response.json()) as { key: string }).key).toBe('api.error.validation');
        }
        expect((await call('/abc')).status).toBe(400);
        expect((await call('/1', { method: 'PUT', body: { title: 'x'.repeat(121) } })).status).toBe(400);
        expect((await call('')).status).toBe(200);
    });
});
