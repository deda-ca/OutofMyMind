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

/** A server whose data folder has an engines file with one fake engine on `port`. */
async function setup(port: number): Promise<void> {
    t = await startTestServer();
    fs.writeFileSync(
        path.join(t.dir, 'engines.jsonc'),
        JSON.stringify({ engines: [{ id: 'fake', name: 'Fake', kind: 'basalt', url: `http://127.0.0.1:${port}`, command: process.execPath, args: [FAKE, '--port', String(port)] }] })
    );
    await t.server.model.engine.reload();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const call = (route: string, init: { method?: string; token?: boolean } = {}) =>
    fetch(`${t.url}/ai/engine${route}`, { method: init.method ?? 'GET', headers: init.token === false ? {} : { authorization: `Bearer ${jwt}` } });

describe('/ai/engine', () => {
    it('needs the access token', async () => {
        await setup(await freePort());
        for (const [route, method] of [
            ['', 'GET'],
            ['/reload', 'POST'],
            ['/fake/start', 'POST'],
            ['/fake/stop', 'POST'],
            ['/fake/log', 'GET']
        ] as const) {
            expect((await call(route, { method, token: false })).status).toBe(401);
        }
    });

    it('lists, starts, reads the log of, and stops an engine', async () => {
        const port = await freePort();
        await setup(port);
        const list = (await (await call('')).json()) as { exists: boolean; file: string; engines: { id: string; status: string; urls: { openai: string } }[] };
        expect(list.exists).toBe(true);
        expect(list.file).toBe(path.join(t.dir, 'engines.jsonc'));
        expect(list.engines).toMatchObject([{ id: 'fake', status: 'stopped', urls: { openai: `http://127.0.0.1:${port}/v1` } }]);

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

    it('answers 404 for an unknown engine, and reloads the file', async () => {
        await setup(await freePort());
        const missing = await call('/nope/start', { method: 'POST' });
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { key: string }).key).toBe('api.engine.notFound');
        expect((await call('/Not%20A%20Slug/log')).status).toBe(400);

        fs.writeFileSync(path.join(t.dir, 'engines.jsonc'), '{ "engines": [], "defaultModel": "nope/x" }');
        const reload = (await (await call('/reload', { method: 'POST' })).json()) as { success: boolean; issues: { path: string; level: string }[] };
        expect(reload).toEqual({ success: true, issues: [{ path: 'defaultModel', message: 'No engine "nope" in this file', level: 'warning' }] });
        expect(((await (await call('')).json()) as { engines: unknown[] }).engines).toEqual([]);
    });
});
