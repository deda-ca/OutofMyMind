import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { startTestServer, type TestServer } from './helpers.ts';
import type { ToolCallView, ToolListView } from '../src/types/index.ts';

// Tools through the API (docs/tools.md): the list, on and off, effects, MCP servers from the config file and the MCP
// folder, Reload, and a conversation whose model calls a tool (the fake engine's --tool-call), end to end.

const FAKE_ENGINE = path.join(import.meta.dirname, 'fixtures/fake-engine.ts');
const FAKE_MCP = path.join(import.meta.dirname, 'fixtures/fake-mcp.ts');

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

const mcpEntry = (id: string, options: string[] = []) => ({ id, name: `Fake ${id}`, icon: '🧪', command: process.execPath, args: [FAKE_MCP, ...options] });

async function setup(settings: Record<string, unknown>): Promise<void> {
    t = await startTestServer(settings);
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const api = (route: string, method = 'GET', body?: unknown) =>
    fetch(`${t.url}${route}`, { method, headers: { 'Content-Type': 'application/json', authorization: `Bearer ${jwt}` }, body: body === undefined ? undefined : JSON.stringify(body) });

const list = async () => (await (await api('/assistant/tool')).json()) as ToolListView;
const toolOf = (view: ToolListView, name: string) => view.providers.flatMap((provider) => provider.tools).find((tool) => tool.name === name)!;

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

describe('/assistant/tool', () => {
    it('lists the built-in tools and the MCP servers with their effects; built in starts on, an MCP server off', async () => {
        await setup({ tools: { mcp: [mcpEntry('fake', ['--instructions', 'Use the fake.'])] } });
        const view = await list();
        expect(view.issues).toEqual([]);
        expect(view.effects).toEqual({ read: true, write: true, destructive: true, external: true });
        expect(view.providers.map((provider) => [provider.id, provider.source, provider.from, provider.status])).toEqual([
            ['workspace', 'builtin', null, 'ready'],
            ['calculator', 'builtin', null, 'ready'],
            ['clock', 'builtin', null, 'ready'],
            ['notify', 'builtin', null, 'ready'],
            ['schedule', 'builtin', null, 'ready'],
            ['todo', 'builtin', null, 'ready'],
            ['skills', 'builtin', null, 'ready'],
            ['memory', 'builtin', null, 'ready'],
            ['people', 'builtin', null, 'ready'],
            ['transcript', 'builtin', null, 'ready'],
            ['screen', 'builtin', null, 'ready'],
            ['scripts', 'builtin', null, 'ready'],
            ['change', 'builtin', null, 'ready'],
            ['records', 'builtin', null, 'ready'],
            ['form', 'builtin', null, 'ready'],
            ['settings', 'builtin', null, 'ready'],
            ['vault', 'builtin', null, 'ready'],
            ['web', 'plugin', null, 'ready'],
            ['browser', 'plugin', null, 'off'],
            ['weather', 'plugin', null, 'ready'],
            ['mail', 'plugin', null, 'off'],
            ['calendar', 'plugin', null, 'off'],
            ['contacts', 'plugin', null, 'off'],
            ['telegram', 'plugin', null, 'off'],
            ['basalt', 'plugin', null, 'ready'],
            ['fake', 'mcp', 'settings', 'ready']
        ]);
        expect(toolOf(view, 'workspace__delete')).toMatchObject({ tool: 'delete', effect: 'destructive', external: false, enabled: true });
        const fake = view.providers.find((provider) => provider.id === 'fake')!;
        expect(fake).toMatchObject({ name: 'Fake fake', icon: '🧪', description: 'The MCP server "fake-mcp".', error: null });
        // The effects come from the MCP server's hints.
        expect(fake.tools.map((tool) => [tool.name, tool.effect, tool.external, tool.enabled])).toEqual([
            ['fake__crash', 'destructive', false, false],
            ['fake__echo', 'read', false, false],
            ['fake__fail', 'write', true, false],
            ['fake__slow', 'destructive', true, false]
        ]);
    });

    it('turns tools on and off, changes an MCP tool’s effect (not a built-in one’s), and switches effects', async () => {
        await setup({ tools: { mcp: [mcpEntry('fake')] } });
        expect((await api('/assistant/tool/clock__now', 'PUT', { enabled: false })).status).toBe(200);
        expect((await api('/assistant/tool/fake__echo', 'PUT', { enabled: true })).status).toBe(200);
        let view = await list();
        expect(toolOf(view, 'clock__now').enabled).toBe(false);
        expect(toolOf(view, 'fake__echo').enabled).toBe(true);

        const missing = await api('/assistant/tool/nope__x', 'PUT', { enabled: false });
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { key: string }).key).toBe('api.tool.notFound');
        const builtIn = await api('/assistant/tool/workspace__delete', 'PUT', { effect: 'read' });
        expect(builtIn.status).toBe(400);
        expect(((await builtIn.json()) as { key: string }).key).toBe('api.tool.builtInEffect');

        await api('/assistant/tool/fake__slow', 'PUT', { effect: 'read', external: false });
        view = await list();
        expect(toolOf(view, 'fake__slow')).toMatchObject({ effect: 'read', external: false, declared: { effect: 'destructive', external: true } });
        await api('/assistant/tool/fake__slow', 'PUT', { effect: null, external: null });
        expect(toolOf(await list(), 'fake__slow')).toMatchObject({ effect: 'destructive', external: true });

        expect((await api('/assistant/tool/effects', 'PUT', { external: false, destructive: false })).status).toBe(200);
        expect((await list()).effects).toEqual({ read: true, write: true, destructive: false, external: false });
    });

    it('lists the plugins that are on, and refuses a socket to one that is off or has none', async () => {
        await setup({});
        expect(await (await api('/plugin')).json()).toEqual({ plugins: ['web', 'weather', 'basalt'] });
        const status = (id: string) =>
            new Promise<number>((resolve) => {
                const socket = new WebSocket(`${t.url.replace(/^http/, 'ws')}/plugin/${id}/socket`, ['jarvis', `bearer.${jwt}`]);
                socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
                socket.on('open', () => {
                    socket.close();
                    resolve(101);
                });
                socket.on('error', () => undefined);
            });
        // The browser is off; the Web takes no socket.
        expect(await status('browser')).toBe(404);
        expect(await status('web')).toBe(404);
    });

    it('lists a plugin that is off as a card with no tools, and turns it on and off from its switch, kept in its settings', async () => {
        await setup({ plugins: { weather: { home: 'Paris' } } });
        const weather = async () => (await list()).providers.find((provider) => provider.id === 'weather')!;
        expect(await weather()).toMatchObject({ source: 'plugin', status: 'ready', enabled: true });
        expect((await weather()).tools.length).toBeGreaterThan(0);

        // Off: kept in its settings (the others stay), stopped at once; its card stays, Off, with no tools.
        expect((await api('/plugin/weather', 'PUT', { enabled: false })).status).toBe(200);
        expect(await (await api('/plugin')).json()).toEqual({ plugins: ['web', 'basalt'] });
        expect(await weather()).toMatchObject({ name: 'Weather', icon: expect.any(String), description: expect.any(String), status: 'off', enabled: false, error: null, tools: [] });
        expect(t.server.model.settings.plugin('weather')).toEqual({ home: 'Paris', enabled: false });

        // On again: started, its tools back.
        expect((await api('/plugin/weather', 'PUT', { enabled: true })).status).toBe(200);
        expect(await (await api('/plugin')).json()).toEqual({ plugins: ['web', 'weather', 'basalt'] });
        expect(await weather()).toMatchObject({ status: 'ready', enabled: true });
        expect((await weather()).tools.length).toBeGreaterThan(0);
        expect(t.server.model.settings.plugin('weather')).toEqual({ home: 'Paris', enabled: true });
    });

    it('shows the settings a plugin puts on its card, and sets one there, checked by its schema and applied at once', async () => {
        await setup({ plugins: { weather: { home: 'Paris' } } });
        const weather = async () => (await list()).providers.find((provider) => provider.id === 'weather')!;
        expect((await weather()).settings).toEqual([
            { key: 'home', label: 'plugin.weather.home', hint: 'plugin.weather.homeHint', value: 'Paris', placeholder: 'Ottawa, Ontario, Canada', options: null },
            { key: 'units', label: 'plugin.weather.units', hint: 'plugin.weather.unitsHint', value: 'celsius', placeholder: 'celsius', options: ['celsius', 'fahrenheit'] }
        ]);

        expect((await api('/plugin/weather/setting/home', 'PUT', { value: 'Kingston, Ontario, Canada' })).status).toBe(200);
        expect(t.server.model.settings.plugin('weather')).toEqual({ home: 'Kingston, Ontario, Canada' });
        expect((await weather()).settings[0].value).toBe('Kingston, Ontario, Canada');

        // A value its schema refuses, a setting not on its card, a plugin it doesn't know.
        const invalid = await api('/plugin/weather/setting/units', 'PUT', { value: 'kelvin' });
        expect(invalid.status).toBe(422);
        expect(((await invalid.json()) as { key: string }).key).toBe('api.plugin.configInvalid');
        const hidden = await api('/plugin/weather/setting/enabled', 'PUT', { value: 'false' });
        expect(hidden.status).toBe(404);
        expect(((await hidden.json()) as { key: string }).key).toBe('api.plugin.settingNotFound');
        expect((await api('/plugin/nope/setting/home', 'PUT', { value: 'x' })).status).toBe(404);
        expect(t.server.model.settings.plugin('weather')).toEqual({ home: 'Kingston, Ontario, Canada' });
        // Other plugins show none.
        expect((await list()).providers.find((provider) => provider.id === 'web')!.settings).toEqual([]);
    });

    it('refuses a plugin it doesn’t know, a body that isn’t a switch, and the provider switch for a plugin', async () => {
        await setup({});
        const missing = await api('/plugin/nope', 'PUT', { enabled: true });
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { key: string }).key).toBe('api.plugin.notFound');
        expect((await api('/plugin/weather', 'PUT', { enabled: 'yes' })).status).toBe(400);
        expect((await api('/plugin/Bad!', 'PUT', { enabled: true })).status).toBe(400);
        const provider = await api('/assistant/tool/provider/weather', 'PUT', { enabled: false });
        expect(provider.status).toBe(400);
        expect(((await provider.json()) as { key: string }).key).toBe('api.tool.pluginProvider');
        // The other providers keep theirs.
        expect((await api('/assistant/tool/provider/calculator', 'PUT', { enabled: false })).status).toBe(200);
        expect((await list()).providers.find((provider) => provider.id === 'calculator')!.enabled).toBe(false);
    });

    it('does a provider’s actions only when it offers them', async () => {
        await setup({});
        const view = await list();
        // No built-in provider has actions (the browser's Open and Close are a plugin's: plugins/browser/tests).
        expect(view.providers.every((provider) => Array.isArray(provider.actions) && provider.actions.length === 0)).toBe(true);
        const missing = await api('/assistant/tool/provider/calculator/action/open', 'POST');
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { key: string }).key).toBe('api.tool.actionNotFound');
        const nobody = await api('/assistant/tool/provider/nope/action/open', 'POST');
        expect(nobody.status).toBe(404);
        expect((await api('/assistant/tool/provider/calculator/action/Bad!', 'POST')).status).toBe(400);
    });

    it('finds MCP servers in the MCP folder on Reload, with the problems by folder, and refuses a built-in id in the settings', async () => {
        await setup({});
        const servers = path.join(t.dir, 'system', 'mcp');
        // An mcp.json naming the command, one with nothing to run, one whose name can't be an id, and one put aside.
        fs.mkdirSync(path.join(servers, 'echoes'), { recursive: true });
        fs.writeFileSync(path.join(servers, 'echoes/mcp.json'), JSON.stringify({ name: 'Echoes', icon: '🔁', command: process.execPath, args: [FAKE_MCP, '--name', 'echoes'] }));
        fs.mkdirSync(path.join(servers, 'empty'));
        fs.mkdirSync(path.join(servers, 'Bad_Name'));
        fs.mkdirSync(path.join(servers, '.aside'));
        // A server file run with Node, without an mcp.json.
        fs.mkdirSync(path.join(servers, 'bare'));
        fs.writeFileSync(path.join(servers, 'bare/server.ts'), `await import(${JSON.stringify(FAKE_MCP)});\n`);

        const reloaded = (await (await api('/assistant/tool/reload', 'POST')).json()) as { issues: { path: string; message: string }[] };
        expect(reloaded.issues.map((issue) => issue.path)).toEqual(['mcp/Bad_Name', 'mcp/empty']);
        const view = await list();
        expect(view.providers.map((provider) => [provider.id, provider.name, provider.from, provider.status])).toEqual([
            ['workspace', 'Workspace', null, 'ready'],
            ['calculator', 'Calculator', null, 'ready'],
            ['clock', 'Clock', null, 'ready'],
            ['notify', 'Notify', null, 'ready'],
            ['schedule', 'Schedule', null, 'ready'],
            ['todo', 'To-do', null, 'ready'],
            ['skills', 'Skill editor', null, 'ready'],
            ['memory', 'Memory', null, 'ready'],
            ['people', 'People', null, 'ready'],
            ['transcript', 'Transcripts', null, 'ready'],
            ['screen', 'Screen', null, 'ready'],
            ['scripts', 'Scripts', null, 'ready'],
            ['change', 'History', null, 'ready'],
            ['records', 'Records', null, 'ready'],
            ['form', 'Form', null, 'ready'],
            ['settings', 'Settings', null, 'ready'],
            ['vault', 'Vault', null, 'ready'],
            ['web', 'Web', null, 'ready'],
            ['browser', 'Browser', null, 'off'],
            ['weather', 'Weather', null, 'ready'],
            ['mail', 'Mail', null, 'off'],
            ['calendar', 'Calendar', null, 'off'],
            ['contacts', 'Contacts', null, 'off'],
            ['telegram', 'Telegram', null, 'off'],
            ['basalt', 'Basalt', null, 'ready'],
            ['bare', 'bare', 'mcp/bare', 'ready'],
            ['echoes', 'Echoes', 'mcp/echoes', 'ready']
        ]);
        expect(view.providers.find((provider) => provider.id === 'echoes')!.tools.map((tool) => tool.name)).toEqual(['echoes__crash', 'echoes__echo', 'echoes__fail', 'echoes__slow']);

        // The settings: a built-in id is refused, and an MCP server that fails to start says why.
        const refused = await api('/system/settings', 'PUT', { document: { tools: { mcp: [mcpEntry('workspace')] } } });
        expect(refused.status).toBe(422);
        expect(await refused.json()).toMatchObject({ key: 'api.settings.invalid', params: { reason: 'tools.mcp[0].id: "workspace" is a built-in provider' } });
        expect((await api('/system/settings', 'PUT', { document: { tools: { mcp: [mcpEntry('broken', ['--exit']), mcpEntry('echoes')] } } })).status).toBe(200);
        const clash = (await (await api('/assistant/tool/reload', 'POST')).json()) as { issues: { path: string; message: string }[] };
        expect(clash.issues).toContainEqual({ path: 'mcp/echoes', message: '"echoes" is an MCP server in the settings already (tools.mcp): rename the folder.', level: 'error' });
        const after = (await list()).providers;
        expect(after.find((provider) => provider.id === 'broken')).toMatchObject({ status: 'failed', error: expect.stringContaining('told to exit'), tools: [] });
        expect(after.find((provider) => provider.id === 'echoes')).toMatchObject({ from: 'settings' });
    });
});

