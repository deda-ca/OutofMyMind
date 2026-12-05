import z from 'zod';
import { PRESET_FIELD_KEYS, aliasList } from '@jarvis/shared';
import { IsoDate } from './common.ts';
import { parseDuration } from '../utility/duration.ts';
import { ENGINE_KINDS, ENGINE_KIND_PATTERN } from '../utility/engine-kinds.ts';

// The AI engines (docs/engines.md): the engines in the `ai` section of the config file, what Jarvis records about the
// engines it started (in the database), and what the Engines screen sees. Every config field carries its description as
// metadata: the Configuration page draws its form from it (docs/config-editor.md).

/**
 * What an engine is, which says what to expect from it beyond plain OpenAI: one of the core's kinds or a plugin's
 * (docs/engine-plugins.md). A plugin's is known while the plugin is in the registry, on or off.
 */
export const EngineKindSchema = z
    .string()
    .regex(ENGINE_KIND_PATTERN, 'Expected a kind: lower-case letters, digits and -')
    .refine((kind) => ENGINE_KINDS.has(kind), {
        error: (issue) =>
            `No engine kind "${String(issue.input)}": one of ${ENGINE_KINDS.list()
                .map((kind) => kind.kind)
                .join(', ')}`
    });
export type EngineKind = z.infer<typeof EngineKindSchema>;

/** The API dialects an engine serves. */
export const EngineApiSchema = z.enum(['openai', 'anthropic']);
export type EngineApi = z.infer<typeof EngineApiSchema>;

/** What a model is for: chat, speech-to-text (Jarvis's ears) or text-to-speech (its voice). */
export const ModelTaskSchema = z.enum(['chat', 'stt', 'tts']);
export type ModelTask = z.infer<typeof ModelTaskSchema>;

/** An engine id: a slug. It starts every model reference (`<engine>/<model>`) and the gateway's paths, so no `/`. */
export const EngineIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Expected a slug: lower-case letters, digits and -, up to 40, e.g. "llama"');

/** A model reference: `<engine id>/<model id>`. The model id may hold `/` too; the text is split at the first one. */
export const ModelRefSchema = z
    .string()
    .trim()
    .max(240)
    .regex(/^[a-z0-9][a-z0-9-]{0,39}\/.+$/, 'Expected "<engine>/<model>", e.g. "llama/qwen3-8b"');

/**
 * How hard a model thinks before it answers (docs/effort-and-sampling.md): one scale for every model, which the server
 * turns into what each one understands.
 */
export const EFFORTS = ['off', 'low', 'medium', 'high', 'max'] as const;
export const EffortSchema = z.enum(EFFORTS);
export type Effort = z.infer<typeof EffortSchema>;

/** A temperature: how free the model is with its words, 0 (steady) to 2 (inventive). */
export const TemperatureSchema = z.number().min(0).max(2);

/** A boolean: a JSON boolean, or a string such as "true" or "no" (from a ${NAME} reference). */
const Bool = z.union([z.boolean(), z.stringbool()]).meta({ kind: 'bool' });

/** A duration as text (`'5min'`), in milliseconds. */
const Duration = z
    .string()
    .trim()
    .refine((value) => {
        try {
            return parseDuration(value) > 0;
        } catch {
            return false;
        }
    }, 'Expected a duration above zero, e.g. "90s" or "5min"')
    .transform((value) => parseDuration(value));

/** A duration as text (`'4s'`), in milliseconds, where 0 means off. */
const OffDuration = z
    .string()
    .trim()
    .refine((value) => {
        try {
            return parseDuration(value) >= 0;
        } catch {
            return false;
        }
    }, 'Expected a duration, e.g. "4s", or 0 for off')
    .transform((value) => parseDuration(value));

