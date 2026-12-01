import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import type { AgentListView, SkillListView, ToolCallView } from '../src/types/index.ts';

// Skills through the API (docs/skills.md): adding, changing and deleting them, giving them to agents, and a reply that
// loads one (`skill__load`) with a tool its agent doesn't have.

const FAKE_ENGINE = path.join(import.meta.dirname, 'fixtures/fake-engine.ts');

let t: TestServer;
let jwt: string;
let engine: ChildProcess | null = null;

afterEach(async () => {
    await t?.close();
    engine?.kill('SIGKILL');
    engine = null;
});

async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

async function startEngine(options: string[]): Promise<string> {
    const port = await freePort();
    engine = spawn(process.execPath, [FAKE_ENGINE, '--port', String(port), ...options], { stdio: 'ignore' });
    const url = `http://127.0.0.1:${port}`;
    for (let tries = 0; tries < 100; tries++) {
        if (
            await fetch(`${url}/health`).then(
                (response) => response.ok,
                () => false
            )
        )
            return url;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The fake engine did not start.');
}

async function setup(settings: Record<string, unknown> = {}): Promise<void> {
    t = await startTestServer(settings);
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const api = (route: string, method = 'GET', body?: unknown) =>
    fetch(`${t.url}${route}`, { method, headers: { 'Content-Type': 'application/json', authorization: `Bearer ${jwt}` }, body: body === undefined ? undefined : JSON.stringify(body) });

const created = async (response: Response) => {
    expect(response.status).toBe(201);
    return ((await response.json()) as { _id: number })._id;
};

/** A reply stream's events. */
async function events(response: Response): Promise<{ event: string; data: Record<string, unknown> }[]> {
    expect(response.status).toBe(201);
    return (await response.text())
        .split('\n\n')
        .filter((block) => block.trim() && !block.startsWith(':'))
        .map((block) => {
            const lines = block.split('\n');
            return { event: lines.find((line) => line.startsWith('event: '))!.slice(7), data: JSON.parse(lines.find((line) => line.startsWith('data: '))!.slice(6)) as Record<string, unknown> };
        });
}

const SHOPPING = {
    name: 'Shopping list',
    icon: '🛒',
    description: 'Use for anything about the shopping list.',
    instructions: 'The list is shopping.md. Never add an item twice, {{user}}.',
    templates: [{ name: 'shopping.md', content: '# Shopping\n## Produce\n```\n' }],
    tools: ['files__read', 'files__write']
};

describe('/assistant/skill', () => {
    it('adds, lists, changes and deletes skills; a deleted one comes off its agents', async () => {
        await setup();
        const shopping = await created(await api('/assistant/skill', 'POST', SHOPPING));
        const notes = await created(await api('/assistant/skill', 'POST', { name: 'Meeting notes' }));
        const taken = await api('/assistant/skill', 'POST', { name: 'SHOPPING LIST' });
        expect(taken.status).toBe(409);
        expect(((await taken.json()) as { key: string }).key).toBe('api.skill.nameTaken');

        let skills = ((await (await api('/assistant/skill')).json()) as SkillListView).skills;
        expect(skills.map((skill) => skill.name)).toEqual(['Meeting notes', 'Shopping list']);
        expect(skills[0]).toMatchObject({ icon: '', description: '', instructions: '', templates: [], tools: [], alwaysLoad: false });
        expect(skills[1]).toMatchObject({ ...SHOPPING, alwaysLoad: false });

        expect((await api(`/assistant/skill/${notes}`, 'PUT', { alwaysLoad: true, tools: ['files__append', 'files__append'] })).status).toBe(200);
        skills = ((await (await api('/assistant/skill')).json()) as SkillListView).skills;
        expect(skills[0]).toMatchObject({ alwaysLoad: true, tools: ['files__append'] });
        expect((await api('/assistant/skill/999', 'PUT', { alwaysLoad: true })).status).toBe(404);
        expect((await api('/assistant/skill', 'POST', { name: 'Bad', tools: ['not a tool'] })).status).toBe(400);

        // Agents: a skill that isn't there is refused; deleting one takes it off.
        const unknown = await api('/assistant/agent', 'POST', { name: 'Shopper', skills: [999] });
        expect(unknown.status).toBe(400);
        expect(((await unknown.json()) as { key: string }).key).toBe('api.agent.skillNotFound');
        const shopper = await created(await api('/assistant/agent', 'POST', { name: 'Shopper', skills: [shopping, notes] }));
        expect((await api(`/assistant/skill/${shopping}`, 'DELETE')).status).toBe(200);
        const agents = ((await (await api('/assistant/agent')).json()) as AgentListView).agents;
        expect(agents.find((agent) => agent._id === shopper)!.skills).toEqual([notes]);
        expect((await api(`/assistant/skill/${shopping}`, 'DELETE')).status).toBe(404);
    });
});

describe('a reply with skills', () => {
    it('lists the skills to load in the system prompt, and puts an always-loaded one in whole', async () => {
        const url = await startEngine(['--reply-system']);
        await setup({ ai: { defaultModel: 'fake/fake-model', engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });
        const shopping = await created(await api('/assistant/skill', 'POST', SHOPPING));
        const always = await created(await api('/assistant/skill', 'POST', { name: 'Tone', instructions: 'Call {{user}} by name.', alwaysLoad: true }));
        const agent = await created(await api('/assistant/agent', 'POST', { name: 'Shopper', tools: ['files__read'], skills: [shopping, always] }));

        const reply = await events(await api('/assistant/conversation', 'POST', { text: 'Hi', agent }));
        const system = (reply.at(-1)!.data.message as { text: string }).text;
        expect(system).toContain('You have tools.');
        expect(system).toContain('Skills: before a task one of these covers, load it with skill__load and follow it.\n- 🛒 Shopping list: Use for anything about the shopping list.');
        expect(system).not.toContain('- Tone');
        expect(system).toContain('# Tone\n\nCall Ada by name.');
    });

    it('loads a skill: its instructions and templates, filled, and the tools this agent can’t use', async () => {
        const url = await startEngine(['--tool-call', 'skill__load', '{"name":"shopping list"}']);
        await setup({ ai: { defaultModel: 'fake/fake-model', engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });
        const shopping = await created(await api('/assistant/skill', 'POST', SHOPPING));
        // It has files__read, not files__write.
        const agent = await created(await api('/assistant/agent', 'POST', { name: 'Shopper', tools: ['files__read'], skills: [shopping] }));

        const reply = await events(await api('/assistant/conversation', 'POST', { text: 'Add milk', agent }));
        const call = reply.filter((item) => item.event === 'tool').at(-1)!.data.call as ToolCallView;
        expect(call).toMatchObject({ provider: 'skill', tool: 'load', providerName: 'Skills', providerIcon: '📘', isError: false });
        expect(call.result).toBe(
            [
                '# 🛒 Shopping list',
                'The list is shopping.md. Never add an item twice, Ada.',
                'Template "shopping.md":\n````\n# Shopping\n## Produce\n```\n````',
                "You can't use these tools here: files__write. If the task needs them, tell Ada it can't be done in this conversation."
            ].join('\n\n')
        );

        // An agent without skills isn't offered skill__load.
        const plain = await created(await api('/assistant/agent', 'POST', { name: 'Plain', tools: ['files__read'] }));
        const other = await events(await api('/assistant/conversation', 'POST', { text: 'Add milk', agent: plain }));
        expect((other.filter((item) => item.event === 'tool').at(-1)!.data.call as ToolCallView).result).toMatch(/^There is no tool "skill__load"/);
    });
});
