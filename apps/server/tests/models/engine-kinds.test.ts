import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Database } from '../../src/db/index.ts';
import { EngineModel } from '../../src/models/engine.ts';
import { AppError, createLogger, groupAlive } from '../../src/utility/index.ts';
import { AiSchema } from '../../src/config.ts';
import type { EngineView } from '../../src/types/index.ts';

// An engine whose kind a plugin brings (docs/engine-plugins.md), against the fake engine: used only while its plugin is on.
// The registry is this test's: one plugin, `stone`, bringing the kind `rock`.

vi.mock('../../src/plugins/registry.ts', async () => {
    const { definePlugin } = await import('@jarvis/plugin');
    const { default: z } = await import('zod');
    const stone = definePlugin({
        id: 'stone',
        name: 'Stone',
        icon: '🪨',
        description: 'Brings the rock kind.',
        enabledByDefault: true,
        settings: z.object({}).strict(),
        engine: { kind: 'rock', apis: ['openai', 'anthropic'], task: 'chat', healthPath: '/health', preset: { url: 'http://127.0.0.1:5554' } },
        create: () => {
            throw new Error('not started in these tests');
        }
    });
    return { PLUGINS: [stone], PLUGIN_IDS: ['stone'] };
});

const FAKE = path.join(import.meta.dirname, '../fixtures/fake-engine.ts');

let dir: string;
let db: Database;
let models: EngineModel[];
let pids: number[];

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-engine-kinds-'));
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

async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

/** An engine model with these engines (checked as the settings are), and the plugins on. */
function newModel(engines: unknown[], on: string[]): EngineModel {
    const { stopOnExit: _stopOnExit, ...ai } = AiSchema.parse({ engines });
    const model = new EngineModel({
        config: { ...ai, stopOnExit: false, logDir: path.join(dir, 'logs/engines'), presetDir: path.join(dir, 'engines') },
        db,
        logger: createLogger({ console: false }),
        stopGraceMs: 500
    });
    void model.applyPlugins(new Set(on));
    models.push(model);
    return model;
}

/** A `rock` engine on the fake engine, started by Jarvis. */
function rock(port: number, fields: Record<string, unknown> = {}) {
    return { id: 'rocky', name: 'Rocky', kind: 'rock', url: `http://127.0.0.1:${port}`, command: process.execPath, args: [FAKE, '--port', String(port), '--models', 'granite'], ...fields };
}

async function view(model: EngineModel): Promise<EngineView> {
    return (await model.list()).engines.find((item) => item.id === 'rocky')!;
}

async function until(model: EngineModel, ...statuses: string[]): Promise<EngineView> {
    const deadline = Date.now() + 8000;
    for (;;) {
        const seen = await view(model);
        if (statuses.includes(seen.status)) return seen;
        if (Date.now() > deadline) throw new Error(`rocky is ${seen.status}, not ${statuses.join(' or ')}`);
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

describe('an engine of a plugin’s kind', () => {
    it('is accepted by the settings while the plugin is in the registry', () => {
        expect(AiSchema.safeParse({ engines: [rock(5554)] }).success).toBe(true);
        expect(AiSchema.safeParse({ engines: [{ ...rock(5554), kind: 'marble' }] }).success).toBe(false);
    });

    it('runs while its plugin is on, as any engine', async () => {
        const model = newModel([rock(await freePort())], ['stone']);
        await model.start();
        expect(await view(model)).toMatchObject({ kind: 'rock', plugin: { id: 'stone', name: 'Stone', on: true }, status: 'stopped' });

        await model.startEngine('rocky');
        const running = await until(model, 'running');
        pids.push(running.pid!);
        expect(running.models.map((item) => item.ref)).toEqual(['rocky/granite']);
        expect(model.problem('rocky/granite')).toBeNull();
        expect(model.gatewayTarget('rocky')).not.toBeNull();
    });

    it('is held back while its plugin is off: not started, not chosen, not on the gateway', async () => {
        const model = newModel([rock(await freePort(), { autoStart: true })], []);
        await model.start();
        expect(await view(model)).toMatchObject({ plugin: { id: 'stone', name: 'Stone', on: false }, status: 'stopped', enabled: true });
        expect(await keyOf(model.startEngine('rocky'))).toBe('api.engine.kindOff');
        expect(model.problem('rocky/granite')).toMatchObject({ key: 'api.engine.kindOff', params: { name: 'Rocky', plugin: 'Stone' } });
        expect(model.gatewayTarget('rocky')).toBeNull();
        // Turned off as well: that is said first.
        const off = newModel([rock(await freePort(), { enabled: false })], []);
        await off.start();
        expect(await keyOf(off.startEngine('rocky'))).toBe('api.engine.disabled');
    });

    it('is stopped when its plugin is turned off, and can start again once it is on', async () => {
        const model = newModel([rock(await freePort())], ['stone']);
        await model.start();
        await model.startEngine('rocky');
        const pid = (await until(model, 'running')).pid!;
        pids.push(pid);

        await model.applyPlugins(new Set());
        expect(await view(model)).toMatchObject({ status: 'stopped', pid: null, plugin: { on: false } });
        expect(groupAlive(pid)).toBe(false);

        await model.applyPlugins(new Set(['stone']));
        await model.startEngine('rocky');
        pids.push((await until(model, 'running')).pid!);
    });

    it('a core kind needs no plugin', async () => {
        const model = newModel([{ ...rock(await freePort()), kind: 'llamacpp' }], []);
        await model.start();
        expect(await view(model)).toMatchObject({ plugin: null });
        await model.startEngine('rocky');
        pids.push((await until(model, 'running')).pid!);
    });
});