/** When the waiting lines are said for one kind of wait (docs/voices.md, Waiting lines): three stages from its start, then again. */
function waitStages(defaults: { first: string; second: string; third: string; every: string }, what: string) {
    const stage = (value: string, description: string) => OffDuration.default(parseDuration(value)).meta({ kind: 'duration', default: value, description });
    return z
        .object({
            first: stage(defaults.first, `The first line, this long after ${what} ("One moment."). 0: none.`),
            second: stage(defaults.second, `The second, "taking longer than I expected". 0: none.`),
            third: stage(defaults.third, `The third, "please bear with me". 0: none.`),
            every: stage(defaults.every, 'After the third, a "still working" line this often. 0: none.')
        })
        .strict()
        .refine((stages) => {
            const set = [stages.first, stages.second, stages.third].filter((value) => value > 0);
            return set.every((value, index) => index === 0 || value > set[index - 1]!);
        }, 'The stages must come one after another: first, then second, then third');
}

/** The waiting lines' times (docs/voices.md, Waiting lines): while the model thinks, and while a tool runs. */
export const VoiceWaitSchema = z
    .object({
        thinking: waitStages({ first: '4s', second: '8s', third: '15s', every: '20s' }, 'a request is sent, or a tool has finished, while the model thinks').prefault({}).meta({
            description: 'While the model thinks: from when the request is sent, or a tool finishes.'
        }),
        tool: waitStages({ first: '2s', second: '6s', third: '10s', every: '20s' }, 'a tool starts').prefault({}).meta({
            description: 'While a tool runs: from when it starts. Its lines name it ("The Schedule is taking longer than I expected").'
        })
    })
    .strict();

export type VoiceWait = z.infer<typeof VoiceWaitSchema>;

/** One engine in the `ai.engines` list. */
export const EngineEntrySchema = z
    .object({
        id: EngineIdSchema.meta({
            kind: 'text',
            description: 'A slug that names it: it starts every model reference (llama/qwen3-8b) and its gateway path (/llama/v1). Lower-case letters, digits and -.',
            example: 'llama'
        }),
        name: z.string().trim().min(1).max(80).meta({ kind: 'text', description: 'The name shown for it.', example: 'llama.cpp' }),
        kind: EngineKindSchema.meta({
            description:
                'What it is, which says what to expect from it: llamacpp, audiocpp, openai (anything else that serves the OpenAI API, a cloud service included), anthropic (Anthropic’s Messages API), or a kind a plugin brings (basalt, with the Basalt plugin on).',
            example: 'llamacpp'
        }),
        url: z
            .url({ protocol: /^https?$/ })
            .max(500)
            .transform((value) => value.replace(/\/+$/, ''))
            .meta({ kind: 'text', description: 'Its base URL, without /v1: where Jarvis reaches it. A port in its arguments should match.', example: 'http://127.0.0.1:5550' }),
        command: z.string().trim().min(1).max(1000).optional().meta({
            kind: 'text',
            description: 'The program that starts it (a path, or a name on PATH). Without one, Jarvis never starts or stops it: it only talks to it.',
            example: '/opt/llama.cpp/build/bin/llama-server'
        }),
        args: z
            .array(z.string().max(4000))
            .max(200)
            .default([])
            .meta({
                kind: 'json',
                description: 'Its arguments as a JSON list, one per item, passed exactly as written (no shell, no quoting). ${NAME} is replaced from .env.',
                example: ['--port', '5550']
            }),
        cwd: z.string().trim().min(1).max(1000).optional().meta({ kind: 'text', description: "The folder it runs in. Default: the command's folder.", example: '/opt/llama.cpp' }),
        modelDir: z
            .string()
            .trim()
            .min(1)
            .max(1000)
            .refine((value) => value.startsWith('/'), 'Expected an absolute path, starting with /')
            .optional()
            .meta({
                kind: 'text',
                description:
                    "llama.cpp preset: the folder its models are in. A model file given without a leading / starts from here (Qwen/qwen3-8b.gguf), and a file setting starting ./ starts from the model file's folder (mmproj = ./mmproj.gguf). Default: the folder it runs in.",
                example: '/home/me/models'
            }),
        env: z
            .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Expected an environment variable name'), z.string().max(10_000))
            .default({})
            .meta({ kind: 'json', description: "Environment variables added to Jarvis's for it, as a JSON object.", example: { CUDA_VISIBLE_DEVICES: '0,1' } }),
        apiKey: z.string().min(1).max(1000).optional().meta({
            kind: 'text',
            description:
                'The key Jarvis sends it. Keep the secret in .env and refer to it: "${LLAMA_API_KEY}". An engine only asks for one if its own arguments say so (llama.cpp: --api-key). A key typed on AI → Engines goes in the Vault instead (vaultKey).',
            example: '${LLAMA_API_KEY}'
        }),
        vaultKey: EngineIdSchema.optional().meta({
            kind: 'text',
            description: 'Written by AI → Engines: the name of its API key in the Vault (its id). The key itself is never in this file. With it, apiKey is ignored.',
            example: 'claude'
        }),
        apis: z
            .array(EngineApiSchema)
            .min(1)
            .optional()
            .meta({
                kind: 'strings',
                description: 'The API dialects it serves (openai, anthropic). Default: what its kind serves. Only changes which URLs are shown.',
                example: ['openai', 'anthropic']
            }),
        enabled: Bool.default(true).meta({
            description: 'On. false turns it off without deleting it: it is never started (a running one is stopped), its models can’t be chosen, and the gateway doesn’t offer it. Its settings stay.'
        }),
        gateway: Bool.default(true).meta({ description: 'Offer it through the gateway (one entry point by path). false hides it from there.' }),
        preset: Bool.default(false).meta({
            description:
                "llama.cpp and audio.cpp only: its models are set up on AI → Engines → Models, and Jarvis writes the file it reads (llama.cpp's router INI, started with --models-preset; audio.cpp's JSON, started with --config). Needs a command."
        }),
        autoStart: Bool.default(false).meta({ description: 'Start it whenever Jarvis starts, including after Restart server. Off: it waits for Start.' }),
        startTimeout: Duration.default(parseDuration('5min')).meta({
            kind: 'duration',
            default: '5min',
            description: 'How long to wait for it to answer its health check before giving up and stopping it. Large models load slowly.'
        })
    })
    .strict();

