import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { JsonDB } from '../../src/db/index.ts';
import { EngineModel } from '../../src/models/engine.ts';
import { AppError, createLogger, groupAlive, isSameProcess } from '../../src/utility/index.ts';
import type { EngineView } from '../../src/types/index.ts';

// The engine model against real processes: the fake engine (tests/fixtures/fake-engine.ts), started by a real Node.
// Each test cleans up every process it started, even when it fails.

const FAKE = path.join(import.meta.dirname, '../fixtures/fake-engine.ts');

let dir: string;
let db: JsonDB;
let models: EngineModel[];
/** Every process group a test started, killed afterwards whatever happened. */
let pids: number[];

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-engine-'));
    db = new JsonDB(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    models = [];
    pids = [];
});

afterEach(async () => {
    for (const model of models) await model.stop();
    for (const run of await db.ai.engine.findAll()) pids.push(run.pid);
    for (const pid of pids) {
        try {
            process.kill(-pid, 'SIGKILL');
        } catch {
            // Gone already.
        }
    }
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** A free TCP port. */
async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

/** A fake engine entry on `port`, with extra fake-engine options. */
function fake(id: string, port: number, options: string[] = [], fields: Record<string, unknown> = {}) {
    return { id, name: `Fake ${id}`, kind: 'llamacpp', url: `http://127.0.0.1:${port}`, command: process.execPath, args: [FAKE, '--port', String(port), ...options], ...fields };
}

function writeEngines(engines: unknown[], extra: Record<string, unknown> = {}): void {
    fs.writeFileSync(path.join(dir, 'engines.jsonc'), JSON.stringify({ ...extra, engines }));
}

/** An engine model on this test's folder. `stopOnExit` off by default, as in development. */
function newModel(stopOnExit = false): EngineModel {
    const model = new EngineModel({
        config: { file: path.join(dir, 'engines.jsonc'), logDir: path.join(dir, 'logs/engines'), stopOnExit },
        db,
        logger: createLogger({ console: false }),
        stopGraceMs: 500
    });
    models.push(model);
    return model;
}

async function engine(model: EngineModel, id: string): Promise<EngineView> {
    return (await model.list()).engines.find((item) => item.id === id)!;
}

/** Waits until the engine's status is one of `statuses`. */
async function until(model: EngineModel, id: string, ...statuses: string[]): Promise<EngineView> {
    const deadline = Date.now() + 8000;
    for (;;) {
        const view = await engine(model, id);
        if (statuses.includes(view.status)) return view;
        if (Date.now() > deadline) throw new Error(`${id} is ${view.status}, not ${statuses.join(' or ')}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

const keyOf = async (promise: Promise<unknown>) => {
    try {
        await promise;
        return null;
    } catch (error) {
        return error instanceof AppError ? error.key : String(error);
    }
};

describe('EngineModel', () => {
    it('has no engines without a file', async () => {
        const model = newModel();
        await model.start();
        expect(await model.list()).toMatchObject({ exists: false, issues: [], defaultModel: null, engines: [] });
    });

    it('starts an engine, lists its models, and stops it', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port, ['--models', 'qwen3-8b,gemma', '--loaded', 'qwen3-8b'], { models: [{ id: 'qwen3-8b', name: 'Qwen3 8B' }] })], { defaultModel: 'llama/qwen3-8b' });
        const model = newModel();
        await model.start();

        // Stopped: the models declared in the file.
        let view = await engine(model, 'llama');
        expect(view).toMatchObject({ status: 'stopped', managed: true, pid: null, outdated: false, urls: { openai: `http://127.0.0.1:${port}/v1`, anthropic: `http://127.0.0.1:${port}` } });
        expect(view.models).toEqual([{ ref: 'llama/qwen3-8b', id: 'qwen3-8b', name: 'Qwen3 8B', task: 'chat', state: null, source: 'file' }]);

        await model.startEngine('llama');
        view = await until(model, 'llama', 'running');
        pids.push(view.pid!);
        expect((await db.ai.engine.findAll())[0]).toMatchObject({ id: 'llama', pid: view.pid });
        // Running: what the engine reports, named from the file.
        expect(view.models).toEqual([
            { ref: 'llama/qwen3-8b', id: 'qwen3-8b', name: 'Qwen3 8B', task: 'chat', state: 'loaded', source: 'engine' },
            { ref: 'llama/gemma', id: 'gemma', name: 'gemma', task: 'chat', state: 'unloaded', source: 'engine' }
        ]);
        expect(await keyOf(model.startEngine('llama'))).toBe('api.engine.alreadyRunning');

        await model.stopEngine('llama');
        view = await engine(model, 'llama');
        expect(view).toMatchObject({ status: 'stopped', pid: null });
        expect(groupAlive(pids[0]!)).toBe(false);
        expect(await db.ai.engine.findAll()).toEqual([]);
        expect(await keyOf(model.stopEngine('llama'))).toBe('api.engine.notRunning');
        expect(await keyOf(model.startEngine('nope'))).toBe('api.engine.notFound');
    });

    it("writes the engine's output to its log, and reads it from an offset", async () => {
        const port = await freePort();
        writeEngines([fake('llama', port)]);
        const model = newModel();
        await model.start();
        await model.startEngine('llama');
        pids.push((await until(model, 'llama', 'running')).pid!);

        const first = await model.log('llama');
        expect(first.text).toContain('[jarvis]');
        expect(first.text).toContain(`fake engine listening on ${port}`);
        expect(first.reset).toBe(false);
        expect(await model.log('llama', first.offset)).toEqual({ text: '', offset: first.offset, reset: false });

        await model.stopEngine('llama');
        const after = await model.log('llama', first.offset);
        expect(after.text).toContain('SIGTERM: stopping');

        // A new start keeps the previous log as llama.1.log and starts over.
        await model.startEngine('llama');
        pids.push((await until(model, 'llama', 'running')).pid!);
        const restarted = await model.log('llama', after.offset);
        expect(restarted.reset).toBe(true);
        expect(fs.readFileSync(path.join(dir, 'logs/engines/llama.1.log'), 'utf8')).toContain('SIGTERM: stopping');
    });

    it('leaves engines running when Jarvis stops, and the next start takes them back', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port)]);
        const first = newModel(false);
        await first.start();
        await first.startEngine('llama');
        const { pid } = await until(first, 'llama', 'running');
        pids.push(pid!);
        await first.stop();
        expect(isSameProcess(pid!, null)).toBe(true);

        const second = newModel(false);
        await second.start();
        const view = await until(second, 'llama', 'running');
        expect(view.pid).toBe(pid);
        expect(view.outdated).toBe(false);
        await second.stopEngine('llama');
        expect(groupAlive(pid!)).toBe(false);
    });

    it('stops the engines when Jarvis stops with stopOnExit', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port)]);
        const model = newModel(true);
        await model.start();
        await model.startEngine('llama');
        const { pid } = await until(model, 'llama', 'running');
        pids.push(pid!);
        await model.stop();
        expect(groupAlive(pid!)).toBe(false);
        expect(await db.ai.engine.findAll()).toEqual([]);
    });

    it('forgets a recorded engine whose process is gone, and stops one no longer in the file', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port)]);
        const first = newModel();
        await first.start();
        await first.startEngine('llama');
        const { pid } = await until(first, 'llama', 'running');
        pids.push(pid!);
        await first.stop();
        await db.ai.engine.upsertOne({ id: 'ghost', pid: 999_999, startTime: '1', spec: 'x', startedAt: new Date() });

        writeEngines([]);
        const second = newModel();
        await second.start();
        expect(groupAlive(pid!)).toBe(false);
        expect(await db.ai.engine.findAll()).toEqual([]);
    });

    it('shows an engine as outdated once the file changes under it, and stops one removed on reload', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port)]);
        const model = newModel();
        await model.start();
        await model.startEngine('llama');
        const { pid } = await until(model, 'llama', 'running');
        pids.push(pid!);

        writeEngines([fake('llama', port, [], { env: { CHANGED: '1' } })]);
        expect(await model.reload()).toEqual([]);
        expect(await engine(model, 'llama')).toMatchObject({ status: 'running', outdated: true });

        // An invalid file keeps the engines as they were.
        fs.writeFileSync(path.join(dir, 'engines.jsonc'), '{ "engines": 3 }');
        expect((await model.reload())[0]).toMatchObject({ path: 'engines', level: 'error' });
        expect((await model.list()).engines.map((item) => item.id)).toEqual(['llama']);

        writeEngines([]);
        expect(await model.reload()).toEqual([]);
        expect(groupAlive(pid!)).toBe(false);
        expect((await model.list()).engines).toEqual([]);
    });

    it('marks an engine that exits on its own as failed', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port, ['--exit-after', '300'])]);
        const model = newModel();
        await model.start();
        await model.startEngine('llama');
        const view = await until(model, 'llama', 'failed');
        expect(view).toMatchObject({ error: 'api.engine.exited', exitCode: 3, pid: null });
        expect(await db.ai.engine.findAll()).toEqual([]);
    });

    it('gives up on an engine that never answers its health check', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port, ['--health-delay', '60000'], { startTimeout: '1s' })]);
        const model = newModel();
        await model.start();
        await model.startEngine('llama');
        expect((await engine(model, 'llama')).status).toBe('starting');
        const view = await until(model, 'llama', 'failed');
        expect(view.error).toBe('api.engine.startTimeout');
    });

    it('kills an engine that ignores SIGTERM, and every process in its group', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port, ['--ignore-term', '--child'])]);
        const model = newModel();
        await model.start();
        await model.startEngine('llama');
        const { pid } = await until(model, 'llama', 'running');
        pids.push(pid!);
        const childPid = Number(/child (\d+)/.exec((await model.log('llama')).text)![1]);
        expect(isSameProcess(childPid, null)).toBe(true);

        await model.stopEngine('llama');
        expect(groupAlive(pid!)).toBe(false);
        expect(isSameProcess(childPid, null)).toBe(false);
        expect((await model.log('llama')).text).toContain('SIGTERM ignored');
    });

    it('shows a stopped engine that answers anyway as running outside Jarvis, with its models', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port, ['--models', 'outside'])]);
        const model = newModel();
        await model.start();
        expect(await engine(model, 'llama')).toMatchObject({ status: 'stopped', elsewhere: false, models: [] });

        // The same engine, started by hand.
        const { spawn } = await import('node:child_process');
        const outside = spawn(process.execPath, [FAKE, '--port', String(port), '--models', 'outside'], { detached: true, stdio: 'ignore' });
        pids.push(outside.pid!);
        const deadline = Date.now() + 8000;
        let view = await engine(model, 'llama');
        while (!view.elsewhere && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 200));
            // The health check is kept 5 s: a new model asks at once.
            const fresh = newModel();
            await fresh.start();
            view = await engine(fresh, 'llama');
        }
        expect(view).toMatchObject({ status: 'stopped', elsewhere: true, models: [{ id: 'outside', source: 'engine' }] });
        expect(await keyOf(model.startEngine('llama'))).toBe('api.engine.portInUse');
    });

    it("won't start an engine whose port is taken, or one with no such command", async () => {
        const port = await freePort();
        // It takes the port, and drops every connection (so closing it never waits on one).
        const blocker = net.createServer((socket) => socket.destroy());
        await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', resolve));
        try {
            writeEngines([fake('llama', port), { ...fake('missing', await freePort()), command: '/no/such/engine' }]);
            const model = newModel();
            await model.start();
            expect(await keyOf(model.startEngine('llama'))).toBe('api.engine.portInUse');
            expect(await keyOf(model.startEngine('missing'))).toBe('api.engine.startFailed');
            expect(await engine(model, 'missing')).toMatchObject({ status: 'failed', error: 'api.engine.startFailed' });
            expect((await model.log('missing')).text).toContain('Could not start');
        } finally {
            await new Promise((resolve) => blocker.close(resolve));
        }
    });

    it('starts the autoStart engines, and only talks to one with no command', async () => {
        const port = await freePort();
        const outside = await freePort();
        writeEngines([fake('llama', port, [], { autoStart: true }), { id: 'lab', name: 'Lab', kind: 'openai', url: `http://127.0.0.1:${outside}` }]);
        const model = newModel();
        await model.start();
        pids.push((await until(model, 'llama', 'running')).pid!);

        expect(await engine(model, 'lab')).toMatchObject({ managed: false, status: 'unreachable', urls: { anthropic: null } });
        expect(await keyOf(model.startEngine('lab'))).toBe('api.engine.unmanaged');
        expect(await keyOf(model.stopEngine('lab'))).toBe('api.engine.unmanaged');
    });
});