describe('a conversation with tools', () => {
    it('calls the tool, gives the model the result, saves the call on the reply and sends it again as history', async () => {
        const url = await startEngine(['--tool-call', 'calculator__calculate', '{"expression":"6*7"}']);
        await setup({ ai: { defaultModel: 'fake/fake-model', engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });

        const created = await events(await api('/assistant/conversation', 'POST', { text: 'What is six times seven?' }));
        const tools = created.filter((item) => item.event === 'tool').map((item) => item.data.call as ToolCallView);
        expect(tools.map((call) => call.status)).toEqual(['running', 'done']);
        expect(tools[1]).toMatchObject({ provider: 'calculator', tool: 'calculate', args: '{"expression":"6*7"}', result: '6*7 = 42', isError: false, round: 1, at: 13, providerName: 'Calculator' });

        const done = created.at(-1)!;
        expect(done.event).toBe('done');
        const reply = done.data.message as { text: string; tools: unknown[]; stats: { outputTokens: number } };
        expect(reply.text).toBe('Let me check. The tool said: 6*7 = 42');
        expect(reply.tools).toEqual([
            {
                id: 'call_1',
                round: 1,
                at: 13,
                provider: 'calculator',
                tool: 'calculate',
                args: '{"expression":"6*7"}',
                result: '6*7 = 42',
                isError: false,
                durationMs: expect.any(Number),
                providerName: 'Calculator',
                providerIcon: '🧮'
            }
        ]);
        // Both rounds' output tokens.
        expect(reply.stats.outputTokens).toBeGreaterThan(12);

        // Saved with the conversation.
        const id = created[0]!.data.conversationId as number;
        const saved = (await (await api(`/assistant/conversation/${id}`)).json()) as { messages: { tools?: unknown[] }[] };
        expect(saved.messages[1]!.tools).toHaveLength(1);
    });

    it('asks the owner first for a tool set to ask: waits, runs it when allowed, skips it when denied, and saves the answer', async () => {
        const url = await startEngine(['--tool-call', 'calculator__calculate', '{"expression":"6*7"}']);
        await setup({ ai: { defaultModel: 'fake/fake-model', engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });
        expect(await api('/assistant/tool/calculator__calculate', 'PUT', { ask: 'always' })).toMatchObject({ status: 200 });
        expect(toolOf(await list(), 'calculator__calculate')).toMatchObject({ ask: 'always', asksByDefault: false });

        /** A reply whose waiting call is answered with `allow` as soon as it shows. */
        const reply = async (allow: boolean) => {
            const response = await api('/assistant/conversation', 'POST', { text: 'What is six times seven?' });
            const reader = response.body!.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            const calls: ToolCallView[] = [];
            let conversationId = 0;
            let done: Record<string, unknown> | null = null;
            for (;;) {
                const { value, done: ended } = await reader.read();
                if (ended) break;
                buffer += decoder.decode(value, { stream: true });
                let at: number;
                while ((at = buffer.indexOf('\n\n')) >= 0) {
                    const block = buffer.slice(0, at);
                    buffer = buffer.slice(at + 2);
                    const event = block
                        .split('\n')
                        .find((line) => line.startsWith('event: '))
                        ?.slice(7);
                    const data = block.split('\n').find((line) => line.startsWith('data: '));
                    if (!event || !data) continue;
                    const parsed = JSON.parse(data.slice(6)) as Record<string, unknown>;
                    if (event === 'message') conversationId = parsed.conversationId as number;
                    if (event === 'tool') {
                        const call = parsed.call as ToolCallView;
                        calls.push(call);
                        if (call.status === 'waiting') expect(await api(`/assistant/conversation/${conversationId}/tool/${call.id}/approval`, 'POST', { allow })).toMatchObject({ status: 200 });
                    }
                    if (event === 'done') done = parsed;
                }
            }
            return { calls, done: done!.message as { tools: Record<string, unknown>[] }, conversationId };
        };

        const allowed = await reply(true);
        expect(allowed.calls.map((call) => call.status)).toEqual(['waiting', 'running', 'done']);
        expect(allowed.calls[0]!.approval).toEqual({ summary: 'Calculator: calculate {"expression":"6*7"}' });
        expect(allowed.done.tools[0]).toMatchObject({
            result: '6*7 = 42',
            isError: false,
            approval: { summary: 'Calculator: calculate {"expression":"6*7"}', decision: 'allowed', at: expect.any(String) }
        });

        const denied = await reply(false);
        expect(denied.calls.map((call) => call.status)).toEqual(['waiting', 'done']);
        expect(denied.done.tools[0]).toMatchObject({ isError: true, approval: { decision: 'denied' } });
        expect(String(denied.done.tools[0]!.result)).toContain('the user said no');

        // Answered already, or never asked: nothing is waiting.
        expect(await api(`/assistant/conversation/${denied.conversationId}/tool/call_1/approval`, 'POST', { allow: true })).toMatchObject({ status: 404 });
        // Back to as the tool says: it doesn't ask.
        await api('/assistant/tool/calculator__calculate', 'PUT', { ask: null });
        expect(toolOf(await list(), 'calculator__calculate')).toMatchObject({ ask: null });
    });

    it('offers an agent only the tools it lists, while they are on and their effect is on', async () => {
        const url = await startEngine(['--tool-call', 'calculator__calculate', '{"expression":"1+1"}', '--reply', 'No tools here.']);
        await setup({ ai: { defaultModel: 'fake/fake-model', engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });
        const lastCall = async (agent?: number) => {
            const reply = await events(await api('/assistant/conversation', 'POST', { text: 'Add one and one', ...(agent ? { agent } : {}) }));
            return reply.filter((item) => item.event === 'tool').at(-1)?.data.call as ToolCallView | undefined;
        };

        // An agent with no tools is offered only the Memory tools (every agent has them): the calculator is not one.
        const plain = ((await (await api('/assistant/agent', 'POST', { name: 'Plain' })).json()) as { _id: number })._id;
        expect(await lastCall(plain)).toMatchObject({ isError: true, result: "calculator__calculate can't be used in this conversation." });
        // One with only the clock can't use the calculator.
        const timer = ((await (await api('/assistant/agent', 'POST', { name: 'Timer', tools: ['clock__now'] })).json()) as { _id: number })._id;
        expect(await lastCall(timer)).toMatchObject({ isError: true, result: "calculator__calculate can't be used in this conversation." });

        // Jarvis has the built-in tools; the calculator works until it is off, or reading is.
        expect(await lastCall()).toMatchObject({ isError: false, result: '1+1 = 2' });
        await api('/assistant/tool/calculator__calculate', 'PUT', { enabled: false });
        expect(await lastCall()).toMatchObject({ isError: true, result: "calculator__calculate can't be used in this conversation." });
        await api('/assistant/tool/calculator__calculate', 'PUT', { enabled: true });
        await api('/assistant/tool/effects', 'PUT', { read: false });
        expect(await lastCall()).toMatchObject({ isError: true });
        await api('/assistant/tool/effects', 'PUT', { read: true, external: false });
        expect(await lastCall()).toMatchObject({ isError: false, result: '1+1 = 2' });
    });

    it('offers screen__open to every agent, only for a message sent from a screen (the bubble)', async () => {
        const url = await startEngine(['--tool-call', 'screen__open', '{"place":"assistant-schedule"}', '--reply', 'Opening.']);
        await setup({ ai: { defaultModel: 'fake/fake-model', engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });
        const call = async (body: Record<string, unknown>) => {
            const reply = await events(await api('/assistant/conversation', 'POST', { text: 'Open my schedules', ...body }));
            return reply.filter((item) => item.event === 'tool').at(-1)?.data.call as ToolCallView | undefined;
        };
        const screen = { app: 'todo', title: 'To-do › Home' };

        expect(await call({ screen })).toMatchObject({ provider: 'screen', tool: 'open', isError: false, result: 'Opened: the assistant-schedule screen.', providerIcon: '🧭' });
        // From Conversations (no screen), it isn't offered.
        expect(await call({})).toMatchObject({ isError: true, result: "screen__open can't be used in this conversation." });
        // An agent that lists no tools has it too.
        const plain = ((await (await api('/assistant/agent', 'POST', { name: 'Plain' })).json()) as { _id: number })._id;
        expect(await call({ screen, agent: plain })).toMatchObject({ isError: false });
    });

    it('offers screen__act only with the page’s actions, and the call waits for the tab that sent the message', async () => {
        const url = await startEngine(['--tool-call', 'screen__act', '{"action":"fold-all"}', '--reply', 'Folded.']);
        await setup({ ai: { defaultModel: 'fake/fake-model', engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url }] } });
        const actions = [{ id: 'fold-all', about: 'Folds every heading.' }];
        /** A reply whose `screen__act` call is answered with `answer` (when given) as soon as it runs: the call as it ended, and the answers' statuses. */
        const reply = async (body: Record<string, unknown>, answer?: Record<string, unknown>) => {
            const response = await api('/assistant/conversation', 'POST', { text: 'Fold everything', ...body });
            const reader = response.body!.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let conversationId = 0;
            const ended: ToolCallView[] = [];
            const posted: number[] = [];
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let at: number;
                while ((at = buffer.indexOf('\n\n')) >= 0) {
                    const block = buffer.slice(0, at).split('\n');
                    buffer = buffer.slice(at + 2);
                    const event = block.find((line) => line.startsWith('event: '))?.slice(7);
                    const data = block.find((line) => line.startsWith('data: '));
                    if (!event || !data) continue;
                    const parsed = JSON.parse(data.slice(6)) as Record<string, unknown>;
                    if (event === 'message') conversationId = parsed.conversationId as number;
                    if (event !== 'tool') continue;
                    const call = parsed.call as ToolCallView;
                    if (call.status === 'done') ended.push(call);
                    if (call.status === 'running' && answer) {
                        // Another conversation's call isn't this one's; once answered, nothing waits.
                        for (const id of [conversationId + 1, conversationId, conversationId]) posted.push((await api(`/assistant/conversation/${id}/tool/${call.id}/action`, 'POST', answer)).status);
                    }
                }
            }
            return { call: ended.at(-1), posted };
        };

        // The tab answers: the model reads what the page did, or why it didn't.
        const folded = await reply({ screen: { app: 'todo', title: 'To-do › Home', actions } }, { result: 'Folded 3 headings.' });
        expect(folded.call).toMatchObject({ provider: 'screen', tool: 'act', isError: false, result: 'Folded 3 headings.' });
        expect(folded.posted).toEqual([404, 200, 404]);
        const refused = await reply({ screen: { app: 'todo', title: 'To-do › Home', actions } }, { error: 'That page isn’t open any more: nothing was done.' });
        expect(refused.call).toMatchObject({ isError: true, result: 'That page isn’t open any more: nothing was done.' });
        // A screen without actions, or none: it isn't offered.
        expect((await reply({ screen: { app: 'todo', title: 'To-do › Home' } })).call).toMatchObject({ isError: true, result: "screen__act can't be used in this conversation." });
        expect((await reply({})).call).toMatchObject({ isError: true, result: "screen__act can't be used in this conversation." });
        // Actions outside the limits are refused with the message.
        expect(await api('/assistant/conversation', 'POST', { text: 'Fold', screen: { app: 'todo', title: 'To-do', actions: [{ id: 'Fold All', about: 'x' }] } })).toMatchObject({ status: 400 });
    });
});