export type EngineEntry = z.infer<typeof EngineEntrySchema>;

/** Which models Jarvis listens and speaks with. */
export const VoiceSettingsSchema = z
    .object({
        stt: ModelRefSchema.optional().meta({ kind: 'text', description: 'The speech-to-text model: engine/model.', example: 'audio/Qwen3-ASR' }),
        tts: ModelRefSchema.optional().meta({ kind: 'text', description: 'The text-to-speech model: engine/model.', example: 'audio/Qwen3-TTS' }),
        ttsOptions: z
            .record(z.string(), z.unknown())
            .default({})
            .meta({ kind: 'json', description: 'Added as is to every speech request: language, an instruction, a voice preset, a reference voice.', example: { language: 'en' } }),
        sttOptions: z
            .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
            .default({})
            .meta({
                kind: 'json',
                description: 'Added to every live transcription on audio.cpp (as query parameters): language, and a prompt with names and words to expect.',
                example: { language: 'English' }
            }),
        wait: VoiceWaitSchema.prefault({}).meta({
            description:
                'What Jarvis says while a spoken reply hasn’t started: lines that grow more sorry the longer it waits, and name the tool it waits on (docs/voices.md, Waiting lines). Applied on save.'
        })
    })
    .strict();

export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;

/** The rules across the `ai` settings: engine ids are unique, and a preset needs an engine whose kind sets up models, with a command. */
export function checkAiRules(ai: { engines: EngineEntry[] }, context: z.RefinementCtx): void {
    const seen = new Set<string>();
    ai.engines.forEach((engine, index) => {
        if (seen.has(engine.id)) context.addIssue({ code: 'custom', path: ['engines', index, 'id'], message: `Another engine is "${engine.id}" already` });
        seen.add(engine.id);
        if (engine.preset && engine.kind !== 'audiocpp' && !ENGINE_KINDS.get(engine.kind)?.models)
            context.addIssue({
                code: 'custom',
                path: ['engines', index, 'preset'],
                message: 'Only an engine whose kind sets up models has a preset: llamacpp, audiocpp, or a plugin’s kind that does'
            });
        if (engine.preset && !engine.command) context.addIssue({ code: 'custom', path: ['engines', index, 'preset'], message: 'A preset needs a command: Jarvis passes it when it starts the engine' });
    });
}

/** A problem with the engine settings, by path in the config file (`ai.engines[0].url`). Same shape as the config editor's. */
export interface EngineFileIssue {
    path: string;
    message: string;
    level: 'error' | 'warning';
}

