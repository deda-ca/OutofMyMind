import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

// The engine routes (docs/engines.md) on a real server, with the fake engine (tests/fixtures/fake-engine.ts).

const FAKE = path.join(import.meta.dirname, 'fixtures/fake-engine.ts');

let t: TestServer;
let jwt: string;

afterEach(async () => {
    await t?.close();
});

async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

/** The engines of the tests: a fake one that runs, and a llama.cpp one with a preset (never started). */
const engines = (port: number) => [
    { id: 'fake', name: 'Fake', kind: 'basalt', url: `http://127.0.0.1:${port}`, command: process.execPath, args: [FAKE, '--port', String(port)] },
    { id: 'llama', name: 'llama.cpp', kind: 'llamacpp', url: 'http://127.0.0.1:1', command: '/l/llama-server', preset: true }
];

/** A server whose config has those engines in its `ai` section. */
async function setup(port: number): Promise<void> {
    t = await startTestServer({ ai: { engines: engines(port) } });
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const send = (url: string, init: { method?: string; body?: unknown; token?: boolean } = {}) =>
    fetch(url, {
        method: init.method ?? 'GET',
        headers: { ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });

const call = (route: string, init: { method?: string; body?: unknown; token?: boolean } = {}) => send(`${t.url}/ai/engine${route}`, init);

describe('/ai/engine', () => {
    it('needs the access token', async () => {
        await setup(await freePort());
        for (const [route, method] of [
            ['', 'GET'],
            ['/reload', 'POST'],
            ['/fake/start', 'POST'],
            ['/fake/stop', 'POST'],
            ['/fake/log', 'GET'],
            ['/llama/preset', 'GET'],
            ['/llama/preset', 'PUT'],
            ['/llama/preset/enabled', 'POST'],
            ['/llama/preset/import', 'POST'],
            ['/kinds', 'GET']
        ] as const) {
            expect((await call(route, { method, token: false })).status).toBe(401);
        }
    });

    it('lists, starts, reads the log of, and stops an engine', async () => {
        const port = await freePort();
        await setup(port);
        const list = (await (await call('')).json()) as { file: string; issues: unknown[]; engines: { id: string; status: string; urls: { openai: string } }[] };
        expect(list.issues).toEqual([]);
        expect(list.engines[0]).toMatchObject({ id: 'fake', status: 'stopped', urls: { openai: `http://127.0.0.1:${port}/v1` } });

        expect((await call('/fake/start', { method: 'POST' })).status).toBe(200);
        const again = await call('/fake/start', { method: 'POST' });
        expect(again.status).toBe(409);
        expect(((await again.json()) as { key: string }).key).toBe('api.engine.alreadyRunning');

        const deadline = Date.now() + 8000;
        let status = '';
        while (status !== 'running' && Date.now() < deadline) {
            status = ((await (await call('')).json()) as { engines: { status: string }[] }).engines[0]!.status;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(status).toBe('running');

        const log = (await (await call('/fake/log')).json()) as { text: string; offset: number; reset: boolean };
        expect(log.text).toContain('fake engine listening');
        const next = (await (await call(`/fake/log?after=${log.offset}`)).json()) as { text: string; offset: number };
        expect(next).toEqual({ text: '', offset: log.offset, reset: false });

        expect((await call('/fake/stop', { method: 'POST' })).status).toBe(200);
        expect(((await (await call('')).json()) as { engines: { status: string }[] }).engines[0]!.status).toBe('stopped');
    });

    it('answers 404 for an unknown engine, and applies the settings again on reload', async () => {
        await setup(await freePort());
        const missing = await call('/nope/start', { method: 'POST' });
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { key: string }).key).toBe('api.engine.notFound');
        expect((await call('/Not%20A%20Slug/log')).status).toBe(400);

        const replaced = await send(`${t.url}/system/settings`, { method: 'PUT', body: { document: { ai: { engines: [], defaultModel: 'nope/x' } } } });
        expect(replaced.status).toBe(200);
        const reload = (await (await call('/reload', { method: 'POST' })).json()) as { success: boolean; issues: { path: string; level: string }[] };
        expect(reload).toEqual({ success: true, issues: [{ path: 'ai.defaultModel', message: 'No engine "nope" in ai.engines', level: 'warning' }] });
        expect(((await (await call('')).json()) as { engines: unknown[] }).engines).toEqual([]);
    });

    it('applies the engines at once when the settings are saved on System → Configuration', async () => {
        const port = await freePort();
        await setup(port);
        const view = (await (await send(`${t.url}/system/settings`)).json()) as { document: { ai: { engines: unknown[] } } };
        const document = view.document;
        document.ai.engines.push({ id: 'added', name: 'Added', kind: 'openai', url: 'http://127.0.0.1:2' });
        const saved = await send(`${t.url}/system/settings`, { method: 'PUT', body: { document } });
        expect(saved.status).toBe(200);
        expect(await saved.json()).toEqual({ issues: [] });
        const ids = ((await (await call('')).json()) as { engines: { id: string }[] }).engines.map((engine) => engine.id);
        expect(ids).toEqual(['fake', 'llama', 'added']);

        // An invalid document changes nothing.
        const refused = await send(`${t.url}/system/settings`, { method: 'PUT', body: { document: { ai: { engines: [{ id: 'Bad' }] } } } });
        expect(refused.status).toBe(422);
        expect(((await refused.json()) as { key: string }).key).toBe('api.settings.invalid');
        expect(((await (await call('')).json()) as { engines: unknown[] }).engines).toHaveLength(3);
    });

    it("reads and saves a llama.cpp engine's preset: name and alias apart, a header kept in place", async () => {
        await setup(await freePort());
        const empty = (await (await call('/llama/preset')).json()) as { file: string; models: unknown[]; text: string };
        expect(empty).toMatchObject({ file: path.join(t.dir, 'system/engines/llama.ini'), models: [] });

        const model = { name: ' Qwen3.6 ', alias: ' fast ', model: '/m/q.gguf', mmproj: '', notes: '', enabled: true, params: [{ key: '', value: 'Context', enabled: true, header: true }] };
        const body = { global: [{ key: '--ctx-size', value: ' 8192 ', enabled: true }], models: [model] };
        const saved = await call('/llama/preset', { method: 'PUT', body });
        expect(saved.status).toBe(200);
        const result = (await saved.json()) as { text: string; warnings: { path: string }[]; restart: boolean };
        expect(result.text).toContain('[*]\nctx-size = 8192\n\n[Qwen3.6]\nmodel = /m/q.gguf\nalias = fast\n## Context');
        expect(result.warnings.map((warning) => warning.path)).toEqual(['models[0].model']);
        expect(fs.readFileSync(path.join(t.dir, 'system/engines/llama.ini'), 'utf8')).toBe(result.text);
        const read = (await (await call('/llama/preset')).json()) as { global: unknown[]; models: { name: string; alias: string }[] };
        expect(read.global).toEqual([{ key: 'ctx-size', value: '8192', enabled: true }]);
        expect(read.models.map((item) => [item.name, item.alias])).toEqual([['Qwen3.6', 'fast']]);

        const bad = await call('/llama/preset', { method: 'PUT', body: { global: [], models: [{ ...model, name: 'a]b' }] } });
        expect(bad.status).toBe(400);
        const noPreset = await call('/fake/preset');
        expect(noPreset.status).toBe(409);
        expect(((await noPreset.json()) as { key: string }).key).toBe('api.engine.noPreset');
    });

    it('lists the engine kinds: the core’s, and Basalt’s with its plugin, preset and models', async () => {
        await setup(await freePort());
        const { kinds } = (await (await call('/kinds')).json()) as { kinds: { kind: string }[] };
        expect(kinds.map((kind) => kind.kind)).toEqual(['openai', 'llamacpp', 'audiocpp', 'anthropic', 'basalt']);
        expect(kinds.find((kind) => kind.kind === 'llamacpp')).toEqual({ kind: 'llamacpp', plugin: null, apis: ['openai', 'anthropic'], preset: null, models: true, import: false });
        expect(kinds.find((kind) => kind.kind === 'basalt')).toEqual({
            kind: 'basalt',
            plugin: { id: 'basalt', name: 'Basalt', on: true },
            apis: ['openai', 'anthropic'],
            preset: { url: 'http://127.0.0.1:5554', args: ['--port', '5554'] },
            models: true,
            import: true
        });
    });

    it('imports from the engine’s own file only for a kind that reads one', async () => {
        await setup(await freePort());
        const none = await call('/llama/preset/import', { method: 'POST', body: { file: '/x.ini' } });
        expect(none.status).toBe(409);
        expect(((await none.json()) as { key: string }).key).toBe('api.engine.noImport');
        expect((await call('/llama/preset/import', { method: 'POST', body: {} })).status).toBe(400);
    });

    it('turns a preset model on and off, and refuses an alias clash with the key of the rule', async () => {
        await setup(await freePort());
        const model = (name: string, enabled: boolean) => ({ name, alias: 'Qwen', model: '/m/q.gguf', mmproj: '', notes: '', enabled, params: [] });
        await call('/llama/preset', { method: 'PUT', body: { global: [], models: [model('Qwen-a', true), model('Qwen-b', false)] } });

        const clash = await call('/llama/preset/enabled', { method: 'POST', body: { name: 'Qwen-b', enabled: true } });
        expect(clash.status).toBe(409);
        expect(((await clash.json()) as { key: string }).key).toBe('api.engine.presetInvalid');

        expect(await (await call('/llama/preset/enabled', { method: 'POST', body: { name: 'Qwen-a', enabled: false } })).json()).toEqual({ success: true, restart: false });
        expect(await (await call('/llama/preset/enabled', { method: 'POST', body: { name: 'Qwen-b', enabled: true } })).json()).toEqual({ success: true, restart: false });
        const models = ((await (await call('')).json()) as { engines: { id: string; models: { id: string; enabled: boolean | null }[] }[] }).engines.find((engine) => engine.id === 'llama')!.models;
        expect(models.map((item) => [item.id, item.enabled])).toEqual([
            ['Qwen-a', false],
            ['Qwen-b', true]
        ]);
        expect((await call('/llama/preset/enabled', { method: 'POST', body: { name: 'nope', enabled: true } })).status).toBe(404);
        expect((await call('/llama/preset/enabled', { method: 'POST', body: { name: 'Qwen-a' } })).status).toBe(400);
    });
});
