import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GatewaySchema } from '../../src/config.ts';
import { Database } from '../../src/db/index.ts';
import { EngineModel } from '../../src/models/engine.ts';
import { GatewayModel } from '../../src/models/gateway.ts';
import { EngineEntrySchema, VoiceWaitSchema } from '../../src/types/index.ts';
import { createLogger } from '../../src/utility/index.ts';

// The gateway (docs/engines.md, The gateway) in front of the fake engine (tests/fixtures/fake-engine.ts), run as its own
// process: requests are forwarded as sent, keys checked and replaced, and errors answered in the client's dialect.

const FAKE = path.join(import.meta.dirname, '../fixtures/fake-engine.ts');
const KEY = 'gateway-key-0123456789';

let dir: string;
let db: Database;
let children: ChildProcess[];
let gateways: GatewayModel[];

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-gateway-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    children = [];
    gateways = [];
});

afterEach(async () => {
    for (const gateway of gateways) await gateway.stop(0);
    for (const child of children) child.kill('SIGKILL');
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

/** Starts the fake engine on a free port; resolves once it listens. Its output is collected in `out`. */
async function fakeEngine(options: string[] = []): Promise<{ port: number; out: string[] }> {
    const port = await freePort();
    const child = spawn(process.execPath, [FAKE, '--port', String(port), ...options], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(child);
    const out: string[] = [];
    await new Promise<void>((resolve, reject) => {
        child.stdout!.on('data', (chunk) => {
            out.push(...String(chunk).split('\n').filter(Boolean));
            if (out.some((line) => line.startsWith('fake engine listening'))) resolve();
        });
        child.once('exit', () => reject(new Error('The fake engine exited')));
    });
    return { port, out };
}

/** What the fake engine's `/echo` answers. */
interface Echo {
    method: string;
    url: string;
    headers: Record<string, string | undefined>;
    body: string;
}

/** Fetches `/echo` through the gateway. */
async function echoOf(url: string, init?: RequestInit): Promise<Echo> {
    return (await (await fetch(url, init)).json()) as Echo;
}

/** An engine entry as the settings give it. */
function entry(fields: Record<string, unknown>) {
    return EngineEntrySchema.parse({ name: `Fake ${String(fields.id)}`, kind: 'llamacpp', ...fields });
}

/** A gateway on a free port in front of these engines. */
async function newGateway(engines: ReturnType<typeof entry>[], settings: Record<string, unknown> = {}) {
    const model = new EngineModel({
        config: {
            defaultModel: undefined,
            voice: { ttsOptions: {}, sttOptions: {}, wait: VoiceWaitSchema.parse({}) },
            engines,
            stopOnExit: false,
            logDir: path.join(dir, 'logs'),
            presetDir: path.join(dir, 'engines')
        },
        file: null,
        db,
        logger: createLogger({ console: false })
    });
    const config = GatewaySchema.parse({ port: await freePort(), ...settings });
    const gateway = new GatewayModel({ config: { ...config, keys: Object.freeze([...config.keys]) }, engines: model, logger: createLogger({ console: false }) });
    gateways.push(gateway);
    await gateway.start();
    return { model, gateway, base: `http://127.0.0.1:${gateway.port}` };
}

describe('GatewayModel', () => {
    it('forwards a request by its first path segment, and lists the engines at its root', async () => {
        const fake = await fakeEngine(['--models', 'qwen3-8b']);
        const { base, model } = await newGateway([entry({ id: 'llama', url: `http://127.0.0.1:${fake.port}` })]);

        const models = await fetch(`${base}/llama/v1/models`);
        expect(models.status).toBe(200);
        expect(await models.json()).toMatchObject({ data: [{ id: 'qwen3-8b' }] });

        const echo = await echoOf(`${base}/llama/echo/path?x=1`, { method: 'POST', body: 'hello', headers: { 'Content-Type': 'text/plain', 'X-Custom': 'kept' } });
        expect(echo).toMatchObject({ method: 'POST', url: '/echo/path?x=1', body: 'hello', headers: { 'x-custom': 'kept', 'content-type': 'text/plain' } });

        const root = await (await fetch(`${base}/`)).json();
        expect(root).toEqual({ engines: [{ id: 'llama', name: 'Fake llama', kind: 'llamacpp', status: 'stopped', urls: { openai: `${base}/llama/v1`, anthropic: `${base}/llama` } }] });

        // The Engines screen shows the URLs through the gateway, and the engine's own beside them.
        const list = await model.list();
        expect(list.gateway).toEqual({ url: base, network: false, keyRequired: false });
        expect(list.engines[0]).toMatchObject({ urls: { openai: `${base}/llama/v1` }, directUrls: { openai: `http://127.0.0.1:${fake.port}/v1` } });
    });

    it('streams a reply as the engine sends it', async () => {
        const fake = await fakeEngine(['--reply', 'one two three four', '--chat-delay', '30']);
        const { base } = await newGateway([entry({ id: 'llama', url: `http://127.0.0.1:${fake.port}` })]);
        const response = await fetch(`${base}/llama/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true })
        });
        expect(response.headers.get('content-type')).toBe('text/event-stream');
        let reads = 0;
        let text = '';
        const decoder = new TextDecoder();
        for await (const chunk of response.body!) {
            reads++;
            text += decoder.decode(chunk, { stream: true });
        }
        // Several pieces, as they came: nothing was held back until the end.
        expect(reads).toBeGreaterThan(2);
        expect(text).toContain('three');
        expect(text).toContain('[DONE]');
    });

    it("cancels the engine's request when the client goes away", async () => {
        const fake = await fakeEngine(['--reply', Array.from({ length: 50 }, (_, at) => `w${at}`).join(' '), '--chat-delay', '50']);
        const { base } = await newGateway([entry({ id: 'llama', url: `http://127.0.0.1:${fake.port}` })]);
        const abort = new AbortController();
        const response = await fetch(`${base}/llama/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'm', messages: [], stream: true }), signal: abort.signal });
        const reader = response.body!.getReader();
        await reader.read();
        abort.abort();
        const deadline = Date.now() + 3000;
        while (!fake.out.includes('chat cancelled') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
        expect(fake.out).toContain('chat cancelled');
    });

    it("checks the client's key and sends the engine's own instead", async () => {
        const fake = await fakeEngine();
        const { base } = await newGateway([entry({ id: 'llama', url: `http://127.0.0.1:${fake.port}`, apiKey: 'engine-secret' })], { keys: [KEY] });

        const none = await fetch(`${base}/llama/v1/models`);
        expect(none.status).toBe(401);
        expect(await none.json()).toMatchObject({ error: { type: 'authentication_error' } });
        // Anthropic's routes get Anthropic's error shape.
        const wrong = await fetch(`${base}/llama/v1/messages`, { method: 'POST', headers: { 'x-api-key': 'not-the-key-at-all' }, body: '{}' });
        expect(wrong.status).toBe(401);
        expect(await wrong.json()).toMatchObject({ type: 'error', error: { type: 'authentication_error' } });
        expect((await fetch(`${base}/`)).status).toBe(401);

        const bearer = await echoOf(`${base}/llama/echo`, { headers: { Authorization: `Bearer ${KEY}` } });
        expect(bearer.headers).toMatchObject({ authorization: 'Bearer engine-secret', 'x-api-key': 'engine-secret' });
        const header = await echoOf(`${base}/llama/echo`, { headers: { 'x-api-key': KEY } });
        expect(header.headers.authorization).toBe('Bearer engine-secret');
        expect(JSON.stringify(header.headers)).not.toContain(KEY);
    });

    it('never passes on the gateway key to an engine without one', async () => {
        const fake = await fakeEngine();
        const { base } = await newGateway([entry({ id: 'llama', url: `http://127.0.0.1:${fake.port}` })], { keys: [KEY] });
        const echo = await echoOf(`${base}/llama/echo`, { headers: { Authorization: `Bearer ${KEY}` } });
        expect(echo.headers.authorization).toBeUndefined();
        expect(echo.headers['x-api-key']).toBeUndefined();
    });

    it('answers itself when it cannot forward: unknown, hidden, stopped or unreachable', async () => {
        const closed = await freePort();
        const { base } = await newGateway([
            entry({ id: 'hidden', url: `http://127.0.0.1:${closed}`, gateway: false }),
            entry({ id: 'off', url: `http://127.0.0.1:${closed}`, enabled: false }),
            entry({ id: 'stopped', url: `http://127.0.0.1:${closed}`, command: process.execPath, args: [FAKE, '--port', String(closed)] }),
            entry({ id: 'gone', kind: 'openai', url: `http://127.0.0.1:${closed}` })
        ]);
        const status = async (url: string, init?: RequestInit) => {
            const response = await fetch(base + url, init);
            return { status: response.status, body: (await response.json()) as { engines: { id: string }[] } };
        };
        expect(await status('/nope/v1/models')).toMatchObject({ status: 404, body: { error: { type: 'not_found_error' } } });
        expect(await status('/hidden/v1/models')).toMatchObject({ status: 404 });
        // Turned off: as unknown (docs/engines.md, Turning an engine off).
        expect(await status('/off/v1/models')).toMatchObject({ status: 404, body: { error: { type: 'not_found_error' } } });
        expect(await status('/stoppedx/v1/models')).toMatchObject({ status: 404 });
        expect(await status('/stopped/v1/models')).toMatchObject({ status: 503, body: { error: { message: "Fake stopped is not running. Start it on Jarvis's AI → Engines." } } });
        expect(await status('/stopped/v1/messages', { method: 'POST', body: '{}' })).toMatchObject({ status: 503, body: { type: 'error', error: { type: 'api_error' } } });
        expect(await status('/gone/v1/models')).toMatchObject({ status: 502 });
        // The root lists only what the gateway offers.
        expect((await status('/')).body.engines.map((engine) => engine.id)).toEqual(['stopped', 'gone']);
    });

    it('stays off when disabled, and when its port is taken', async () => {
        const off = await newGateway([], { enabled: false });
        expect(off.gateway.port).toBeNull();
        expect((await off.model.list()).gateway).toBeNull();

        const taken = net.createServer();
        await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
        const port = (taken.address() as net.AddressInfo).port;
        try {
            const busy = await newGateway([], { port });
            expect(busy.gateway.port).toBeNull();
            expect((await busy.model.list()).gateway).toBeNull();
        } finally {
            await new Promise((resolve) => taken.close(resolve));
        }
    });

    it('needs a key to listen beyond this machine', () => {
        expect(GatewaySchema.safeParse({ host: '0.0.0.0' }).success).toBe(false);
        expect(GatewaySchema.safeParse({ host: '0.0.0.0', keys: [KEY] }).success).toBe(true);
        expect(GatewaySchema.safeParse({ host: '0.0.0.0', enabled: false }).success).toBe(true);
        expect(GatewaySchema.safeParse({ keys: ['short'] }).success).toBe(false);
        expect(GatewaySchema.parse({})).toEqual({ enabled: true, host: '127.0.0.1', port: 6082, keys: [] });
    });
});