/**
 * An engine Jarvis started, recorded in the database so a later Jarvis (after a restart or a crash) can take it back.
 * `startTime` is the process's start time (`/proc/<pid>/stat`), so a reused PID is never taken for the engine.
 */
export const EngineRunSchema = z.object({
    id: EngineIdSchema,
    pid: z.int().positive(),
    startTime: z.string().max(40).nullable(),
    /** A hash of the command, arguments, working folder and environment it was started with. */
    spec: z.string().max(128),
    startedAt: IsoDate
});

export type EngineRun = z.infer<typeof EngineRunSchema>;

/** Where an engine is in its life. */
export type EngineStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' | 'unreachable';

/** A model on an engine, as the screen and the pickers see it. */
export interface EngineModelInfo {
    /** `<engine>/<model>`. */
    ref: string;
    id: string;
    name: string;
    /** The other names the engine answers to (llama.cpp's `alias`); empty for none. */
    aliases: string[];
    /** Declared in the config, reported by the engine, or the kind's default; null when unknown. */
    task: ModelTask | null;
    /** What the engine says about it (llama.cpp's router, Basalt, audio.cpp); null when it doesn't. */
    state: 'loaded' | 'loading' | 'unloaded' | 'failed' | null;
    /** `engine`: reported by the running engine. `file`: from the config, or from the preset while the engine isn't running it. */
    source: 'engine' | 'file';
    /** A preset model (llama.cpp or audio.cpp): whether it is in the file (on) or kept out of it (off). Null for any other model. */
    enabled: boolean | null;
    /** A llama.cpp preset model: whether the router loads it when it starts (`load-on-startup`). Null for any other model. */
    loadOnStartup: boolean | null;
    /**
     * Whether it can be dictated to (docs/dictation.md): audio.cpp's speech-to-text model in `streaming` mode, a llama.cpp
     * model with audio input (it may still turn out not to stream), or another engine's `stt` model.
     */
    listens: boolean;
    /** A llama.cpp preset model's default effort (docs/effort-and-sampling.md); null for none, and for any other model. */
    effort: Effort | null;
}

/** The base URLs a client uses: OpenAI (`…/v1`) and, when the engine serves it, Anthropic. */
export interface EngineUrls {
    openai: string;
    anthropic: string | null;
}

/**
 * How an engine's API key is kept: in the Vault (`vault`), named there but not in it (`missing`), in the config file
 * (`config`: `apiKey`, as a `${NAME}` from .env or written out), or none.
 */
export type EngineKeyState = 'vault' | 'missing' | 'config' | 'none';

/** One engine, as the Engines screen sees it. */
export interface EngineView {
    id: string;
    name: string;
    kind: EngineKind;
    /** A cloud engine (docs/engines.md, Cloud engines): the provider it sends your messages to; null for one on this machine or the local network. */
    cloud: string | null;
    /** How its API key is kept; never the key. */
    key: EngineKeyState;
    /** Has a command: Jarvis starts and stops it. */
    managed: boolean;
    /** On (`enabled` in its settings). Off: never started, its models can't be chosen, not on the gateway. */
    enabled: boolean;
    /**
     * The plugin its kind needs (docs/engine-plugins.md), and whether it is on; null for a kind of the core's. Its plugin
     * off: held back as an engine turned off is, and its card says to turn the plugin on.
     */
    plugin: { id: string; name: string; on: boolean } | null;
    autoStart: boolean;
    /** llama.cpp and audio.cpp: its models are set up on AI → Engines (a file Jarvis writes). */
    preset: boolean;
    status: EngineStatus;
    /** Stopped as far as Jarvis knows, but its URL answers: a copy started outside Jarvis (Start would find the port taken). */
    elsewhere: boolean;
    /** Running with a command, arguments, environment or preset the config no longer has: restart to apply. */
    outdated: boolean;
    pid: number | null;
    startedAt: Date | null;
    /** Why it failed: an i18n key (`api.engine.*`). */
    error: string | null;
    exitCode: number | null;
    /** The base URLs: through the gateway when it is on, else the engine's own. */
    urls: EngineUrls;
    /** The engine's own base URLs. */
    directUrls: EngineUrls;
    models: EngineModelInfo[];
}

