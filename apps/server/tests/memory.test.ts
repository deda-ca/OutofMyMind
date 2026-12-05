import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import type { AgentListView, MemoryHistoryView, MemoryListView, ToolCallView } from '../src/types/index.ts';

// Memory through the API and in a reply (docs/memory.md): saving, changing, deleting and restoring, the history, the budget, what
// a reply is told, and a memory the model saves with its tool.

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

const ENGINE = (url: string) => ({ ai: { defaultModel: 'fake/fake-model', engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });

describe('/assistant/memory', () => {
    it('saves, lists, changes, deletes and restores, keeping the history, and merges a repeat', async () => {
        await setup();
        const rule = await created(await api('/assistant/memory', 'POST', { text: 'Always capitalize every word.', kind: 'preference' }));
        const wife = await created(await api('/assistant/memory', 'POST', { text: 'My wife is Lisa.', kind: 'fact', topic: 'family' }));
        // A repeat is the same memory.
        expect(await created(await api('/assistant/memory', 'POST', { text: 'my wife is lisa', kind: 'fact' }))).toBe(wife);

        let view = (await (await api('/assistant/memory')).json()) as MemoryListView;
        expect(view.memories.map((memory) => memory.text).sort()).toEqual(['Always capitalize every word.', 'My wife is Lisa.']);
        expect(view.memories.find((memory) => memory._id === rule)).toMatchObject({ mode: 'always', enabled: true, agents: [], until: null, source: { by: 'user' } });
        expect(view.budget).toMatchObject({ limit: 3000, facts: 'inject', notSent: [], leftOut: [] });
        expect(view.budget.used).toBeGreaterThan(30);

        expect((await api(`/assistant/memory/${wife}`, 'PUT', { text: 'My wife is Liza.', until: '2026-12-31' })).status).toBe(200);
        expect((await api('/assistant/memory/999', 'PUT', { text: 'x' })).status).toBe(404);
        expect((await api('/assistant/memory', 'POST', { text: '', kind: 'fact' })).status).toBe(400);
        expect((await api('/assistant/memory', 'POST', { text: 'x'.repeat(501), kind: 'fact' })).status).toBe(400);
        expect((await api('/assistant/memory', 'POST', { text: 'x', kind: 'nonsense' })).status).toBe(400);
        const badAgent = await api('/assistant/memory', 'POST', { text: 'For nobody.', kind: 'fact', agents: [999] });
        expect(((await badAgent.json()) as { key: string }).key).toBe('api.memory.agentNotFound');

        // Delete: hidden, not gone.
        expect((await api(`/assistant/memory/${wife}`, 'DELETE')).status).toBe(200);
        expect((await api(`/assistant/memory/${wife}`, 'DELETE')).status).toBe(404);
        view = (await (await api('/assistant/memory')).json()) as MemoryListView;
        expect(view.memories.map((memory) => memory._id)).toEqual([rule]);
        expect(view.deleted).toHaveLength(1);
        const history = (await (await api(`/assistant/memory/${wife}/history`)).json()) as MemoryHistoryView;
        expect(history.versions.map((entry) => [entry.action, entry.text])).toEqual([
            ['created', 'My wife is Lisa.'],
            ['changed', 'My wife is Liza.'],
            ['deleted', 'My wife is Liza.']
        ]);

        // Restore: the last version before the delete, or a chosen one.
        expect((await api(`/assistant/memory/${wife}/restore`, 'POST', {})).status).toBe(200);
        view = (await (await api('/assistant/memory')).json()) as MemoryListView;
        expect(view.memories.find((memory) => memory._id === wife)).toMatchObject({ text: 'My wife is Liza.', until: '2026-12-31', topic: 'family' });
        expect((await api(`/assistant/memory/${wife}/restore`, 'POST', { version: 1 })).status).toBe(200);
        expect(((await (await api('/assistant/memory')).json()) as MemoryListView).memories.find((memory) => memory._id === wife)).toMatchObject({ text: 'My wife is Lisa.', until: null });
        expect((await api(`/assistant/memory/${wife}/restore`, 'POST', { version: 99 })).status).toBe(404);
        expect((await api(`/assistant/memory/${wife}/restore`, 'POST', { version: 0 })).status).toBe(400);
        expect((await api('/assistant/memory/999/history')).status).toBe(404);
    });

    it('is for the signed-in user only', async () => {
        await setup();
        expect((await fetch(`${t.url}/assistant/memory`)).status).toBe(401);
    });

    it('a memory for one agent is for that agent alone', async () => {
        await setup();
        const agent = ((await (await api('/assistant/agent')).json()) as AgentListView).agents.find((item) => item.builtIn)!;
        const _id = await created(await api('/assistant/memory', 'POST', { text: 'Use tabs.', kind: 'preference', agents: [agent._id] }));
        expect(((await (await api('/assistant/memory')).json()) as MemoryListView).memories[0]).toMatchObject({ _id, agents: [agent._id] });
        // Deleting the agent doesn't widen it: it is switched off.
        const other = await created(await api('/assistant/agent', 'POST', { name: 'Chef' }));
        const chefOnly = await created(await api('/assistant/memory', 'POST', { text: 'Be a chef.', kind: 'preference', agents: [other] }));
        expect((await api(`/assistant/agent/${other}`, 'DELETE')).status).toBe(200);
        expect(((await (await api('/assistant/memory')).json()) as MemoryListView).memories.find((memory) => memory._id === chefOnly)).toMatchObject({ agents: [], enabled: false });
    });
});

describe('a reply with memory', () => {
    it('is told the rules and the facts, before the tools, and not what is off, expired or deleted', async () => {
        const url = await startEngine(['--reply-system']);
        await setup(ENGINE(url));
        await created(await api('/assistant/memory', 'POST', { text: 'Never send an email without asking.', kind: 'instruction' }));
        await created(await api('/assistant/memory', 'POST', { text: 'My wife is Lisa.', kind: 'fact', topic: 'family' }));
        await created(await api('/assistant/memory', 'POST', { text: 'Switched off.', kind: 'fact', enabled: false }));
        await created(await api('/assistant/memory', 'POST', { text: 'Long gone.', kind: 'context', until: '2020-01-01' }));
        const gone = await created(await api('/assistant/memory', 'POST', { text: 'Deleted.', kind: 'fact' }));
        await api(`/assistant/memory/${gone}`, 'DELETE');

        const reply = await events(await api('/assistant/conversation', 'POST', { text: 'Hi' }));
        const system = (reply.at(-1)!.data.message as { text: string }).text;
        expect(system).toContain('Memory, what Ada has told you. Follow these rules in every reply:\n- [instruction] Never send an email without asking.');
        expect(system).toContain("What you know about Ada (use it when it matters; don't mention it unless asked):\n- [family] My wife is Lisa.");
        expect(system).not.toMatch(/Switched off|Long gone|Deleted\./);
        expect(system).not.toContain('More is remembered');
        expect(system.indexOf('Memory, what')).toBeLessThan(system.indexOf('You have tools.'));
        // The agent has no tools listed, yet has the memory ones; the lookup isn't offered while everything fits.
        expect(system).toContain('Memory: memory__ tools keep what Ada asks you to remember.');
    });

    it('names what does not fit, and offers the lookup', async () => {
        const url = await startEngine(['--reply-system']);
        await setup({ ...ENGINE(url), memory: { facts: 'recall', budget: 400 } });
        await created(await api('/assistant/memory', 'POST', { text: 'We decided to use MongoDB.', kind: 'decision', topic: 'JustWash' }));
        const reply = await events(await api('/assistant/conversation', 'POST', { text: 'Hi' }));
        const system = (reply.at(-1)!.data.message as { text: string }).text;
        expect(system).not.toContain('We decided to use MongoDB.');
        expect(system).toContain('More is remembered about: JustWash (1). Look it up with memory__recall');
        const view = (await (await api('/assistant/memory')).json()) as MemoryListView;
        expect(view.budget).toMatchObject({ facts: 'recall', limit: 400, leftOut: [expect.any(Number)] });
    });

    it('can save a memory with its tool: from the conversation, as Jarvis', async () => {
        const url = await startEngine(['--tool-call', 'memory__remember', '{"text":"My wife is called Lisa.","kind":"fact","topic":"family"}']);
        await setup(ENGINE(url));
        const reply = await events(await api('/assistant/conversation', 'POST', { text: 'Remember my wife is Lisa' }));
        const call = reply.filter((item) => item.event === 'tool').at(-1)!.data.call as ToolCallView;
        expect(call).toMatchObject({ provider: 'memory', tool: 'remember', providerName: 'Memory', providerIcon: '🧠', isError: false });
        expect(call.result).toMatch(/^Saved: My wife is called Lisa\./);
        const [memory] = ((await (await api('/assistant/memory')).json()) as MemoryListView).memories;
        expect(memory).toMatchObject({ text: 'My wife is called Lisa.', topic: 'family', source: { by: 'jarvis' } });
        expect(memory!.source.conversationId).toBeGreaterThan(0);
    });
});
