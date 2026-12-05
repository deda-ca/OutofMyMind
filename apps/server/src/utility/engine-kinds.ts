import type { EngineKindDefinition, EngineModelsDefinition, PluginDefinition } from '@jarvis/plugin';
import { PRESET_PATH_KEYS, presetEffective, presetIni } from '@jarvis/shared';

import { PLUGINS } from '../plugins/registry.ts';

// The engine kinds (docs/engine-plugins.md): the core's, and those the plugins bring. A kind says what to expect from an
// engine: the dialects it serves, what its models are for, its health check. Jarvis never builds arguments from it.

/** What a kind says about an engine. */
export interface EngineKindInfo {
    /** The dialects it serves, unless the engine's `apis` says otherwise. */
    apis: readonly ('openai' | 'anthropic')[];
    /** What its models are for, unless the engine reports it: chat engines chat; audio.cpp's models each say. */
    task: 'chat' | 'stt' | 'tts' | null;
    /** What answers 200 once it is up. */
    healthPath: string;
}

/** A kind, and the plugin that brings it (null: the core's). */
export interface EngineKindEntry extends EngineKindInfo {
    kind: string;
    plugin: { id: string; name: string } | null;
    /** What the Add engine form fills in for it; the core's kinds have theirs in the client for now. */
    preset: EngineKindDefinition['preset'] | null;
    /** How its models, set up on AI → Engines → Models, become its file; null when they can't be (audio.cpp's are its own). */
    models: EngineModelsDefinition | null;
}

/**
 * llama.cpp's router preset (docs/engines.md, llama.cpp models): an INI, read with `--models-preset`. Its comments (the
 * notes, the headers, the settings that are Off) aren't what llama.cpp reads, so changing them asks for no restart.
 */
export const LLAMA_MODELS: EngineModelsDefinition = {
    extension: 'ini',
    file: (models) => presetIni(models),
    args: (file) => ['--models-preset', file],
    effective: (text) => presetEffective(text),
    fileKeys: [...PRESET_PATH_KEYS],
    aliases: 'many'
};

/** The kinds in the core: they need no plugin. */
export const CORE_KINDS: Readonly<Record<string, EngineKindInfo>> = {
    openai: { apis: ['openai'], task: 'chat', healthPath: '/v1/models' },
    llamacpp: { apis: ['openai', 'anthropic'], task: 'chat', healthPath: '/health' },
    audiocpp: { apis: ['openai'], task: null, healthPath: '/health' },
    anthropic: { apis: ['anthropic'], task: 'chat', healthPath: '/v1/models' }
};

/** A kind's name: what `kind` may be in an engine's settings. */
export const ENGINE_KIND_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/** The kinds Jarvis knows: the core's and its plugins'. */
export class EngineKinds {
    private readonly kinds = new Map<string, EngineKindEntry>();

    /** Throws when a plugin's kind is badly named, or taken by the core or another plugin: two engines can't share a kind. */
    constructor(plugins: readonly PluginDefinition[] = PLUGINS) {
        for (const [kind, info] of Object.entries(CORE_KINDS)) this.kinds.set(kind, { kind, ...info, plugin: null, preset: null, models: kind === 'llamacpp' ? LLAMA_MODELS : null });
        for (const plugin of plugins) {
            const definition = plugin.engine;
            if (!definition) continue;
            if (!ENGINE_KIND_PATTERN.test(definition.kind)) throw new Error(`The plugin "${plugin.id}" brings the engine kind "${definition.kind}": a kind is a slug (a-z, 0-9, -)`);
            const taken = this.kinds.get(definition.kind);
            if (taken) throw new Error(`The plugin "${plugin.id}" brings the engine kind "${definition.kind}", which ${taken.plugin ? `the plugin "${taken.plugin.id}" brings` : 'is the core’s'}`);
            this.kinds.set(definition.kind, {
                kind: definition.kind,
                apis: [...definition.apis],
                task: definition.task,
                healthPath: definition.healthPath,
                plugin: { id: plugin.id, name: plugin.name },
                preset: { url: definition.preset.url, ...(definition.preset.args ? { args: [...definition.preset.args] } : {}) },
                models: definition.models ?? null
            });
        }
    }

    /** The kind, or undefined for one Jarvis doesn't know. */
    public get(kind: string): EngineKindEntry | undefined {
        return this.kinds.get(kind);
    }

    public has(kind: string): boolean {
        return this.kinds.has(kind);
    }

    /** Every kind: the core's first, then the plugins', in the registry's order. */
    public list(): EngineKindEntry[] {
        return [...this.kinds.values()];
    }

    /** What a kind says; an unknown one (never in valid settings) is taken as plain OpenAI. */
    public info(kind: string): EngineKindInfo {
        return this.kinds.get(kind) ?? this.kinds.get('openai')!;
    }
}

/** The kinds of this Jarvis: the core's and the registry's plugins'. */
export const ENGINE_KINDS = new EngineKinds();

/** What a kind says about its engines (`ENGINE_KINDS.info`). */
export function kindInfo(kind: string): EngineKindInfo {
    return ENGINE_KINDS.info(kind);
}
