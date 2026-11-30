import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import z from 'zod';

import { formatPath, readConfigFile } from '../config.ts';
import { EnginesFileSchema, type EngineApi, type EngineEntry, type EngineFileIssue, type EngineKind, type EngineUrls, type EnginesFile, type ModelTask } from '../types/index.ts';
import type { ProcessSpec } from './process.ts';

// The engines file and the engine kinds (docs/engines.md): plain functions, kept apart from the model so they are easy to test.

/** What a kind says about an engine. Jarvis never builds arguments from it. */
export interface EngineKindInfo {
    /** The dialects it serves, unless the engine's `apis` says otherwise. */
    apis: EngineApi[];
    /** What its models are for, unless declared or reported: chat engines chat; audio.cpp's models each say. */
    task: ModelTask | null;
    /** What answers 200 once it is up. */
    healthPath: string;
}

export const ENGINE_KIND_INFO: Record<EngineKind, EngineKindInfo> = {
    openai: { apis: ['openai'], task: 'chat', healthPath: '/v1/models' },
    llamacpp: { apis: ['openai', 'anthropic'], task: 'chat', healthPath: '/health' },
    basalt: { apis: ['openai', 'anthropic'], task: 'chat', healthPath: '/health' },
    audiocpp: { apis: ['openai'], task: null, healthPath: '/health' }
};

/** An empty engines file. */
export const NO_ENGINES: EnginesFile = Object.freeze({ engines: [] }) as EnginesFile;

/** What reading the engines file gives. */
export interface EnginesFileRead {
    /** False when there is no file (no engines, no issue). */
    exists: boolean;
    /** The engines; null when the file is invalid (its issues say why). */
    data: EnginesFile | null;
    issues: EngineFileIssue[];
}

/**
 * Reads the engines file: JSONC, `${NAME}` replaced from the environment (as in the config file), checked by its
 * schema. Never throws: a file that can't be read or isn't valid gives `data: null` and its issues. A missing file is
 * no engines.
 */
export function readEnginesFile(file: string, env: NodeJS.ProcessEnv = process.env): EnginesFileRead {
    if (!fs.existsSync(file)) return { exists: false, data: NO_ENGINES, issues: [] };
    let settings: Record<string, unknown>;
    try {
        settings = readConfigFile(file, env);
    } catch (error) {
        return { exists: true, data: null, issues: [{ path: '', message: (error as Error).message, level: 'error' }] };
    }
    const parsed = EnginesFileSchema.safeParse(settings);
    if (!parsed.success) {
        return { exists: true, data: null, issues: parsed.error.issues.map((issue) => ({ path: formatPath(issue.path), message: issueMessage(issue), level: 'error' })) };
    }
    return { exists: true, data: parsed.data, issues: checkEngines(parsed.data) };
}

/** An issue's message; an unknown key names the keys. */
function issueMessage(issue: z.core.$ZodIssue): string {
    return issue.code === 'unrecognized_keys' ? `Unknown ${issue.keys.length === 1 ? 'key' : 'keys'}: ${issue.keys.join(', ')}` : issue.message;
}

/** The warnings in a valid file: references to engines that aren't there, a port in `url` that `args` doesn't mention. */
export function checkEngines(file: EnginesFile): EngineFileIssue[] {
    const issues: EngineFileIssue[] = [];
    const ids = new Set(file.engines.map((engine) => engine.id));
    const checkRef = (ref: string | undefined, where: string) => {
        if (ref !== undefined && !ids.has(splitModelRef(ref).engine)) issues.push({ path: where, message: `No engine "${splitModelRef(ref).engine}" in this file`, level: 'warning' });
    };
    checkRef(file.defaultModel, 'defaultModel');
    checkRef(file.voice?.stt, 'voice.stt');
    checkRef(file.voice?.tts, 'voice.tts');
    file.engines.forEach((engine, index) => {
        const port = new URL(engine.url).port;
        if (engine.command && port && engine.args.length > 0 && !engine.args.some((arg) => arg === port || arg.endsWith(`:${port}`) || arg.endsWith(`=${port}`))) {
            issues.push({ path: `engines[${index}].url`, message: `Port ${port} isn't in args: check the engine listens there`, level: 'warning' });
        }
    });
    return issues;
}

/** Splits `<engine>/<model>` at the first `/`. */
export function splitModelRef(ref: string): { engine: string; model: string } {
    const at = ref.indexOf('/');
    return at < 0 ? { engine: ref, model: '' } : { engine: ref.slice(0, at), model: ref.slice(at + 1) };
}

/** The dialects an engine serves. */
export function engineApis(engine: EngineEntry): EngineApi[] {
    return engine.apis ?? ENGINE_KIND_INFO[engine.kind].apis;
}

/** The base URLs a client uses for an engine at `base` (no trailing `/`). */
export function engineUrls(base: string, apis: readonly EngineApi[]): EngineUrls {
    return { openai: `${base}/v1`, anthropic: apis.includes('anthropic') ? base : null };
}

/** What to run for a managed engine. The working folder defaults to the command's folder when the command is a path. */
export function engineSpec(engine: EngineEntry): ProcessSpec {
    const command = engine.command!;
    const cwd = engine.cwd ?? (path.isAbsolute(command) ? path.dirname(command) : undefined);
    return { command, args: engine.args, cwd, env: engine.env };
}

/** A hash of what an engine runs, to tell when the file has changed under a running engine. */
export function specHash(spec: ProcessSpec): string {
    const env = Object.entries(spec.env ?? {}).sort(([a], [b]) => a.localeCompare(b));
    return crypto
        .createHash('sha256')
        .update(JSON.stringify([spec.command, spec.args, spec.cwd ?? null, env]))
        .digest('hex');
}

/** The headers that carry an engine's API key. */
export function authHeaders(apiKey: string | undefined): Record<string, string> {
    return apiKey ? { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey } : {};
}

/** One model as an engine reports it on `/v1/models`. */
export interface ReportedModel {
    id: string;
    state: 'loaded' | 'loading' | 'unloaded' | 'failed' | null;
    task: ModelTask | null;
}

const STATES = new Set(['loaded', 'loading', 'unloaded', 'failed']);

/** A task name as engines write it, as Jarvis's. */
function taskOf(value: unknown): ModelTask | null {
    if (typeof value !== 'string') return null;
    const task = value.toLowerCase();
    if (task === 'asr' || task === 'stt' || task === 'transcription') return 'stt';
    if (task === 'tts' || task === 'speech') return 'tts';
    if (task === 'chat') return 'chat';
    return null;
}

/**
 * The models in a `/v1/models` answer: OpenAI's `{ data: [{ id }] }`, with what llama.cpp's router and Basalt add
 * (`status: { value }`), or a plain `loaded` flag or `task`.
 */
export function parseModels(json: unknown): ReportedModel[] {
    const list = (json as { data?: unknown })?.data ?? (json as { models?: unknown })?.models;
    if (!Array.isArray(list)) return [];
    const models: ReportedModel[] = [];
    for (const item of list) {
        const entry = item as Record<string, unknown>;
        const id = typeof entry?.id === 'string' ? entry.id : typeof entry?.name === 'string' ? entry.name : null;
        if (!id) continue;
        const status = entry.status as unknown;
        const value = typeof status === 'string' ? status : typeof (status as { value?: unknown })?.value === 'string' ? (status as { value: string }).value : null;
        const state = value !== null && STATES.has(value) ? (value as ReportedModel['state']) : typeof entry.loaded === 'boolean' ? (entry.loaded ? 'loaded' : 'unloaded') : null;
        models.push({ id, state, task: taskOf(entry.task) });
    }
    return models;
}