/** An engine kind, as the Add engine form sees it (`GET /ai/engine/kinds`, docs/engine-plugins.md). */
export interface EngineKindView {
    kind: string;
    /** The plugin that brings it, and whether it is on; null for a kind of the core's. */
    plugin: { id: string; name: string; on: boolean } | null;
    apis: EngineApi[];
    /** What the form fills in for it (a plugin's kind); null for the core's, whose presets are the client's. */
    preset: { url: string; args: string[] } | null;
    /** Its models can be set up on AI → Engines → Models, as rows (llama.cpp's, a plugin's kind that says how) or audio.cpp's own. */
    models: boolean;
    /** Its Models dialog can import the engine's own file. */
    import: boolean;
}

/** The gateway while it listens (docs/engines.md, The gateway). */
export interface GatewayView {
    /** Its base URL: an engine's is this with `/<engine id>` after it. */
    url: string;
    /** Open to the local network, not only this machine. */
    network: boolean;
    /** A client must send one of the keys in `ai.gateway.keys`. */
    keyRequired: boolean;
}

/** `GET /ai/engine`: the config file the engines are in, their problems, and every engine. */
export interface EngineListView {
    issues: EngineFileIssue[];
    defaultModel: string | null;
    /** The speech models (`ai.voice`): null when not set. */
    voice: { stt: string | null; tts: string | null };
    /** The gateway, when it listens; null when it is off (or could not listen). */
    gateway: GatewayView | null;
    engines: EngineView[];
}

/** `GET /ai/engine/:id/log`: the log from an offset on, and where to read next. */
export interface EngineLogView {
    text: string;
    /** Where the next read starts. */
    offset: number;
    /** The file was replaced (a new start) or cut since the offset asked for: the text starts over. */
    reset: boolean;
}

/** `GET /ai/engine/:id/log?after=` */
export const EngineLogQuerySchema = z.object({
    after: z.coerce.number().int().min(0).optional()
});

// llama.cpp's router preset (docs/engines.md, llama.cpp models): the models and their settings, kept in the database
// and written out as the INI file the router reads (`--models-preset`). The INI itself is written and read by
// `@jarvis/shared` (`presetIni`, `parsePresetIni`).

/** Text on one line: an INI value can't hold a line break. */
const OneLine = (max: number) =>
    z
        .string()
        .max(max)
        .regex(/^[^\r\n]*$/, 'Must be on one line');

/** An argument name, without dashes. */
const ParamKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/, 'Expected an argument name, e.g. "ctx-size"');

