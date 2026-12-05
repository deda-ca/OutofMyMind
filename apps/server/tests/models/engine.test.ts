import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LedgerDB } from '@jarvis/ledger-db';
import { Database } from '../../src/db/index.ts';
import { COLLECTIONS, Presets } from '../../src/db/collections.ts';
import { EngineModel, type ChatOptions } from '../../src/models/engine.ts';
import { DebugModel, type DebugEvent } from '../../src/models/debug.ts';
import { AppError, createLogger, groupAlive, isSameProcess } from '../../src/utility/index.ts';
import { AiSchema } from '../../src/config.ts';
import { VoiceWaitSchema, type EngineView } from '../../src/types/index.ts';

// The engine model against real processes: the fake engine (tests/fixtures/fake-engine.ts), started by a real Node.
// Each test cleans up every process it started, even when it fails.

const FAKE = path.join(import.meta.dirname, '../fixtures/fake-engine.ts');

let dir: string;
let db: Database;
let models: EngineModel[];
/** Every process group a test started, killed afterwards whatever happened. */
let pids: number[];

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-engine-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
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

/** The `ai` settings this test has set; null: none. */
let written: Record<string, unknown> | null = null;

/** Sets the `ai` settings: these engines and the rest of the section. A model takes them with `applySettings(readAi())`. */
function writeEngines(engines: unknown[], extra: Record<string, unknown> = {}): void {
    written = { ...extra, engines };
}

/** The `ai` settings as the settings model gives them. */
const readAi = () => {
    const { stopOnExit: _stopOnExit, ...ai } = AiSchema.parse(written ?? {});
    return ai;
};

