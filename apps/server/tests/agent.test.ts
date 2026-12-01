import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

// The agent routes (docs/agents.md) on a real server.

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
    fetch(`${t.url}/assistant/agent${path}`, {
        method: init.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });

interface AgentView {
    _id: number;
    name: string;
    icon: string;
    model?: string;
    builtIn: boolean;
    isDefault: boolean;
}

const list = async () => (await (await call('')).json()) as { sharedPrompt: string; agents: AgentView[] };
const keyOf = async (response: Response) => ((await response.json()) as { key: string }).key;

describe('/assistant/agent', () => {
    it('needs the access token', async () => {
        await setup();
        for (const [path, method] of [
            ['', 'GET'],
            ['', 'POST'],
            ['/shared-prompt', 'PUT'],
            ['/1', 'PUT'],
            ['/1', 'DELETE'],
            ['/1/default', 'POST']
        ] as const) {
            expect((await call(path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : {}, token: false })).status).toBe(401);
        }
    });

    it('starts with Jarvis and the shared instructions, and adds, edits, moves the default and deletes', async () => {
        await setup();
        const start = await list();
        expect(start.sharedPrompt).toContain('{{user}}');
        expect(start.agents).toEqual([expect.objectContaining({ name: 'Jarvis', builtIn: true, isDefault: true })]);
        const jarvis = start.agents[0]!._id;

        const created = await call('', { method: 'POST', body: { name: 'Chef', icon: '👨‍🍳', prompt: 'You cook.', model: 'llama/qwen' } });
        expect(created.status).toBe(201);
        const chef = ((await created.json()) as { _id: number })._id;

        expect((await call(`/${chef}`, { method: 'PUT', body: { description: 'Recipes', model: null } })).status).toBe(200);
        expect((await call('/shared-prompt', { method: 'PUT', body: { text: 'Be brief.' } })).status).toBe(200);
        expect((await call(`/${chef}/default`, { method: 'POST' })).status).toBe(200);

        const after = await list();
        expect(after.sharedPrompt).toBe('Be brief.');
        expect(after.agents.map((agent) => [agent.name, agent.isDefault, agent.model])).toEqual([
            ['Jarvis', false, undefined],
            ['Chef', true, undefined]
        ]);

        expect(await keyOf(await call(`/${jarvis}`, { method: 'DELETE' }))).toBe('api.agent.builtIn');
        expect(await keyOf(await call(`/${chef}`, { method: 'DELETE' }))).toBe('api.agent.isDefault');
        await call(`/${jarvis}/default`, { method: 'POST' });
        expect((await call(`/${chef}`, { method: 'DELETE' })).status).toBe(200);
        expect((await list()).agents.map((agent) => agent.name)).toEqual(['Jarvis']);
    });

    it('refuses a taken name, a bad model, an empty name, and an agent that does not exist', async () => {
        await setup();
        const taken = await call('', { method: 'POST', body: { name: 'JARVIS' } });
        expect(taken.status).toBe(409);
        expect(await keyOf(taken)).toBe('api.agent.nameTaken');
        for (const body of [{ name: '' }, { name: 'x', model: 'no-slash' }, { name: 'x'.repeat(61) }]) expect((await call('', { method: 'POST', body })).status).toBe(400);
        expect((await call('/shared-prompt', { method: 'PUT', body: { text: 'x'.repeat(20_001) } })).status).toBe(400);
        const missing = await call('/1', { method: 'PUT', body: { name: 'x' } });
        expect(missing.status).toBe(404);
        expect(await keyOf(missing)).toBe('api.agent.notFound');
        expect((await call('/abc', { method: 'DELETE' })).status).toBe(400);
    });
});
