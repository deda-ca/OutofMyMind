import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { EngineModelSetup } from '@jarvis/plugin';
import { BASALT_MODELS } from '../src/models.ts';

// Basalt's models and its JSON file (docs/engine-plugins.md, Basalt), against a copy of a real basalt_config.json (its model
// folder renamed): imported, then written back, gives the same file Basalt read.

const FIXTURE = path.join(import.meta.dirname, 'fixtures/basalt_config.json');
const FOLDER = path.dirname(FIXTURE);

/** A model as the dialog saves it. */
function model(name: string, fields: Partial<EngineModelSetup> = {}): EngineModelSetup {
    return { name, alias: '', model: `/m/${name}.basalt`, mmproj: '', notes: '', enabled: true, params: [], ...fields };
}

const on = (key: string, value = '') => ({ key, value, enabled: true });

describe('Basalt’s import', () => {
    it('reads its file: the models by their alias, their settings as rows, engine as shared, every path absolute', () => {
        const read = BASALT_MODELS.import!(fs.readFileSync(FIXTURE, 'utf8'), FIXTURE);
        expect(read.global).toEqual([on('ple-io', 'ram'), on('vram-reserve-mib', '256'), on('peer-reserve-mib', '256')]);
        expect(read.models).toEqual([
            model('Qwen3.8-Flash-Next', {
                model: '/opt/basalt/models/Qwen3.8-FN-UD-IQ4_XS.basalt',
                params: [
                    on('gpu', '3,2,1'),
                    on('gpu-mode', 'split'),
                    on('kv', 'k8v4'),
                    on('reasoning-effort', 'none'),
                    on('max-context', '262144'),
                    on('parallel', '2'),
                    on('resident-experts'),
                    on('vision', '0'),
                    on('ple-io', 'ram'),
                    on('vram-reserve-mib', '256'),
                    on('peer-reserve-mib', '256')
                ]
            }),
            // No alias: named by its file, and from now on served by that name.
            model('Inkling-2-Mini-NVFP4-MX8', {
                model: path.join(FOLDER, 'models/Inkling-2-Mini-NVFP4-MX8.basalt'),
                params: [on('gpu', '2,3'), on('gpu-mode', 'split'), on('kv', 'fp8'), on('reasoning-effort', 'low'), on('max-context', '262144')]
            })
        ]);
        expect(read.warnings).toEqual([
            'server.port was left out: the engine’s arguments and URL say where it listens',
            'models[1] has no alias: named "Inkling-2-Mini-NVFP4-MX8" here, and served by that name from now on'
        ]);
    });

    it('written back, is the file Basalt read: the same models and settings, an alias for each, without where it listens', () => {
        const original = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { models: Record<string, unknown>[]; engine: unknown };
        const written = JSON.parse(BASALT_MODELS.file(BASALT_MODELS.import!(fs.readFileSync(FIXTURE, 'utf8'), FIXTURE))) as Record<string, unknown>;
        expect(written).toEqual({
            version: 2,
            engine: original.engine,
            models: [{ ...original.models[0] }, { ...original.models[1], model: path.join(FOLDER, 'models/Inkling-2-Mini-NVFP4-MX8.basalt'), alias: 'Inkling-2-Mini-NVFP4-MX8' }]
        });
        // The key order of each entry: model and alias first, then its settings in order.
        expect(Object.keys((written.models as Record<string, unknown>[])[0]!).slice(0, 3)).toEqual(['model', 'alias', 'gpu']);
    });

    it('reads a list as rows, ~/ from home, a file setting from the file’s folder, and refuses what isn’t Basalt’s', () => {
        const file = path.join(os.tmpdir(), 'basalt-x/config.json');
        const text = JSON.stringify({
            version: 2,
            server: { 'model-cache-mib': 65536, host: '0.0.0.0', 'image-dir': 'images' },
            models: [{ model: '~/m/a.basalt', alias: 'A', gpu: [2, 3], grammar: ['one', 'two'], tokenizer: './tok.json', lazy: false }]
        });
        const read = BASALT_MODELS.import!(text, file);
        expect(read.global).toEqual([on('server.model-cache-mib', '65536'), on('server.image-dir', path.join(path.dirname(file), 'images'))]);
        expect(read.models[0]).toMatchObject({
            model: path.join(os.homedir(), 'm/a.basalt'),
            params: [on('gpu', '2,3'), on('grammar', 'one'), on('grammar', 'two'), on('tokenizer', path.join(path.dirname(file), 'tok.json')), on('lazy', 'false')]
        });
        expect(read.warnings).toEqual(['server.host was left out: the engine’s arguments and URL say where it listens']);

        expect(() => BASALT_MODELS.import!('{', file)).toThrow('Not JSON');
        expect(() => BASALT_MODELS.import!(JSON.stringify({ models: [] }), file)).toThrow('version 2 only');
        expect(() => BASALT_MODELS.import!(JSON.stringify({ version: 2, models: [{ alias: 'x' }] }), file)).toThrow('models[0]: "model" names the model file');
        expect(() =>
            BASALT_MODELS.import!(
                JSON.stringify({
                    version: 2,
                    models: [
                        { model: 'a', alias: 'x' },
                        { model: 'b', alias: 'X' }
                    ]
                }),
                file
            )
        ).toThrow('another model is "X"');
        expect(() => BASALT_MODELS.import!(JSON.stringify({ version: 2, models: [{ model: 'a', kv: { x: 1 } }] }), file)).toThrow('models[0].kv: expected');
    });
});