/** An engine model on this test's folder, built as the server builds it: from the settings as they are. `stopOnExit` off by default, as in development. */
function newModel(stopOnExit = false, options: { chatIdleMs?: number; debug?: DebugModel } = {}): EngineModel {
    const ai = readAi();
    const model = new EngineModel({
        config: {
            defaultModel: ai.defaultModel,
            voice: ai.voice,
            engines: ai.engines,
            thinkingBudgets: ai.thinkingBudgets,
            stopOnExit,
            logDir: path.join(dir, 'logs/engines'),
            presetDir: path.join(dir, 'engines')
        },
        db,
        logger: createLogger({ console: false }),
        stopGraceMs: 500,
        ...options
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
    it('has no engines when the config has none', async () => {
        const model = newModel();
        await model.start();
        expect(await model.list()).toMatchObject({ issues: [], defaultModel: null, engines: [] });
    });

    it('starts an engine, lists its models, and stops it', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port, ['--models', 'qwen3-8b,gemma', '--loaded', 'qwen3-8b'])], { defaultModel: 'llama/qwen3-8b' });
        const model = newModel();
        await model.start();

        // Stopped: it has told us nothing yet, so no models.
        let view = await engine(model, 'llama');
        expect(view).toMatchObject({ status: 'stopped', managed: true, pid: null, outdated: false, urls: { openai: `http://127.0.0.1:${port}/v1`, anthropic: `http://127.0.0.1:${port}` } });
        expect(view.models).toEqual([]);

        await model.startEngine('llama');
        view = await until(model, 'llama', 'running');
        pids.push(view.pid!);
        expect((await db.ai.engine.findAll())[0]).toMatchObject({ id: 'llama', pid: view.pid });
        // Running: what the engine reports.
        expect(view.models).toEqual([
            { ref: 'llama/qwen3-8b', id: 'qwen3-8b', name: 'qwen3-8b', aliases: [], task: 'chat', state: 'loaded', source: 'engine', enabled: null, loadOnStartup: null, listens: false, effort: null },
            { ref: 'llama/gemma', id: 'gemma', name: 'gemma', aliases: [], task: 'chat', state: 'unloaded', source: 'engine', enabled: null, loadOnStartup: null, listens: false, effort: null }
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

    it('forgets a recorded engine whose process is gone, and leaves one that is not in the settings running, until it is back in them', async () => {
        const port = await freePort();
        writeEngines([fake('llama', port)]);
        const first = newModel();
        await first.start();
        await first.startEngine('llama');
        const { pid } = await until(first, 'llama', 'running');
        pids.push(pid!);
        await first.stop();
        await db.ai.engine.upsertOne({ id: 'ghost', pid: 999_999, startTime: '1', spec: 'x', startedAt: new Date() });

        // Not in the settings (a file that moved, a typo): the engine keeps running, with its record, and the ghost is forgotten.
        writeEngines([]);
        const second = newModel();
        await second.start();
        expect((await second.list()).engines).toEqual([]);
        expect(groupAlive(pid!)).toBe(true);
        expect((await db.ai.engine.findAll()).map((run) => run.id)).toEqual(['llama']);

        // Back in the settings: taken back.
        writeEngines([fake('llama', port)]);
        const third = newModel();
        await third.start();
        expect((await until(third, 'llama', 'running')).pid).toBe(pid);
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
        expect(await model.applySettings(readAi())).toEqual([]);
        expect(await engine(model, 'llama')).toMatchObject({ status: 'running', outdated: true });

        writeEngines([]);
        expect(await model.applySettings(readAi())).toEqual([]);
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

    describe('an engine turned off (enabled: false)', () => {
        /** Every piece of a reply, or the key it failed with. */
        async function replyKey(model: EngineModel, ref: string): Promise<string | null> {
            return keyOf(
                (async () => {
                    for await (const _piece of model.chat(ref, [{ role: 'user', content: 'Hi' }], new AbortController().signal)) {
                        // Read to the end.
                    }
                })()
            );
        }

        it('is never started, not by autoStart nor by Start; its models answer with api.engine.disabled; the gateway has none of it', async () => {
            const port = await freePort();
            const lab = await freePort();
            writeEngines([fake('llama', port, ['--models', 'qwen'], { autoStart: true, enabled: false }), { id: 'lab', name: 'Lab', kind: 'openai', url: `http://127.0.0.1:${lab}`, enabled: false }], {
                defaultModel: 'llama/qwen',
                voice: { tts: 'lab/tts' }
            });
            const model = newModel();
            await model.start();
            const list = await model.list();
            expect(list.engines.map((item) => [item.id, item.enabled, item.status])).toEqual([
                ['llama', false, 'stopped'],
                ['lab', false, 'stopped']
            ]);
            // The default and the voice name engines that are off: said, not changed.
            expect(list.defaultModel).toBe('llama/qwen');
            expect(list.issues.map((issue) => issue.path)).toEqual(['ai.defaultModel', 'ai.voice.tts']);
            expect(await db.ai.engine.findAll()).toEqual([]);

            expect(await keyOf(model.startEngine('llama'))).toBe('api.engine.disabled');
            expect(await keyOf(model.startEngine('lab'))).toBe('api.engine.disabled');
            expect(await replyKey(model, 'llama/qwen')).toBe('api.engine.disabled');
            expect(await replyKey(model, 'lab/gpt')).toBe('api.engine.disabled');
            expect(await keyOf(model.speak('Hi.', new AbortController().signal))).toBe('api.engine.disabled');
            expect(() => model.listen('lab/asr', { delta: () => undefined, done: () => undefined } as never)).toThrow(AppError);
            expect(model.gatewayTarget('llama')).toBeNull();
            expect(model.gatewayEngines()).toEqual([]);
        });

        it('is stopped when turned off while it runs, and is not started when turned back on', async () => {
            const port = await freePort();
            writeEngines([fake('llama', port, [], { autoStart: true })]);
            const model = newModel();
            await model.start();
            const { pid } = await until(model, 'llama', 'running');
            pids.push(pid!);

            writeEngines([fake('llama', port, [], { autoStart: true, enabled: false })]);
            expect(await model.applySettings(readAi())).toEqual([]);
            expect(groupAlive(pid!)).toBe(false);
            expect(await engine(model, 'llama')).toMatchObject({ enabled: false, status: 'stopped', pid: null });
            expect(await db.ai.engine.findAll()).toEqual([]);

            // On again: it waits for Start, autoStart or not (that is for when Jarvis starts).
            writeEngines([fake('llama', port, [], { autoStart: true })]);
            expect(await model.applySettings(readAi())).toEqual([]);
            expect(await engine(model, 'llama')).toMatchObject({ enabled: true, status: 'stopped' });
            await model.startEngine('llama');
            pids.push((await until(model, 'llama', 'running')).pid!);
        });

        it('is stopped at start-up when found running from before, not taken back', async () => {
            const port = await freePort();
            writeEngines([fake('llama', port)]);
            const first = newModel(false);
            await first.start();
            await first.startEngine('llama');
            const { pid } = await until(first, 'llama', 'running');
            pids.push(pid!);
            await first.stop();
            expect(groupAlive(pid!)).toBe(true);

            writeEngines([fake('llama', port, [], { enabled: false })]);
            const second = newModel(false);
            await second.start();
            expect(groupAlive(pid!)).toBe(false);
            expect(await engine(second, 'llama')).toMatchObject({ enabled: false, status: 'stopped', pid: null });
            expect(await db.ai.engine.findAll()).toEqual([]);
        });
    });

    it('follows a preset change undone through the database (docs/undo.md): the preset read again, its INI written again', async () => {
        writeEngines([fake('llama', await freePort(), [], { preset: true })]);
        const model = newModel();
        await model.start();
        const qwen = { name: 'Qwen', alias: '', model: FAKE, mmproj: '', notes: '', enabled: true, params: [{ key: 'ctx-size', value: '8192', enabled: true }] };
        await model.savePreset('llama', { global: [], models: [qwen] });
        const before = fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8');
        await model.savePreset('llama', { global: [], models: [{ ...qwen, params: [{ key: 'ctx-size', value: '4096', enabled: true }] }] });
        expect(fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8')).toContain('4096');
        const [record] = await db.change.list({ collection: 'ai.preset', limit: 1 });
        await db.change.undo(record!.id);
        expect((await model.preset('llama')).models[0]!.params).toEqual(qwen.params);
        expect(fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8')).toBe(before);
    });

    it("saves a llama.cpp preset, writes its INI, lists its models, starts with it, and flags a running engine's change", async () => {
        const port = await freePort();
        writeEngines([fake('llama', port, ['--models', 'Qwen3.6'], { preset: true }), fake('plain', await freePort())]);
        const model = newModel();
        await model.start();

        expect(await model.preset('llama')).toMatchObject({ engine: 'llama', file: path.join(dir, 'engines/llama.ini'), global: [], models: [], updatedAt: null });
        expect(await keyOf(model.preset('plain'))).toBe('api.engine.noPreset');

        // The name is the model's identity and the INI section; the alias is another name for clients.
        const qwen = {
            name: 'Qwen3.6',
            alias: 'fast',
            model: FAKE,
            mmproj: '/no/such/mmproj.gguf',
            notes: '',
            enabled: true,
            params: [
                { key: '', value: 'Context', enabled: true, header: true },
                { key: 'ctx-size', value: '8192', enabled: true }
            ]
        };
        const saved = await model.savePreset('llama', { global: [], models: [qwen, { ...qwen, name: 'Off', alias: '', enabled: false }] });
        expect(saved).toMatchObject({
            success: true,
            restart: false,
            warnings: [
                { path: 'models[0].mmproj', level: 'warning' },
                { path: 'models[1].mmproj', level: 'warning' }
            ]
        });
        expect(fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8')).toBe(saved.text);
        expect(saved.text).toContain('[Qwen3.6]\nmodel = ' + FAKE);
        expect(saved.text).toContain('alias = fast\n## Context\nctx-size = 8192');
        expect(saved.text).not.toContain('[Off]');
        // The header, and its place among the settings, survive the database.
        expect((await db.ai.preset.findOne('llama'))?.models[0]?.params.find((param) => param.header)).toEqual({ key: '', value: 'Context', enabled: true, header: true });
        // The projector saved in its own field reads back as the first ordinary setting.
        const stored = (await db.ai.preset.findOne('llama'))?.models[0];
        expect(stored?.mmproj).toBe('');
        expect(stored?.params[0]).toEqual({ key: 'mmproj', value: '/no/such/mmproj.gguf', enabled: true });
        expect((await db.ai.preset.findOne('llama'))?.models).toHaveLength(2);
        // Stopped: every model of the preset, with its alias, and whether it is on. The one that is off is listed too, to turn it on.
        expect((await engine(model, 'llama')).models).toEqual([
            { ref: 'llama/Qwen3.6', id: 'Qwen3.6', name: 'Qwen3.6', aliases: ['fast'], task: 'chat', state: null, source: 'file', enabled: true, loadOnStartup: false, listens: false, effort: null },
            { ref: 'llama/Off', id: 'Off', name: 'Off', aliases: [], task: 'chat', state: null, source: 'file', enabled: false, loadOnStartup: false, listens: false, effort: null }
        ]);

        // A file of a model that is On is missing: it isn't started, and the error names the file.
        const refused = await model.startEngine('llama').catch((error: unknown) => error as AppError);
        expect(refused).toMatchObject({ key: 'api.engine.missingFiles', params: { name: 'Fake llama', files: 'Qwen3.6: /no/such/mmproj.gguf' } });
        expect(await engine(model, 'llama')).toMatchObject({ status: 'stopped' });
        // A missing file of a model that is Off doesn't stop it (nor of a setting that is Off: see the helpers' tests).
        qwen.mmproj = FAKE;
        await model.savePreset('llama', { global: [], models: [qwen, { ...qwen, name: 'Off', alias: '', mmproj: '/no/such/mmproj.gguf', enabled: false }] });

        await model.startEngine('llama');
        const view = await until(model, 'llama', 'running');
        pids.push(view.pid!);
        expect(fs.readFileSync(path.join(dir, `logs/engines/llama.log`), 'utf8')).toContain(`--models-preset ${path.join(dir, 'engines/llama.ini')}`);
        expect(view.outdated).toBe(false);
        // Running: the router's state for the model that is on; none for the one that is off (the router never sees it).
        expect((await engine(model, 'llama')).models.map((item) => [item.id, item.state, item.source, item.enabled])).toEqual([
            ['Qwen3.6', null, 'engine', true],
            ['Off', null, 'file', false]
        ]);

        // A header and a note are comments: llama.cpp reads the same, so nothing to restart.
        const commented = await model.savePreset('llama', { global: [], models: [{ ...qwen, notes: 'A note', params: [{ key: '', value: 'Group', enabled: true, header: true }, ...qwen.params] }] });
        expect(commented.restart).toBe(false);
        expect(fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8')).toContain('## Group');
        expect(await engine(model, 'llama')).toMatchObject({ status: 'running', outdated: false });
        // Switching a setting off does change what it reads.
        const off = await model.savePreset('llama', { global: [], models: [{ ...qwen, params: qwen.params.map((param) => (param.key === 'ctx-size' ? { ...param, enabled: false } : param)) }] });
        expect(off.restart).toBe(true);
        await model.savePreset('llama', { global: [], models: [qwen] });
        expect(await engine(model, 'llama')).toMatchObject({ outdated: false });

        const changed = await model.savePreset('llama', { global: [{ key: 'jinja', value: '', enabled: true }], models: [qwen] });
        expect(changed.restart).toBe(true);
        expect(await engine(model, 'llama')).toMatchObject({ status: 'running', outdated: true });

        // A new model reads the saved preset back.
        const again = newModel();
        await again.start();
        expect((await again.preset('llama')).global).toEqual([{ key: 'jinja', value: '', enabled: true }]);
    });

    it('writes relative paths absolute: a model file from modelDir, a ./ setting from the model file’s folder', async () => {
        const models = path.join(dir, 'models');
        fs.mkdirSync(path.join(models, 'Qwen'), { recursive: true });
        for (const file of ['Qwen/q.gguf', 'Qwen/mmproj.gguf']) fs.writeFileSync(path.join(models, file), '');
        writeEngines([fake('llama', await freePort(), [], { preset: true, modelDir: models })]);
        const model = newModel();
        await model.start();
        const qwen = { name: 'Qwen', alias: '', model: 'Qwen/q.gguf', mmproj: '', notes: '', enabled: true, params: [{ key: 'mmproj', value: './mmproj.gguf', enabled: true }] };
        const saved = await model.savePreset('llama', {
            global: [],
            models: [qwen, { ...qwen, name: 'Gone', model: 'Gone/g.gguf', params: [{ key: 'model-draft', value: './d.gguf', enabled: true }] }]
        });
        expect(saved.text).toContain(`model = ${path.join(models, 'Qwen/q.gguf')}\nmmproj = ${path.join(models, 'Qwen/mmproj.gguf')}`);
        expect(saved.warnings.map((warning) => [warning.path, warning.message])).toEqual([
            ['models[1].model', `No such file: ${path.join(models, 'Gone/g.gguf')}`],
            ['models[1].params[0].value', `No such file: ${path.join(models, 'Gone/d.gguf')}`]
        ]);
        // The preset keeps them as typed, and says where they start from.
        expect(await model.preset('llama')).toMatchObject({ modelDir: models, models: [{ model: 'Qwen/q.gguf', params: [{ value: './mmproj.gguf' }] }, { model: 'Gone/g.gguf' }] });
    });

    it('turns a preset model’s load-on-startup on and off by name', async () => {
        writeEngines([fake('llama', await freePort(), [], { preset: true })]);
        const model = newModel();
        await model.start();
        await model.savePreset('llama', {
            global: [],
            models: [{ name: 'Qwen', alias: '', model: FAKE, mmproj: '', notes: '', enabled: true, params: [{ key: 'ctx-size', value: '8192', enabled: true }] }]
        });
        const startup = async () => (await engine(model, 'llama')).models.map((item) => item.loadOnStartup);

        expect(await startup()).toEqual([false]);
        expect(await model.setModelStartup('llama', 'Qwen', true)).toEqual({ success: true, restart: false });
        expect(await startup()).toEqual([true]);
        expect(fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8')).toContain('ctx-size = 8192\nload-on-startup = true\n');
        await model.setModelStartup('llama', 'Qwen', false);
        expect(await startup()).toEqual([false]);
        // Off is the same row, commented out.
        expect(fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8')).toContain('; load-on-startup = true\n');
        expect(await keyOf(model.setModelStartup('llama', 'nope', true))).toBe('api.engine.modelNotFound');
    });

    it('turns a preset model on and off by name, with the same alias rules as a save', async () => {
        writeEngines([fake('llama', await freePort(), [], { preset: true })]);
        const model = newModel();
        await model.start();
        const variant = (name: string, enabled: boolean) => ({ name, alias: 'Qwen', model: FAKE, mmproj: '', notes: '', enabled, params: [] });
        await model.savePreset('llama', { global: [], models: [variant('Qwen-a', true), variant('Qwen-b', false)] });
        const enabled = async () => (await model.preset('llama')).models.map((item) => [item.name, item.enabled]);

        // Variants of one model share an alias; only one can be on.
        expect(await keyOf(model.setModelEnabled('llama', 'Qwen-b', true))).toBe('api.engine.presetInvalid');
        expect(await enabled()).toEqual([
            ['Qwen-a', true],
            ['Qwen-b', false]
        ]);
        expect(await model.setModelEnabled('llama', 'Qwen-a', false)).toEqual({ success: true, restart: false });
        expect(await model.setModelEnabled('llama', 'Qwen-b', true)).toEqual({ success: true, restart: false });
        expect(await enabled()).toEqual([
            ['Qwen-a', false],
            ['Qwen-b', true]
        ]);
        expect(fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8')).toContain('[Qwen-b]');
        expect(fs.readFileSync(path.join(dir, 'engines/llama.ini'), 'utf8')).not.toContain('[Qwen-a]');
        expect(await keyOf(model.setModelEnabled('llama', 'nope', true))).toBe('api.engine.modelNotFound');
    });

    it('reads a preset saved before names and aliases were separate: the old alias is the name', async () => {
        writeEngines([fake('llama', await freePort(), [], { preset: true })]);
        await db.ai.preset.replaceOne({
            engine: 'llama',
            global: [],
            updatedAt: new Date(),
            models: [{ name: 'X', alias: '', model: FAKE, mmproj: '', notes: '', enabled: true, params: [] }]
        });
        // As an older Jarvis kept it: no `name`. Set through the ledger, as a hand fix would be.
        await db.disconnect();
        const ledger = await LedgerDB.open({ storage: path.join(dir, 'db.json'), collections: COLLECTIONS, checkIdTime: false });
        const [stored] = await ledger.collection(Presets).ids();
        await ledger.collection(Presets).updateOne(stored!, { models: [{ alias: 'Legacy', model: FAKE, mmproj: '', notes: '', enabled: true, params: [] }] });
        await ledger.close();
        db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
        await db.connect();

        const model = newModel();
        await model.start();
        expect((await model.preset('llama')).models.map((item) => [item.name, item.alias])).toEqual([['Legacy', '']]);
        expect((await model.preset('llama')).text).toContain('[Legacy]');
    });
    it('saves audio.cpp models, writes their JSON, starts with --config, lists the models, and reads an old config file', async () => {
        const port = await freePort();
        const models = path.join(dir, 'models');
        fs.mkdirSync(models);
        fs.writeFileSync(path.join(models, 'asr.gguf'), '');
        writeEngines([fake('audio', port, ['--models', 'Qwen3-ASR'], { kind: 'audiocpp', preset: true, modelDir: models }), fake('llama', await freePort(), [], { preset: true })]);
        const model = newModel();
        await model.start();

        expect(await model.audioPreset('audio')).toMatchObject({ engine: 'audio', file: path.join(dir, 'engines/audio.json'), modelDir: models, global: [], models: [], updatedAt: null });
        // Each kind has its own: an audio.cpp engine has no llama.cpp preset and the other way round.
        expect(await keyOf(model.preset('audio'))).toBe('api.engine.noPreset');
        expect(await keyOf(model.audioPreset('llama'))).toBe('api.engine.noPreset');

        const asr = {
            name: 'Qwen3-ASR',
            path: 'asr.gguf',
            family: 'qwen3_asr',
            task: 'asr',
            mode: 'streaming' as const,
            notes: 'Ears',
            enabled: true,
            params: [{ key: 'lazy', value: '', enabled: true }],
            extras: ''
        };
        const tts = { ...asr, name: 'Qwen3-TTS', path: 'tts.gguf', family: 'qwen3_tts', task: 'tts', notes: '' };
        const saved = await model.saveAudioPreset('audio', { global: [{ key: 'threads', value: '8', enabled: true }], extras: '', models: [asr, tts] });
        expect(saved.restart).toBe(false);
        // The relative file is written absolute, and the one that isn't there is a warning.
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'engines/audio.json'), 'utf8'))).toEqual({
            threads: 8,
            models: [
                { id: 'Qwen3-ASR', family: 'qwen3_asr', path: path.join(models, 'asr.gguf'), task: 'asr', mode: 'streaming', lazy: true },
                { id: 'Qwen3-TTS', family: 'qwen3_tts', path: path.join(models, 'tts.gguf'), task: 'tts', mode: 'streaming', lazy: true }
            ]
        });
        expect(saved.warnings).toEqual([{ path: 'models[1].path', message: `No such file: ${path.join(models, 'tts.gguf')}`, level: 'warning' }]);
        // Stopped: the models of the file, with what they do and whether they are on.
        expect((await engine(model, 'audio')).models.map((item) => [item.id, item.task, item.enabled, item.source])).toEqual([
            ['Qwen3-ASR', 'stt', true, 'file'],
            ['Qwen3-TTS', 'tts', true, 'file']
        ]);

        // It won't start while a model that is on has no file, and says which.
        expect(await keyOf(model.startEngine('audio'))).toBe('api.engine.missingFiles');
        await model.setModelEnabled('audio', 'Qwen3-TTS', false);
        expect((await model.audioPreset('audio')).models.map((item) => [item.name, item.enabled])).toEqual([
            ['Qwen3-ASR', true],
            ['Qwen3-TTS', false]
        ]);
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'engines/audio.json'), 'utf8')).models).toHaveLength(1);
        expect(await keyOf(model.setModelEnabled('audio', 'Nope', true))).toBe('api.engine.modelNotFound');

        await model.startEngine('audio');
        const view = await until(model, 'audio', 'running');
        pids.push(view.pid!);
        expect(fs.readFileSync(path.join(dir, 'logs/engines/audio.log'), 'utf8')).toContain(`--config ${path.join(dir, 'engines/audio.json')}`);
        expect(view.outdated).toBe(false);
        // Running: what it reports for the model that is on.
        expect((await engine(model, 'audio')).models.map((item) => [item.id, item.source, item.enabled])).toEqual([
            ['Qwen3-ASR', 'engine', true],
            ['Qwen3-TTS', 'file', false]
        ]);
        // A note is not in the file: nothing to restart. A setting is.
        expect(
            (
                await model.saveAudioPreset('audio', {
                    global: [{ key: 'threads', value: '8', enabled: true }],
                    extras: '',
                    models: [
                        { ...asr, notes: 'Other' },
                        { ...tts, enabled: false }
                    ]
                })
            ).restart
        ).toBe(false);
        expect((await model.saveAudioPreset('audio', { global: [{ key: 'threads', value: '9', enabled: true }], extras: '', models: [asr, { ...tts, enabled: false }] })).restart).toBe(true);
        expect(await engine(model, 'audio')).toMatchObject({ status: 'running', outdated: true });

        // A new model reads the saved models back.
        const again = newModel();
        await again.start();
        expect((await again.audioPreset('audio')).models.map((item) => item.name)).toEqual(['Qwen3-ASR', 'Qwen3-TTS']);

        // Importing reads a file and saves nothing; host and port stay off.
        const old = path.join(dir, 'old.json');
        fs.writeFileSync(old, JSON.stringify({ host: '0.0.0.0', port: 5455, voice_dir: 'voices', models: [{ id: 'Breeze', family: 'breeze_tts', path: '/b.gguf', task: ['tts', 'clon'] }] }));
        const imported = await again.importAudio('audio', old);
        expect(imported.global).toEqual([
            { key: 'host', value: '0.0.0.0', enabled: false },
            { key: 'port', value: '5455', enabled: false },
            { key: 'voice_dir', value: 'voices', enabled: true }
        ]);
        expect(imported.models.map((item) => [item.name, item.task])).toEqual([['Breeze', 'tts']]);
        expect(imported.warnings).toHaveLength(2);
        expect((await again.audioPreset('audio')).models).toHaveLength(2);
        expect(await keyOf(again.importAudio('audio', path.join(dir, 'missing.json')))).toBe('api.engine.importFailed');
        fs.writeFileSync(old, '[]');
        expect(await keyOf(again.importAudio('audio', old))).toBe('api.engine.importFailed');
    });

    describe('chat', () => {
        /** Every piece of a reply: the text joined, and the stats. */
        async function collect(model: EngineModel, ref: string, signal = new AbortController().signal) {
            let text = '';
            const deltas: string[] = [];
            let stats: unknown = null;
            for await (const piece of model.chat(ref, [{ role: 'user', content: 'Hi' }], signal)) {
                if ('text' in piece) {
                    deltas.push(piece.text);
                    text += piece.text;
                } else if ('stats' in piece) stats = piece.stats;
            }
            return { text, deltas, stats };
        }

        async function running(options: string[] = [], modelOptions: { chatIdleMs?: number; debug?: DebugModel } = {}) {
            const port = await freePort();
            writeEngines([fake('llama', port, options)], { defaultModel: 'llama/fake-model' });
            const model = newModel(false, modelOptions);
            await model.start();
            await model.startEngine('llama');
            pids.push((await until(model, 'llama', 'running')).pid!);
            return model;
        }

        it("streams a reply word by word, then the engine's counts and the context size", async () => {
            const model = await running(['--reply', 'One two three.', '--ctx', '32768']);
            expect(model.defaultModel()).toBe('llama/fake-model');
            const reply = await collect(model, 'llama/fake-model');
            expect(reply.deltas).toEqual(['One ', 'two ', 'three.']);
            expect(reply.stats).toEqual({ inputTokens: 20, outputTokens: 3, tokensPerSecond: 42.5, contextSize: 32768 });
            expect((await model.log('llama')).text).toContain('chat fake-model: 1 messages');
        });

        it('shows a Debug page listening the request as sent and the raw answer, and costs nothing with none', async () => {
            const debug = new DebugModel({ logger: createLogger({ console: false }) });
            const model = await running(['--reply', 'One two.'], { debug });
            const events: DebugEvent[] = [];
            await collect(model, 'llama/fake-model');
            const stop = debug.listen(
                (event) => events.push(event),
                () => {}
            )!;
            expect((await collect(model, 'llama/fake-model')).text).toBe('One two.');
            stop();
            await collect(model, 'llama/fake-model');
            expect(events.map((event) => event.type)).toEqual(['request', 'response']);
            const [request, response] = events as [Extract<DebugEvent, { type: 'request' }>, Extract<DebugEvent, { type: 'response' }>];
            expect(request.request).toMatchObject({
                engine: 'Fake llama',
                model: 'fake-model',
                method: 'POST',
                body: { model: 'fake-model', messages: [{ role: 'user', content: 'Hi' }], stream: true }
            });
            expect(request.request.url).toMatch(/\/v1\/chat\/completions$/);
            expect(response.response).toMatchObject({ id: request.request.id, status: 200, ended: 'done', error: null, truncated: false });
            expect(response.response.raw).toContain('data: [DONE]');
            expect(response.response.raw).toContain('"content":"One "');
            expect(response.response.firstByteMs).not.toBeNull();
        });

        /** The `tuning` lines the fake engine printed: the effort and temperature fields of each request, in order. */
        async function tunings(model: EngineModel): Promise<unknown[]> {
            const lines = (await model.log('llama')).text.split('\n').filter((line) => line.startsWith('tuning '));
            return lines.map((line) => JSON.parse(line.slice('tuning '.length)));
        }

        async function ask(model: EngineModel, options: ChatOptions): Promise<void> {
            for await (const piece of model.chat('llama/fake-model', [{ role: 'user', content: 'Hi' }], new AbortController().signal, options)) void piece;
        }

        it('asks a model without effort levels to think or not, with the budgets of the config file, and sends the temperature', async () => {
            const port = await freePort();
            writeEngines([fake('llama', port)], { thinkingBudgets: { low: 100, medium: 200, message: '' } });
            const model = newModel();
            await model.start();
            await model.startEngine('llama');
            pids.push((await until(model, 'llama', 'running')).pid!);
            await ask(model, {});
            await ask(model, { effort: 'off', temperature: 0 });
            await ask(model, { effort: 'low' });
            await ask(model, { effort: 'high', temperature: 1.5 });
            await ask(model, { effort: 'max' });
            expect(await tunings(model)).toEqual([
                { chat_template_kwargs: { enable_thinking: false }, temperature: 0 },
                { chat_template_kwargs: { enable_thinking: true }, thinking_budget_tokens: 100 },
                // High keeps its default; the message is off.
                { chat_template_kwargs: { enable_thinking: true }, thinking_budget_tokens: 16384, temperature: 1.5 },
                { chat_template_kwargs: { enable_thinking: true } }
            ]);
        });

        it("asks a model with effort levels for the nearest it lists, and says 'none' for off", async () => {
            const model = await running(['--effort-levels', 'low,medium,high']);
            await ask(model, { effort: 'off' });
            await ask(model, { effort: 'medium' });
            await ask(model, { effort: 'max' });
            expect(await tunings(model)).toEqual([{ reasoning_effort: 'none' }, { reasoning_effort: 'medium' }, { reasoning_effort: 'high' }]);
        });

        it('gives the counts without a speed when the engine has no timings', async () => {
            const model = await running(['--reply', 'Hi.', '--no-timings']);
            expect((await collect(model, 'llama/fake-model')).stats).toEqual({ inputTokens: 20, outputTokens: 1, contextSize: 8192 });
        });

        it('says why there is no reply: no engine, not running, an unknown model, nothing reachable', async () => {
            const port = await freePort();
            writeEngines([fake('llama', port), { id: 'lab', name: 'Lab', kind: 'openai', url: `http://127.0.0.1:${await freePort()}` }]);
            const model = newModel();
            await model.start();
            expect(await keyOf(collect(model, 'nope/x'))).toBe('api.engine.notFound');
            expect(await keyOf(collect(model, 'llama/fake-model'))).toBe('api.engine.notRunning');
            expect(await keyOf(collect(model, 'lab/x'))).toBe('api.engine.unreachable');

            await model.startEngine('llama');
            pids.push((await until(model, 'llama', 'running')).pid!);
            try {
                await collect(model, 'llama/missing');
                expect.unreachable();
            } catch (error) {
                expect(error).toBeInstanceOf(AppError);
                expect((error as AppError).key).toBe('api.engine.replyFailed');
                expect((error as AppError).params).toEqual({ name: 'Fake llama', reason: 'model not found' });
            }
        });

        it('says the GPU is out of memory from the log, and names the other engines running', async () => {
            const [port, other] = [await freePort(), await freePort()];
            writeEngines([fake('llama', port), fake('basalt', other)]);
            const model = newModel();
            await model.start();
            await model.startEngine('llama');
            pids.push((await until(model, 'llama', 'running')).pid!);
            const alone = await collect(model, 'llama/oom').catch((error: unknown) => error as AppError);
            expect(alone).toMatchObject({ key: 'api.engine.outOfMemory', params: { name: 'Fake llama', model: 'oom', reason: 'model name=oom failed to load' } });

            await model.startEngine('basalt');
            pids.push((await until(model, 'basalt', 'running')).pid!);
            const shared = await collect(model, 'llama/oom').catch((error: unknown) => error as AppError);
            expect(shared).toMatchObject({ key: 'api.engine.outOfMemoryShared', params: { name: 'Fake llama', model: 'oom', others: 'Fake basalt' } });
        });

        it("ends quietly when stopped, and cancels the engine's request", async () => {
            const model = await running(['--reply', 'a b c d e f g h', '--chat-delay', '100']);
            const controller = new AbortController();
            const deltas: string[] = [];
            for await (const piece of model.chat('llama/fake-model', [{ role: 'user', content: 'Hi' }], controller.signal)) {
                if ('text' in piece) deltas.push(piece.text);
                if (deltas.length === 2) controller.abort();
            }
            expect(deltas).toEqual(['a ', 'b ']);
            const deadline = Date.now() + 3000;
            while (!(await model.log('llama')).text.includes('chat cancelled') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
            expect((await model.log('llama')).text).toContain('chat cancelled');
        });

        it('speaks a sentence with the voice settings, as PCM', async () => {
            const port = await freePort();
            writeEngines([fake('audio', port, ['--need-voice'])], { voice: { tts: 'audio/tts', ttsOptions: { language: 'en', voice: 'jarvis' } } });
            const model = newModel();
            await model.start();
            expect(model.voice()).toEqual({ stt: null, tts: 'audio/tts' });
            await model.startEngine('audio');
            pids.push((await until(model, 'audio', 'running')).pid!);
            const audio = await model.speak('Hello.', new AbortController().signal);
            expect(audio).toMatchObject({ rate: 24000, channels: 1 });
            expect(audio.pcm.length).toBe(12);
            expect(audio.pcm.readInt16LE(0)).toBe(6);
            expect((await model.log('audio')).text).toContain('speech jarvis: Hello.');
            expect((await model.list()).voice).toEqual({ stt: null, tts: 'audio/tts' });
        });

        it('speaks with another model and a voice from the library, sent inline', async () => {
            const port = await freePort();
            writeEngines([fake('audio', port, ['--need-voice'])], { voice: { tts: 'audio/none', ttsOptions: { voice: 'jarvis' } } });
            const model = newModel();
            await model.start();
            await model.startEngine('audio');
            pids.push((await until(model, 'audio', 'running')).pid!);
            await model.speak('Hello.', new AbortController().signal, { model: 'audio/tts', voice: { name: 'zoe', wav: Buffer.from('RIFF1234'), transcript: 'I am Zoe.' } });
            // The fake is a llama.cpp engine: the voice goes as speaker_ref_b64.
            expect((await model.log('audio')).text).toContain('speech spk(8):I am Zoe.: Hello.');
        });

        it('says why it cannot speak: no voice model, or the engine refused', async () => {
            const port = await freePort();
            writeEngines([fake('audio', port, ['--need-voice'])], { voice: { tts: 'audio/tts' } });
            const model = newModel();
            await model.start();
            expect(await keyOf(model.speak('Hi.', new AbortController().signal))).toBe('api.engine.notRunning');
            await model.startEngine('audio');
            pids.push((await until(model, 'audio', 'running')).pid!);
            try {
                await model.speak('Hi.', new AbortController().signal);
                expect.unreachable();
            } catch (error) {
                expect((error as AppError).key).toBe('api.engine.speechFailed');
                expect((error as AppError).params).toEqual({ name: 'Fake audio', reason: 'Qwen3 base TTS requires voice clone reference audio' });
            }

            writeEngines([]);
            const none = newModel();
            await none.start();
            expect(await keyOf(none.speak('Hi.', new AbortController().signal))).toBe('api.engine.noVoice');
        });

        it('gives up on an engine that goes quiet', async () => {
            const model = await running(['--reply', 'a b', '--chat-delay', '1000'], { chatIdleMs: 200 });
            expect(await keyOf(collect(model, 'llama/fake-model'))).toBe('api.engine.noAnswer');
        });
    });
});
