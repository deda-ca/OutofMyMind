import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Database } from '../../src/db/index.ts';
import { EngineModel } from '../../src/models/engine.ts';
import { createLogger } from '../../src/utility/index.ts';
import { AiSchema } from '../../src/config.ts';

// A Basalt engine with its models set up on AI → Engines (docs/engine-plugins.md, Basalt), through the real registry: its
// own basalt_config.json imported, saved as is, and written as the file Basalt is started with. Nothing is started, and its
// URL is a port nothing listens on (9, discard), so a real Basalt running on this machine isn't asked for its models.

const FIXTURE = path.join(import.meta.dirname, '../../../../plugins/basalt/tests/fixtures/basalt_config.json');

let dir: string;
let db: Database;
let model: EngineModel;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-basalt-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    const { stopOnExit: _stopOnExit, ...ai } = AiSchema.parse({
        engines: [{ id: 'basalt', name: 'Basalt', kind: 'basalt', url: 'http://127.0.0.1:9', command: '/opt/basalt/run.sh', args: ['--port', '9'], preset: true }]
    });
    model = new EngineModel({ config: { ...ai, stopOnExit: false, logDir: path.join(dir, 'logs'), presetDir: path.join(dir, 'engines') }, db, logger: createLogger({ console: false }) });
    await model.applyPlugins(new Set(['basalt']));
    await model.start();
});

afterEach(async () => {
    await model.stop();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('a Basalt engine’s models', () => {
    it('imports its basalt_config.json with only Basalt’s own warnings, and saves it as Basalt’s JSON', async () => {
        const read = await model.importPreset('basalt', FIXTURE);
        // Nothing a save would refuse: only what the import left out or named.
        expect(read.warnings).toEqual([
            'server.port was left out: the engine’s arguments and URL say where it listens',
            'models[1] has no alias: named "Inkling-2-Mini-NVFP4-MX8" here, and served by that name from now on'
        ]);
        const saved = await model.savePreset('basalt', { global: read.global, models: read.models });
        expect(JSON.parse(saved.text)).toMatchObject({ version: 2, models: [{ alias: 'Qwen3.8-Flash-Next' }, { alias: 'Inkling-2-Mini-NVFP4-MX8' }] });
        expect(fs.readFileSync(path.join(dir, 'engines/basalt.json'), 'utf8')).toBe(saved.text);

        // Listed by the alias Basalt serves them by, before it runs.
        const view = (await model.list()).engines[0]!;
        expect(view.models.map((item) => [item.ref, item.name, item.loadOnStartup])).toEqual([
            ['basalt/Qwen3.8-Flash-Next', 'Qwen3.8-Flash-Next', null],
            ['basalt/Inkling-2-Mini-NVFP4-MX8', 'Inkling-2-Mini-NVFP4-MX8', null]
        ]);
    });

    it('refuses a save Basalt would refuse', async () => {
        await expect(model.savePreset('basalt', { global: [{ key: 'server.port', value: '1', enabled: true }], models: [] })).rejects.toMatchObject({
            key: 'api.engine.presetInvalid',
            params: { reason: 'Shared settings: server.port: the engine’s arguments and URL say where it listens' }
        });
    });
});
