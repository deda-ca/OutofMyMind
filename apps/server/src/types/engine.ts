import z from 'zod';
import { IsoDate } from './common.ts';
import { parseDuration } from '../utility/duration.ts';

// The AI engines (docs/engines.md): the engines file (`engines.jsonc`, hand-edited), what Jarvis records about the engines
// it started (in `db.json`), and what the Engines screen sees.

/** What an engine is, which says what to expect from it beyond plain OpenAI. Jarvis never builds arguments from it. */
export const ENGINE_KINDS = ['openai', 'llamacpp', 'basalt', 'audiocpp'] as const;
export const EngineKindSchema = z.enum(ENGINE_KINDS);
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

/** A model declared in the file: it shows while the engine is stopped, and gives a reported model its name and task. */
export const EngineModelEntrySchema = z
    .object({
        id: z.string().trim().min(1).max(200),
        name: z.string().trim().min(1).max(120).optional(),
        task: ModelTaskSchema.optional()
    })
    .strict();

/** One engine in the engines file. */
export const EngineEntrySchema = z
    .object({
        id: EngineIdSchema,
        name: z.string().trim().min(1).max(80),
        kind: EngineKindSchema,
        /** The base URL, without `/v1`. A trailing `/` is dropped. */
        url: z
            .url({ protocol: /^https?$/ })
            .max(500)
            .transform((value) => value.replace(/\/+$/, '')),
        /** The executable. None: an engine that runs elsewhere, which Jarvis only talks to. */
        command: z.string().trim().min(1).max(1000).optional(),
        args: z.array(z.string().max(4000)).max(200).default([]),
        cwd: z.string().trim().min(1).max(1000).optional(),
        env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Expected an environment variable name'), z.string().max(10_000)).default({}),
        apiKey: z.string().min(1).max(1000).optional(),
        apis: z.array(EngineApiSchema).min(1).optional(),
        gateway: z.boolean().default(true),
        autoStart: z.boolean().default(false),
        startTimeout: Duration.default(parseDuration('5min')),
        models: z.array(EngineModelEntrySchema).max(100).default([])
    })
    .strict();

export type EngineEntry = z.infer<typeof EngineEntrySchema>;

/** Which models Jarvis listens and speaks with. */
export const VoiceSettingsSchema = z
    .object({
        stt: ModelRefSchema.optional(),
        tts: ModelRefSchema.optional(),
        /** Merged into every speech request, as is (language, instruction, voice preset, reference voice). */
        ttsOptions: z.record(z.string(), z.unknown()).default({})
    })
    .strict();

export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;

/** The engines file, `engines.jsonc`. */
export const EnginesFileSchema = z
    .object({
        /** The model a new conversation uses. */
        defaultModel: ModelRefSchema.optional(),
        voice: VoiceSettingsSchema.optional(),
        engines: z.array(EngineEntrySchema).max(50).default([])
    })
    .strict()
    .superRefine((file, context) => {
        const seen = new Set<string>();
        file.engines.forEach((engine, index) => {
            if (seen.has(engine.id)) context.addIssue({ code: 'custom', path: ['engines', index, 'id'], message: `Another engine is "${engine.id}" already` });
            seen.add(engine.id);
        });
    });

export type EnginesFile = z.infer<typeof EnginesFileSchema>;

/** A problem with the engines file, by path (`''`: the whole file). Same shape as the config editor's. */
export interface EngineFileIssue {
    path: string;
    message: string;
    level: 'error' | 'warning';
}

/**
 * An engine Jarvis started, recorded in `db.json` so a later Jarvis (after a restart or a crash) can take it back.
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
    /** Declared in the file, reported by the engine, or the kind's default; null when unknown. */
    task: ModelTask | null;
    /** What the engine says about it (llama.cpp's router, Basalt, audio.cpp); null when it doesn't. */
    state: 'loaded' | 'loading' | 'unloaded' | 'failed' | null;
    /** `engine`: reported by the running engine. `file`: declared in the engines file. */
    source: 'engine' | 'file';
}

/** The base URLs a client uses: OpenAI (`…/v1`) and, when the engine serves it, Anthropic. */
export interface EngineUrls {
    openai: string;
    anthropic: string | null;
}

/** One engine, as the Engines screen sees it. */
export interface EngineView {
    id: string;
    name: string;
    kind: EngineKind;
    /** Has a command: Jarvis starts and stops it. */
    managed: boolean;
    autoStart: boolean;
    status: EngineStatus;
    /** Stopped as far as Jarvis knows, but its URL answers: a copy started outside Jarvis (Start would find the port taken). */
    elsewhere: boolean;
    /** Running with a command, arguments or environment the file no longer has: restart to apply. */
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

/** `GET /ai/engine`: the file, its problems, and every engine. */
export interface EngineListView {
    file: string;
    /** False when there is no engines file. */
    exists: boolean;
    issues: EngineFileIssue[];
    defaultModel: string | null;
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

/** An engine id from a URL path. */
export const EngineIdParamSchema = EngineIdSchema;
