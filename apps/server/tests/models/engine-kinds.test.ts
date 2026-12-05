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

interface Row {
    key: string;
    value: string;
    enabled: boolean;
    header?: boolean;
}
interface Model {
    name: string;
    alias: string;
    model: string;
    enabled: boolean;
    params: Row[];
}

/** The settings that are On, as JSON: a flag (no value) is true. Hoisted: the registry's mock uses it. */
const { rows } = vi.hoisted(() => ({
    rows: (params: Row[]): Record<string, string | boolean> => Object.fromEntries(params.filter((row) => !row.header && row.enabled).map((row) => [row.key, row.value === '' ? true : row.value]))
}));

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
        engine: {
            kind: 'rock',
            apis: ['openai', 'anthropic'],
            task: 'chat',
            healthPath: '/health',
            preset: { url: 'http://127.0.0.1:5554' },
            // A JSON file as Basalt's: the models that are On, each by its alias (else its name), with its settings that are On.
            models: {
                extension: 'json',
                file: (data: { global: Row[]; models: Model[] }) =>
                    JSON.stringify({
                        engine: rows(data.global),
                        models: data.models.filter((model) => model.enabled).map((model) => ({ alias: model.alias || model.name, model: model.model, ...rows(model.params) }))
                    }),
                args: (file: string) => ['--config', file],
                fileKeys: ['tokenizer'],
                aliases: 'one',
                served: (model: Model) => model.alias || model.name,
                check: (data: { global: Row[] }) => (data.global.some((row) => row.key === 'port') ? ['port: the engine’s arguments set it'] : []),
                import: (text: string, file: string) => {
                    const read = JSON.parse(text) as { models: { alias: string; model: string }[] };
                    return {
                        global: [],
                        models: read.models.map((model) => ({ name: model.alias, alias: '', model: model.model, mmproj: '', notes: `from ${file}`, enabled: true, params: [] })),
                        warnings: ['read for a test']
                    };
                }
            }
        },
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

/** A model as the dialog saves it. */
function setup(name: string, alias: string, fields: Partial<Model> = {}) {
    return { name, alias, model: `${name}.rock`, mmproj: '', notes: '', enabled: true, params: [], ...fields };
}

describe('the models of a plugin’s kind', () => {
    it('are written in its file, read by the engine with its arguments, and listed by the id it serves them by', async () => {
        const port = await freePort();
        const models = path.join(dir, 'models');
        const model = newModel([rock(port, { preset: true, modelDir: models, args: [FAKE, '--port', String(port)] })], ['stone']);
        await model.start();
        const saved = await model.savePreset('rocky', {
            global: [{ key: 'threads', value: '8', enabled: true }],
            models: [
                setup('Granite big', 'granite', {
                    params: [
                        { key: 'tokenizer', value: './tok.json', enabled: true },
                        { key: 'kv', value: 'fp8', enabled: false }
                    ]
                }),
                setup('Granite small', 'granite', { enabled: false }),
                setup('marble', '')
            ]
        });
        expect(saved).toMatchObject({ success: true, restart: false });
        // Its own file and extension, the models that are On, every path absolute (a file setting's ./ from the model's folder).
        expect(JSON.parse(saved.text)).toEqual({
            engine: { threads: '8' },
            models: [
                { alias: 'granite', model: path.join(models, 'Granite big.rock'), tokenizer: path.join(models, 'tok.json') },
                { alias: 'marble', model: path.join(models, 'marble.rock') }
            ]
        });
        expect(fs.readFileSync(path.join(dir, 'engines/rocky.json'), 'utf8')).toBe(saved.text);
        // Every file named that isn't there, Off models' too: a warning, as llama.cpp's.
        expect(saved.warnings.map((warning) => warning.path)).toEqual(['models[0].model', 'models[0].params[0].value', 'models[1].model', 'models[2].model']);

        // Stopped: the models set up, by the id the engine will serve them by, with their own names.
        expect((await view(model)).models.map((item) => [item.ref, item.name, item.enabled, item.loadOnStartup, item.source])).toEqual([
            ['rocky/granite', 'Granite big', true, null, 'file'],
            ['rocky/granite', 'Granite small', false, null, 'file'],
            ['rocky/marble', 'marble', true, null, 'file']
        ]);

        // Started with --config <file> after its own arguments: it serves what the file says, matched to the models set up.
        fs.mkdirSync(models);
        for (const file of ['Granite big.rock', 'marble.rock', 'tok.json']) fs.writeFileSync(path.join(models, file), '');
        await model.startEngine('rocky');
        const running = await until(model, 'running');
        pids.push(running.pid!);
        expect(running.models.map((item) => [item.ref, item.name, item.source])).toEqual([
            ['rocky/granite', 'Granite big', 'engine'],
            ['rocky/granite', 'Granite small', 'file'],
            ['rocky/marble', 'marble', 'engine']
        ]);
        expect(model.problem('rocky/granite')).toBeNull();

        // A change to the file under a running engine: Restart to apply.
        const changed = await model.savePreset('rocky', { global: [], models: [setup('marble', '')] });
        expect(changed.restart).toBe(true);
        expect((await view(model)).outdated).toBe(true);
    });

    it('are refused what the kind refuses: more than one alias, and its own rules', async () => {
        const model = newModel([rock(await freePort(), { preset: true })], ['stone']);
        await model.start();
        expect(await keyOf(model.savePreset('rocky', { global: [], models: [setup('granite', 'a,b')] }))).toBe('api.engine.presetInvalid');
        await expect(model.savePreset('rocky', { global: [{ key: 'port', value: '1', enabled: true }], models: [] })).rejects.toMatchObject({
            params: { name: 'Rocky', reason: 'port: the engine’s arguments set it' }
        });
        // The rules every kind has still hold: an alias that is another On model's.
        await model.savePreset('rocky', { global: [], models: [setup('one', 'same'), setup('two', 'other')] });
        expect(await keyOf(model.setModelEnabled('rocky', 'two', true))).toBeNull();
        // llama.cpp's own: load on startup.
        expect(await keyOf(model.setModelStartup('rocky', 'one', true))).toBe('api.engine.noPreset');
    });

    it('are imported from the engine’s own file, not saved, with what a save would refuse', async () => {
        const model = newModel([rock(await freePort(), { preset: true })], ['stone']);
        await model.start();
        const file = path.join(dir, 'own.json');
        fs.writeFileSync(file, JSON.stringify({ models: [{ alias: 'granite', model: '/m/granite.rock' }] }));
        const read = await model.importPreset('rocky', file);
        expect(read).toEqual({
            global: [],
            models: [{ name: 'granite', alias: '', model: '/m/granite.rock', mmproj: '', notes: `from ${file}`, enabled: true, params: [] }],
            warnings: ['read for a test']
        });
        expect((await model.preset('rocky')).models).toEqual([]);
        expect(await keyOf(model.importPreset('rocky', path.join(dir, 'none.json')))).toBe('api.engine.importFailed');
    });

    it('are held back with the kind: its plugin off refuses them', async () => {
        const model = newModel([rock(await freePort(), { preset: true })], []);
        await model.start();
        expect(await keyOf(model.preset('rocky'))).toBe('api.engine.kindOff');
        expect(await keyOf(model.savePreset('rocky', { global: [], models: [] }))).toBe('api.engine.kindOff');
    });

    it('a kind that reads no file of its own has no import', async () => {
        const model = newModel([{ ...rock(await freePort(), { preset: true }), kind: 'llamacpp' }], []);
        await model.start();
        expect(await keyOf(model.importPreset('rocky', '/x.ini'))).toBe('api.engine.noImport');
    });
});
