import { describe, expect, it } from 'vitest';
import z from 'zod';

import { PluginProvider, definePlugin, type EngineKindDefinition, type PluginDefinition } from '@jarvis/plugin';
import { CORE_KINDS, EngineKinds, ENGINE_KINDS } from '../../src/utility/engine-kinds.ts';
import { pluginsOn } from '../../src/plugins/index.ts';
import { AiSchema } from '../../src/config.ts';

// The engine kinds (docs/engine-plugins.md): the core's, a plugin's, and the rules that keep them apart.

/** A plugin that brings an engine kind, and does nothing else. */
function kindPlugin(id: string, engine: EngineKindDefinition, enabledByDefault = true): PluginDefinition {
    return definePlugin({
        id,
        name: `Plugin ${id}`,
        icon: '🧪',
        description: 'A plugin for tests.',
        enabledByDefault,
        settings: z.object({}).strict(),
        engine,
        create() {
            class Provider extends PluginProvider {
                readonly id = id;
                readonly name = `Plugin ${id}`;
                readonly icon = '🧪';
                readonly description = '';
                readonly instructions = '';
                protected makeTools() {
                    return [];
                }
            }
            return { provider: new Provider() };
        }
    }) as unknown as PluginDefinition;
}

const rock: EngineKindDefinition = { kind: 'rock', apis: ['openai', 'anthropic'], task: 'chat', healthPath: '/health', preset: { url: 'http://127.0.0.1:5554', args: ['--port', '5554'] } };

describe('EngineKinds', () => {
    it('knows the core kinds, with no plugin', () => {
        const kinds = new EngineKinds([]);
        expect(kinds.list().map((kind) => kind.kind)).toEqual(Object.keys(CORE_KINDS));
        expect(kinds.get('llamacpp')).toMatchObject({ apis: ['openai', 'anthropic'], task: 'chat', healthPath: '/health', plugin: null, preset: null });
        expect(kinds.get('audiocpp')).toMatchObject({ task: null, models: null });
        // llama.cpp's models are set up as rows, written as its INI.
        expect(kinds.get('llamacpp')?.models).toMatchObject({ extension: 'ini', aliases: 'many' });
        expect(kinds.get('llamacpp')?.models?.args('/d/llama.ini')).toEqual(['--models-preset', '/d/llama.ini']);
    });

    it('adds a plugin’s kind after the core’s, with its plugin and preset', () => {
        const kinds = new EngineKinds([kindPlugin('stone', rock)]);
        expect(kinds.list().at(-1)).toEqual({
            kind: 'rock',
            apis: ['openai', 'anthropic'],
            task: 'chat',
            healthPath: '/health',
            plugin: { id: 'stone', name: 'Plugin stone' },
            preset: { url: 'http://127.0.0.1:5554', args: ['--port', '5554'] },
            models: null
        });
        expect(kinds.has('rock')).toBe(true);
    });

    it('refuses a kind the core has, one another plugin brings, and one badly named', () => {
        expect(() => new EngineKinds([kindPlugin('stone', { ...rock, kind: 'openai' })])).toThrow('"openai", which is the core’s');
        expect(() => new EngineKinds([kindPlugin('stone', rock), kindPlugin('pebble', rock)])).toThrow('which the plugin "stone" brings');
        expect(() => new EngineKinds([kindPlugin('stone', { ...rock, kind: 'Rock!' })])).toThrow('a kind is a slug');
    });

    it('takes an unknown kind as plain OpenAI', () => {
        expect(new EngineKinds([]).info('nope')).toEqual(new EngineKinds([]).info('openai'));
    });
});

describe('the kind in the ai settings', () => {
    it('accepts the core kinds and refuses one Jarvis doesn’t know', () => {
        for (const kind of ENGINE_KINDS.list()) expect(AiSchema.safeParse({ engines: [{ id: 'one', name: 'One', kind: kind.kind, url: 'http://127.0.0.1:5000' }] }).success).toBe(true);
        const refused = AiSchema.safeParse({ engines: [{ id: 'one', name: 'One', kind: 'nope', url: 'http://127.0.0.1:5000' }] });
        expect(refused.success).toBe(false);
        expect(refused.error?.issues[0]).toMatchObject({ path: ['engines', 0, 'kind'], message: expect.stringContaining('No engine kind "nope": one of openai') });
    });
});

describe('pluginsOn', () => {
    it('is the plugins their settings turn on, else on by default', () => {
        const plugins = [kindPlugin('stone', rock), kindPlugin('pebble', { ...rock, kind: 'pebble' }, false), kindPlugin('sand', { ...rock, kind: 'sand' })];
        expect([...pluginsOn({ sand: { enabled: false } }, plugins)]).toEqual(['stone']);
        expect([...pluginsOn({ pebble: { enabled: true } }, plugins)]).toEqual(['stone', 'pebble', 'sand']);
    });
});