/** A model's name: its identity here, and the INI section. */
const ModelName = z
    .string()
    .min(1)
    .max(120)
    .regex(/^[^[\]\r\n;#]+$/, 'No brackets, ; or #')
    .refine((value) => value === value.trim(), 'No spaces around it');

/** A model's alias: llama.cpp's `alias` argument. Empty for none; several are comma-separated. */
const ModelAlias = z
    .string()
    .max(200)
    .regex(/^[^[\]\r\n;#]*$/, 'No brackets, ; or #');

/**
 * One row of a model's settings: a setting, or a header that separates groups of them. A setting is a llama-server
 * argument without its dashes (`ctx-size`, `n-gpu-layers`, `c`) and its value; off, it is written as a comment. A header
 * (`header: true`) has no argument: its `value` is its name, written as a `## Name` comment.
 */
export const LlamaParamSchema = z
    .object({
        key: z.string().max(80),
        /** A setting's value (empty for a flag: written as `true`), or a header's name. */
        value: OneLine(2000),
        enabled: z.boolean(),
        header: z.boolean().optional()
    })
    .superRefine((param, context) => {
        if (param.header) {
            if (param.key !== '') context.addIssue({ code: 'custom', path: ['key'], message: 'A header has no argument' });
        } else if (!ParamKey.safeParse(param.key).success) {
            context.addIssue({ code: 'custom', path: ['key'], message: 'Expected an argument name, e.g. "ctx-size"' });
        }
    });

export type LlamaParam = z.infer<typeof LlamaParamSchema>;

/**
 * One model of the router: its `name` (its identity here, the INI section, and the `id` the router reports), an optional
 * `alias` (another name a client may ask for), its file, and its settings.
 */
export const LlamaModelSchema = z.object({
    name: ModelName,
    alias: ModelAlias,
    model: OneLine(1000).min(1),
    mmproj: OneLine(1000),
    notes: z.string().max(2000),
    /** Off: kept here, but left out of the INI. */
    enabled: z.boolean(),
    params: z.array(LlamaParamSchema).max(100),
    /** The model's default effort (docs/effort-and-sampling.md): Jarvis's own setting, not written to the INI. */
    effort: EffortSchema.optional()
});

export type LlamaModel = z.infer<typeof LlamaModelSchema>;

// As sent by the dialog: trimmed, and a key's leading dashes dropped (`--ctx-size` is `ctx-size`).
const LlamaParamInputSchema = z
    .object({
        key: z
            .string()
            .trim()
            .max(80)
            .transform((key) => key.replace(/^-+/, '')),
        value: OneLine(2000).transform((value) => value.trim()),
        enabled: z.boolean(),
        header: z.boolean().optional()
    })
    .superRefine((param, context) => {
        if (param.header) {
            if (param.key !== '') context.addIssue({ code: 'custom', path: ['key'], message: 'A header has no argument' });
        } else if (!ParamKey.safeParse(param.key).success) {
            context.addIssue({ code: 'custom', path: ['key'], message: 'Expected an argument name, e.g. "ctx-size"' });
        }
    });

const LlamaModelInputSchema = z.object({
    name: z.string().trim().pipe(ModelName),
    alias: z.string().trim().pipe(ModelAlias),
    model: OneLine(1000)
        .transform((value) => value.trim())
        .pipe(z.string().min(1, 'The model file is required')),
    mmproj: OneLine(1000).transform((value) => value.trim()),
    notes: z.string().max(2000),
    enabled: z.boolean(),
    params: z.array(LlamaParamInputSchema).max(100),
    effort: EffortSchema.optional()
});

/** The message for a setting that is really one of a model's own fields. */
function fieldKeyMessage(key: string): string {
    return PRESET_FIELD_KEYS[key] === 'alias' ? 'Use the Alias field' : 'Set it in the model file fields';
}

/**
 * The rules across a whole preset. Names are unique (whatever the case): a name is the model's identity. A setting can't be
 * `model` or `alias`: they have their own fields. And the router refuses a model whose alias is another model's
 * name or alias, or its own name, so among the models that are **on** (the only ones in the INI) an alias must be free.
 * Two models that are off, or one on and one off, may share an alias: that is how variants of one model are tried in turn.
 */
export function checkPresetRules(
    preset: { global: { key: string; header?: boolean }[]; models: { name: string; alias: string; enabled: boolean; params: { key: string; header?: boolean }[] }[] },
    context: z.RefinementCtx
): void {
    preset.global.forEach((param, at) => {
        if (!param.header && PRESET_FIELD_KEYS[param.key]) context.addIssue({ code: 'custom', path: ['global', at, 'key'], message: fieldKeyMessage(param.key) });
    });
    const names = new Set<string>();
    preset.models.forEach((model, index) => {
        const lower = model.name.toLowerCase();
        if (names.has(lower)) context.addIssue({ code: 'custom', path: ['models', index, 'name'], message: `Another model is called "${model.name}" already` });
        names.add(lower);
        model.params.forEach((param, at) => {
            if (!param.header && PRESET_FIELD_KEYS[param.key]) context.addIssue({ code: 'custom', path: ['models', index, 'params', at, 'key'], message: fieldKeyMessage(param.key) });
        });
    });

    const on = preset.models.map((model, index) => ({ model, index })).filter((item) => item.model.enabled);
    for (const { model, index } of on) {
        const mine = aliasList(model.alias);
        const others = on.filter((item) => item.index !== index);
        for (const alias of mine) {
            if (alias === model.name) context.addIssue({ code: 'custom', path: ['models', index, 'alias'], message: `"${alias}" is the model's own name: leave the alias empty, or use another` });
            else if (others.some((item) => item.model.name === alias))
                context.addIssue({ code: 'custom', path: ['models', index, 'alias'], message: `"${alias}" is the name of another model that is on: llama.cpp would refuse it` });
            else if (others.some((item) => aliasList(item.model.alias).includes(alias)))
                context.addIssue({ code: 'custom', path: ['models', index, 'alias'], message: `"${alias}" is the alias of another model that is on: turn one off, or use another` });
        }
    }
}

/** What the models dialog saves: the settings every model shares (`[*]`), and the models. */
export const LlamaPresetUpdateSchema = z
    .object({
        global: z.array(LlamaParamInputSchema).max(100),
        models: z.array(LlamaModelInputSchema).max(100)
    })
    .superRefine(checkPresetRules);

export type LlamaPresetUpdate = z.infer<typeof LlamaPresetUpdateSchema>;

/** `POST /ai/engine/:id/preset/enabled`: turns one model on or off, by name. */
export const LlamaModelEnabledSchema = z.object({
    name: z.string().min(1).max(120),
    enabled: z.boolean()
});

/** `POST /ai/engine/:id/preset/startup`: turns one model's `load-on-startup` on or off, by name. */
export const LlamaModelStartupSchema = z.object({
    name: z.string().min(1).max(120),
    loadOnStartup: z.boolean()
});

/** An engine's preset, as the server holds it. */
export const LlamaPresetSchema = z.object({
    engine: EngineIdSchema,
    global: z.array(LlamaParamSchema),
    models: z.array(LlamaModelSchema),
    updatedAt: IsoDate
});

export type LlamaPreset = z.infer<typeof LlamaPresetSchema>;

/**
 * A preset as stored. A model saved before names and aliases were separate has no `name`: its `alias` was its name (the INI
 * section), so it is read as that name with no alias. Anything saved now has both.
 */
export const LlamaPresetStoredSchema = LlamaPresetSchema.extend({
    models: z.array(LlamaModelSchema.extend({ name: ModelName.optional() }))
});

export type LlamaPresetStored = z.infer<typeof LlamaPresetStoredSchema>;

/**
 * A stored preset as the server uses it: every model has a name, and a vision projector saved in its own field (`mmproj`,
 * before it was an ordinary setting) is now the first `mmproj` setting, which writes the same INI line in the same place.
 */
export function normalizePreset(stored: LlamaPresetStored): LlamaPreset {
    return {
        ...stored,
        models: stored.models.map((model) => {
            const named = model.name === undefined ? { ...model, name: model.alias, alias: '' } : { ...model, name: model.name };
            if (named.mmproj.trim() === '') return named;
            const has = named.params.some((param) => !param.header && param.key === 'mmproj');
            return { ...named, mmproj: '', params: has ? named.params : [{ key: 'mmproj', value: named.mmproj.trim(), enabled: true }, ...named.params] };
        })
    };
}

/** `POST /ai/engine/:id/preset/import`: the engine's own file to read, a path on the machine Jarvis runs on. */
export const PresetImportSchema = z.object({
    file: z.string().trim().min(1).max(1000)
});

/** `POST /ai/engine/:id/preset/import`: what the engine's own file holds, to look at and save in the dialog. Nothing is saved yet. */
export interface LlamaPresetImported {
    global: LlamaParam[];
    models: LlamaModel[];
    /** What was left out or changed on the way in, and what a save would refuse. */
    warnings: string[];
}

/** `GET /ai/engine/:id/preset`: the preset, and the INI it writes. */
export interface LlamaPresetView {
    engine: string;
    /** The INI file the engine is started with. */
    file: string;
    /** Where relative model files start from: the engine's `modelDir`, else the folder it runs in. */
    modelDir: string;
    global: LlamaParam[];
    models: LlamaModel[];
    /** The INI, as written (the models that are on, every path absolute). */
    text: string;
    updatedAt: Date | null;
}

/** `PUT /ai/engine/:id/preset`: the INI written, and what to look at. */
export interface LlamaPresetSaved {
    success: true;
    text: string;
    /** Files that don't exist, by path (`models[0].model`, `models[0].params[2].value`). */
    warnings: EngineFileIssue[];
    /** The engine is running: the router reads its preset when it starts, so restart it to apply. */
    restart: boolean;
}

/** `POST /ai/engine/:id/preset/enabled` and `…/startup`: whether the running engine needs a restart to apply it. */
export interface LlamaModelToggled {
    success: true;
    restart: boolean;
}

/** An engine id from a URL path. */
export const EngineIdParamSchema = EngineIdSchema;

// Adding and editing engines on AI → Engines (docs/engines.md, Adding and editing engines on the screen). The form's
// fields are checked loosely here (a `${NAME}` may stand anywhere): the whole file is then checked by the server's own rules.

/** A flag in the form: a boolean, or a text as the file may hold it (`"${AUTO}"`). */
const FormFlag = z.union([z.boolean(), z.string().max(200)]);

/** An engine's settings as the dialog edits them: the block's fields as written, without its key. */
export const EngineSettingsSchema = z
    .object({
        id: EngineIdSchema,
        name: z.string().trim().min(1).max(80),
        kind: EngineKindSchema,
        url: z.string().trim().min(1).max(500),
        command: z.string().trim().max(1000).optional(),
        args: z.array(z.string().max(4000)).max(200).optional(),
        cwd: z.string().trim().max(1000).optional(),
        modelDir: z.string().trim().max(1000).optional(),
        env: z.record(z.string().max(200), z.string().max(10_000)).optional(),
        apis: z.array(EngineApiSchema).max(2).optional(),
        enabled: FormFlag.optional(),
        gateway: FormFlag.optional(),
        preset: FormFlag.optional(),
        autoStart: FormFlag.optional(),
        startTimeout: z.string().trim().max(40).optional()
    })
    .strict();

export type EngineSettings = z.infer<typeof EngineSettingsSchema>;

/** An API key typed on the screen: kept in the Vault, never in the file. */
const ApiKeyInput = z.string().trim().min(1).max(1000);

/** `POST /ai/engine`: a new engine, and its key. */
export const EngineAddSchema = z.object({ settings: EngineSettingsSchema, key: ApiKeyInput.optional() }).strict();
export type EngineAdd = z.infer<typeof EngineAddSchema>;

/** `PUT /ai/engine/:id`: the engine's settings (its id can't change), a new key, or the key removed. */
export const EngineChangeSchema = z.object({ settings: EngineSettingsSchema, key: ApiKeyInput.optional(), removeKey: z.boolean().optional() }).strict();
export type EngineChange = z.infer<typeof EngineChangeSchema>;

/** `POST /ai/engine/test`: an engine to ask for its models, as typed; without `key`, the saved engine's (only at its own URL). */
export const EngineTestSchema = z
    .object({
        settings: z.object({ id: z.string().max(40).optional(), kind: EngineKindSchema, url: z.url({ protocol: /^https?$/ }).max(500) }).strict(),
        key: ApiKeyInput.optional()
    })
    .strict();
export type EngineTest = z.infer<typeof EngineTestSchema>;

/** `POST /ai/engine/:id/enabled`: turns an engine on or off (the switch on its card). */
export const EngineEnabledSchema = z.object({ enabled: z.boolean() }).strict();
export type EngineEnabled = z.infer<typeof EngineEnabledSchema>;

/** How a block's key is kept, for the dialog: in the Vault, named there but missing, a `${NAME}` from .env (`ref`), written out in the file, or none. */
export interface EngineSettingsKey {
    state: 'vault' | 'missing' | 'env' | 'file' | 'none';
    /** The `${NAME}` reference, for `env`. */
    ref: string | null;
}

/** `GET /ai/engine/:id/settings`: the engine's block as the file says, and how its key is kept. */
export interface EngineSettingsView {
    settings: EngineSettings;
    key: EngineSettingsKey;
}

/** `POST /ai/engine`, `PUT /ai/engine/:id`, `DELETE /ai/engine/:id`: done, and the warnings left in the file. */
export interface EngineSaved {
    success: true;
    issues: EngineFileIssue[];
}

/** `POST /ai/engine/test`: whether it answered its model list, how many models, and why not. */
export interface EngineTestResult {
    ok: boolean;
    models: number;
    /** Why it didn't answer: an i18n key (`api.engine.*`), with its `params`. */
    error: string | null;
    params: Record<string, string | number>;
}