describe('Basalt’s file', () => {
    it('has the models that are On and their settings that are On, typed as Basalt reads them, server. ones in server', () => {
        const text = BASALT_MODELS.file({
            global: [on('server.model-cache-mib', '65536'), { key: '', value: 'Memory', enabled: true, header: true }, on('idle-sleep', '300'), { key: 'kv', value: 'fp8', enabled: false }],
            models: [
                model('Flash', {
                    alias: 'flash',
                    notes: 'not in the file',
                    params: [
                        on('resident-experts'),
                        on('lazy', 'false'),
                        on('vision', 'true'),
                        on('grammar', 'one'),
                        on('grammar', 'two'),
                        on('gpu', '2,3'),
                        on('ratio', '0.5'),
                        { key: 'kv', value: 'int8', enabled: false }
                    ]
                }),
                model('Off', { enabled: false })
            ]
        });
        expect(JSON.parse(text)).toEqual({
            version: 2,
            server: { 'model-cache-mib': 65536 },
            engine: { 'idle-sleep': 300 },
            models: [{ model: '/m/Flash.basalt', alias: 'flash', 'resident-experts': true, lazy: false, vision: true, grammar: ['one', 'two'], gpu: '2,3', ratio: 0.5 }]
        });
        // With nothing shared, no empty blocks; a model with no alias is written with its name as one.
        expect(JSON.parse(BASALT_MODELS.file({ global: [], models: [model('plain')] }))).toEqual({ version: 2, models: [{ model: '/m/plain.basalt', alias: 'plain' }] });
    });

    it('is read with --config, and each model is served by its alias, else its name', () => {
        expect(BASALT_MODELS.args('/d/engines/basalt.json')).toEqual(['--config', '/d/engines/basalt.json']);
        expect(BASALT_MODELS.served!(model('Flash', { alias: 'flash' }))).toBe('flash');
        expect(BASALT_MODELS.served!(model('Flash'))).toBe('Flash');
        expect(BASALT_MODELS).toMatchObject({ extension: 'json', aliases: 'one', fileKeys: ['tokenizer', 'image-dir', 'server.image-dir'] });
    });

    it('refuses what Basalt would refuse, or Jarvis sets', () => {
        expect(
            BASALT_MODELS.check!({
                global: [on('server.port', '1'), on('server.host', 'x'), on('api-key', 'k'), on('version', '3'), on('server.engine-bin', '/x'), on('idle-sleep', '300')],
                models: [model('Flash', { params: [on('server.model-cache-mib', '1'), on('--api_key', 'k'), on('kv', 'fp8')] })]
            })
        ).toEqual([
            'Shared settings: server.port: the engine’s arguments and URL say where it listens',
            'Shared settings: server.host: the engine’s arguments and URL say where it listens',
            'Shared settings: api-key: Basalt takes its key only on the command line (the engine’s arguments, --api-key)',
            'Shared settings: version: Jarvis writes it',
            'Shared settings: server.engine-bin: basalt serve sets it',
            'Flash: server.model-cache-mib: a server setting is shared: put it in Shared settings',
            'Flash: --api_key: Basalt takes its key only on the command line (the engine’s arguments, --api-key)'
        ]);
    });
});
