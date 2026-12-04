import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import z from 'zod';
import { AUDIO_PATH_KEYS, PRESET_PATH_KEYS, extrasObject, isModelRelative, type AudioPresetData, type PresetData, type PresetModel, type PresetParam } from '@jarvis/shared';

import { AiSchema, formatPath, readConfigFile, type AiSettings, type ThinkingBudgets } from '../config.ts';
import type { Effort, EngineApi, EngineEntry, EngineFileIssue, EngineKind, EngineUrls, ModelTask } from '../types/index.ts';
import type { ProcessSpec } from './process.ts';

// The engine settings and the engine kinds (docs/engines.md): plain functions, kept apart from the model so they are easy to test.

/** What a kind says about an engine. Jarvis never builds arguments from it. */
export interface EngineKindInfo {
    /** The dialects it serves, unless the engine's `apis` says otherwise. */
    apis: EngineApi[];
    /** What its models are for, unless the engine reports it: chat engines chat; audio.cpp's models each say. */
    task: ModelTask | null;
    /** What answers 200 once it is up. */
    healthPath: string;
}

export const ENGINE_KIND_INFO: Record<EngineKind, EngineKindInfo> = {
    openai: { apis: ['openai'], task: 'chat', healthPath: '/v1/models' },
    llamacpp: { apis: ['openai', 'anthropic'], task: 'chat', healthPath: '/health' },
    basalt: { apis: ['openai', 'anthropic'], task: 'chat', healthPath: '/health' },
    audiocpp: { apis: ['openai'], task: null, healthPath: '/health' },
    anthropic: { apis: ['anthropic'], task: 'chat', healthPath: '/v1/models' }
};

// Cloud engines (docs/engines.md, Cloud engines): an engine Jarvis doesn't run, whose URL isn't this machine or the local
// network. Worked out from the settings, never set, so a hand-written one is marked too.

/** Whether a host is this machine, a private address, or a local name: not the cloud. */
export function isLocalHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host.includes(':')) return isLocalIpv6(host);
    const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
    if (v4) {
        const [a, b] = [Number(v4[1]), Number(v4[2])];
        return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
    }
    return host === 'localhost' || host.endsWith('.localhost') || !host.includes('.') || /\.(local|lan|home\.arpa|internal)$/.test(host);
}

/** An IPv6 address on this machine or the local network: `::1`, unique local (`fc00::/7`) or link-local (`fe80::/10`). */
function isLocalIpv6(host: string): boolean {
    return host === '::1' || /^f[cd][0-9a-f]{0,2}:/.test(host) || /^fe[89ab][0-9a-f]?:/.test(host);
}

/** The providers known by their API's host, for the mark: what "Sends your messages to …" names. */
const PROVIDERS: [RegExp, string][] = [
    [/(^|\.)openai\.com$/, 'OpenAI'],
    [/(^|\.)anthropic\.com$/, 'Anthropic'],
    [/(^|\.)openrouter\.ai$/, 'OpenRouter'],
    [/(^|\.)groq\.com$/, 'Groq'],
    [/(^|\.)googleapis\.com$/, 'Google'],
    [/(^|\.)mistral\.ai$/, 'Mistral'],
    [/(^|\.)together\.(xyz|ai)$/, 'Together'],
    [/(^|\.)deepseek\.com$/, 'DeepSeek'],
    [/(^|\.)x\.ai$/, 'xAI'],
    [/(^|\.)fireworks\.ai$/, 'Fireworks'],
    [/(^|\.)cerebras\.ai$/, 'Cerebras']
];

/** The provider a cloud engine sends to (its name when known, else its host); null for an engine that isn't in the cloud. */
export function cloudProvider(engine: Pick<EngineEntry, 'url' | 'command'>): string | null {
    if (engine.command) return null;
    let host: string;
    try {
        host = new URL(engine.url).hostname;
    } catch {
        return null;
    }
    if (isLocalHost(host)) return null;
    const bare = host.toLowerCase().replace(/^\[|\]$/g, '');
    return PROVIDERS.find(([pattern]) => pattern.test(bare))?.[1] ?? bare;
}

/**
 * A model's task from its id, on a cloud engine whose list mixes every kind of model (OpenAI's): speech-to-text and
 * text-to-speech by name, none for the models that don't chat (embeddings, images, moderation), else chat.
 */
export function cloudTask(id: string): ModelTask | null {
    const name = id.toLowerCase();
    if (/whisper|transcribe/.test(name)) return 'stt';
    if (/(^|[-_.])tts([-_.]|$)/.test(name)) return 'tts';
    if (/embedding|moderation|dall-e|image|realtime|audio|search|computer-use/.test(name)) return null;
    return 'chat';
}

/** What reading the `ai` section of the config file gives. */
export interface AiSettingsRead {
    /** The settings; null when the file or the section is invalid (its issues say why). */
    data: AiSettings | null;
    issues: EngineFileIssue[];
}

/**
 * Reads the `ai` section of the config file again, as the engines are when Reload is pressed or the config editor saves:
 * JSONC, `${NAME}` replaced from the environment, and checked by the section's schema. Never throws: a file that can't be
 * read or a section that isn't valid gives `data: null` and its issues, and the caller keeps what it had. A file with no
 * `ai` section is no engines.
 */
export function readAiSettings(file: string, env: NodeJS.ProcessEnv = process.env): AiSettingsRead {
    let settings: Record<string, unknown>;
    try {
        settings = readConfigFile(file, env);
    } catch (error) {
        return { data: null, issues: [{ path: '', message: (error as Error).message, level: 'error' }] };
    }
    const parsed = AiSchema.safeParse(settings.ai ?? {});
    if (!parsed.success) {
        return { data: null, issues: parsed.error.issues.map((issue) => ({ path: aiPath(issue.path), message: issueMessage(issue), level: 'error' })) };
    }
    return { data: parsed.data, issues: checkAi(parsed.data) };
}

/** A path in the `ai` section, as it is in the config file: `ai.engines[0].url`. */
function aiPath(path: readonly PropertyKey[]): string {
    return path.length === 0 ? 'ai' : `ai.${formatPath(path)}`;
}

/** An issue's message; an unknown key names the keys. */
function issueMessage(issue: z.core.$ZodIssue): string {
    return issue.code === 'unrecognized_keys' ? `Unknown ${issue.keys.length === 1 ? 'key' : 'keys'}: ${issue.keys.join(', ')}` : issue.message;
}

/**
 * The warnings in valid settings: references to engines that aren't there or are turned off, a port in `url` that `args`
 * doesn't mention.
 */
export function checkAi(ai: Pick<AiSettings, 'defaultModel' | 'voice' | 'engines'>): EngineFileIssue[] {
    const issues: EngineFileIssue[] = [];
    const checkRef = (ref: string | undefined, where: string) => {
        if (ref === undefined) return;
        const id = splitModelRef(ref).engine;
        const engine = ai.engines.find((item) => item.id === id);
        if (!engine) issues.push({ path: where, message: `No engine "${id}" in ai.engines`, level: 'warning' });
        else if (!engine.enabled) issues.push({ path: where, message: `The engine "${id}" is disabled: its models can't be used until it is turned on`, level: 'warning' });
    };
    checkRef(ai.defaultModel, 'ai.defaultModel');
    checkRef(ai.voice.stt, 'ai.voice.stt');
    checkRef(ai.voice.tts, 'ai.voice.tts');
    ai.engines.forEach((engine, index) => {
        if (engine.preset && engine.kind === 'audiocpp' && engine.args.some((arg) => arg === '--config' || arg.startsWith('--config='))) {
            issues.push({ path: `ai.engines[${index}].args`, message: 'Jarvis adds --config with the file it writes from Models: remove yours from args', level: 'warning' });
        }
        if (engine.apiKey !== undefined && engine.vaultKey !== undefined)
            issues.push({ path: `ai.engines[${index}].apiKey`, message: 'Ignored: the key in the Vault (vaultKey) is used', level: 'warning' });
        const port = new URL(engine.url).port;
        if (engine.command && port && engine.args.length > 0 && !engine.args.some((arg) => arg === port || arg.endsWith(`:${port}`) || arg.endsWith(`=${port}`))) {
            issues.push({ path: `ai.engines[${index}].url`, message: `Port ${port} isn't in args: check the engine listens there`, level: 'warning' });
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

/**
 * What to run for a managed engine. The working folder defaults to the command's folder when the command is a path. An
 * engine with a preset gets its file after its own arguments: `--models-preset <file>` for llama.cpp, `--config <file>` for
 * audio.cpp.
 */
export function engineSpec(engine: EngineEntry, presetFile?: string): ProcessSpec {
    const command = engine.command!;
    const cwd = engine.cwd ?? (path.isAbsolute(command) ? path.dirname(command) : undefined);
    const flag = engine.kind === 'audiocpp' ? '--config' : '--models-preset';
    const args = engine.preset && presetFile ? [...engine.args, flag, presetFile] : engine.args;
    return { command, args, cwd, env: engine.env };
}

// llama.cpp preset paths (docs/engines.md, Paths). The preset keeps paths as typed; the INI gets them absolute.

/**
 * The folder a preset's relative paths start from: the engine's `modelDir`, else the folder it runs in (what llama.cpp
 * itself would resolve them against).
 */
export function presetBase(engine: EngineEntry): string {
    return engine.modelDir ?? engineSpec(engine).cwd ?? process.cwd();
}

/** A path as typed, made absolute: `~/` is the home folder, and anything else relative starts from `base`. */
function absolute(value: string, base: string): string {
    if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
    return path.resolve(base, value);
}

/**
 * A setting's value with its path made absolute, when it is a file setting (`mmproj`, `model-draft`, …). `./` and `../`
 * start from the model file's folder (`modelFolder`); anything else relative from `base`. Any other setting is unchanged.
 */
function resolveParam(param: PresetParam, base: string, modelFolder: string): PresetParam {
    if (param.header || !PRESET_PATH_KEYS.has(param.key) || param.value === '') return param;
    return { ...param, value: isModelRelative(param.value) ? path.resolve(modelFolder, param.value) : absolute(param.value, base) };
}

/**
 * A preset with every path absolute, as the INI is written: a model's file from `base`, its file settings (`./x`) from
 * the model file's folder. Shared settings have no model file, so their `./` starts from `base` too.
 */
export function resolvePresetPaths<T extends PresetData>(preset: T, base: string): T {
    return {
        ...preset,
        global: preset.global.map((param) => resolveParam(param, base, base)),
        models: preset.models.map((model) => {
            const file = model.model === '' ? '' : absolute(model.model, base);
            return {
                ...model,
                model: file,
                mmproj: model.mmproj === '' ? '' : absolute(model.mmproj, base),
                params: model.params.map((param) => resolveParam(param, base, path.dirname(file || base)))
            };
        })
    };
}

/** A file a preset names, where (`models[0].params[3].value`), and whether llama.cpp would read it (its model and its setting are On). */
export interface PresetFileRef {
    path: string;
    /** The model's name; null for a shared setting. */
    model: string | null;
    file: string;
    used: boolean;
}

/** The files a preset (already resolved) names: each model's .gguf, and every file setting. */
export function presetFiles(preset: PresetData): PresetFileRef[] {
    const refs: PresetFileRef[] = [];
    const params = (list: readonly PresetParam[], where: string, model: string | null, on: boolean) =>
        list.forEach((param, index) => {
            if (!param.header && PRESET_PATH_KEYS.has(param.key) && param.value !== '') refs.push({ path: `${where}[${index}].value`, model, file: param.value, used: on && param.enabled });
        });
    params(preset.global, 'global', null, true);
    preset.models.forEach((model, index) => {
        refs.push({ path: `models[${index}].model`, model: model.name, file: model.model, used: model.enabled });
        if (model.mmproj) refs.push({ path: `models[${index}].mmproj`, model: model.name, file: model.mmproj, used: model.enabled });
        params(model.params, `models[${index}].params`, model.name, model.enabled);
    });
    return refs;
}

// audio.cpp paths (docs/engines.md, audio.cpp models). Same rule as llama.cpp's: kept as typed, written absolute.

/** `voice_ref` in each of the voice presets of an extras object (a preset is an object with a file in it), made absolute. */
function resolveVoiceRefs(value: unknown, base: string): unknown {
    if (Array.isArray(value)) return value.map((item) => resolveVoiceRefs(item, base));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'voice_ref' && typeof item === 'string' && item !== '' ? absolute(item, base) : resolveVoiceRefs(item, base)]));
}

/** An extras box with its voice files absolute; text that isn't an object is left alone (the save refuses it). */
function resolveExtras(text: string, base: string): string {
    const object = extrasObject(text);
    return object === null || Object.keys(object).length === 0 ? text : JSON.stringify(resolveVoiceRefs(object, base), null, 2);
}

/** A row's value, absolute when its key is a file or folder (`voice_dir`, `model_spec_override`). */
function resolveAudioParam(param: PresetParam, base: string): PresetParam {
    return !AUDIO_PATH_KEYS.has(param.key) || param.value === '' ? param : { ...param, value: absolute(param.value, base) };
}

/** The audio models with every path absolute, as the file is written: audio.cpp would read a relative one from the file's own folder. */
export function resolveAudioPaths<T extends AudioPresetData>(preset: T, base: string): T {
    return {
        ...preset,
        global: preset.global.map((param) => resolveAudioParam(param, base)),
        extras: resolveExtras(preset.extras, base),
        models: preset.models.map((model) => ({
            ...model,
            path: model.path === '' ? '' : absolute(model.path, base),
            params: model.params.map((param) => resolveAudioParam(param, base)),
            extras: resolveExtras(model.extras, base)
        }))
    };
}

/** The files the audio models name (already resolved): each model's file and every file setting. `used`: audio.cpp would read it. */
export function audioFiles(preset: AudioPresetData): PresetFileRef[] {
    const refs: PresetFileRef[] = [];
    const params = (list: readonly PresetParam[], where: string, model: string | null, on: boolean) =>
        list.forEach((param, index) => {
            if (AUDIO_PATH_KEYS.has(param.key) && param.value !== '') refs.push({ path: `${where}[${index}].value`, model, file: param.value, used: on && param.enabled });
        });
    params(preset.global, 'global', null, true);
    preset.models.forEach((model, index) => {
        refs.push({ path: `models[${index}].path`, model: model.name, file: model.path, used: model.enabled });
        params(model.params, `models[${index}].params`, model.name, model.enabled);
    });
    return refs;
}

/** The task a model of audio.cpp does, as Jarvis's: `asr` is its ears (`stt`), the speech tasks are its voice (`tts`). */
export function audioTask(task: string): ModelTask | null {
    if (task === 'asr') return 'stt';
    return ['tts', 'clon', 'vdes', 'vc', 's2s'].includes(task) ? 'tts' : null;
}

/** The setting that loads a model when the router starts. */
export const LOAD_ON_STARTUP = 'load-on-startup';

/** The last setting with this key that is On, if any. */
function lastOn(params: readonly PresetParam[], key: string): PresetParam | undefined {
    return params.filter((param) => !param.header && param.enabled && param.key === key).at(-1);
}

/** Whether a flag's value means on: empty (a bare flag), or anything but false, 0, off or no. */
function flagOn(value: string): boolean {
    return !['false', '0', 'off', 'no'].includes(value.trim().toLowerCase());
}

/** Whether the router loads a model when it starts: its own `load-on-startup` if it has one that is On, else the shared one. */
export function loadsOnStartup(model: Pick<PresetModel, 'params'>, global: readonly PresetParam[]): boolean {
    const own = lastOn(model.params, LOAD_ON_STARTUP) ?? lastOn(global, LOAD_ON_STARTUP);
    return own !== undefined && flagOn(own.value);
}

/**
 * A model's settings with `load-on-startup` set: its own row is switched On (as a bare flag) or Off (a comment), or one is
 * added when it has none. Turning it off when the shared settings turn it on adds `load-on-startup = false`.
 */
export function withLoadOnStartup(model: Pick<PresetModel, 'params'>, global: readonly PresetParam[], on: boolean): PresetParam[] {
    const params = model.params.map((param) => ({ ...param }));
    const own = params.filter((param) => !param.header && param.key === LOAD_ON_STARTUP);
    if (on) {
        for (const param of own) param.enabled = false;
        const row = own.at(-1);
        if (row) Object.assign(row, { enabled: true, value: '' });
        else params.push({ key: LOAD_ON_STARTUP, value: '', enabled: true });
    } else {
        for (const param of own) param.enabled = false;
        if (loadsOnStartup({ params }, global)) {
            const row = own.at(-1);
            if (row) Object.assign(row, { enabled: true, value: 'false' });
            else params.push({ key: LOAD_ON_STARTUP, value: 'false', enabled: true });
        }
    }
    return params;
}

/**
 * A hash of what an engine runs, to tell when the config has changed under a running engine. `extra` is what else it
 * reads at start (a preset's INI, without its comments), so changing that shows too.
 */
export function specHash(spec: ProcessSpec, extra = ''): string {
    const env = Object.entries(spec.env ?? {}).sort(([a], [b]) => a.localeCompare(b));
    return crypto
        .createHash('sha256')
        .update(JSON.stringify([spec.command, spec.args, spec.cwd ?? null, env, extra]))
        .digest('hex');
}

/** The headers that carry an engine's API key. */
export function authHeaders(apiKey: string | undefined): Record<string, string> {
    return apiKey ? { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey } : {};
}

/** The headers of a request to an engine of this kind: an `anthropic` one gets only `x-api-key` and the API version (a Bearer would be read as another kind of token). */
export function engineHeaders(kind: EngineKind, apiKey: string | undefined): Record<string, string> {
    return kind === 'anthropic' ? { 'anthropic-version': '2023-06-01', ...(apiKey ? { 'x-api-key': apiKey } : {}) } : authHeaders(apiKey);
}

/** One model as an engine reports it on `/v1/models`. */
export interface ReportedModel {
    id: string;
    /** The name it is shown with, when the engine gives one (Anthropic's `display_name`). */
    name?: string;
    /** Its context window, when the list says (Anthropic's `max_input_tokens`, OpenRouter's `context_length`). */
    contextSize?: number;
    /** The other names it answers to (llama.cpp's router lists its aliases). */
    aliases: string[];
    state: 'loaded' | 'loading' | 'unloaded' | 'failed' | null;
    task: ModelTask | null;
    /**
     * Whether it may be dictated to (docs/dictation.md): a speech-to-text model that isn't in `offline` mode (audio.cpp says
     * which), or a model with audio input (llama.cpp's `architecture.input_modalities`).
     */
    listens: boolean;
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
 * (`status: { value }`, and the router's `aliases`), or a plain `loaded` flag or `task`.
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
        const aliases = Array.isArray(entry.aliases) ? entry.aliases.filter((alias): alias is string => typeof alias === 'string') : [];
        const task = taskOf(entry.task) ?? modalityTask(entry.architecture);
        // A voice may take audio in too (a reference to clone): it still doesn't listen.
        const listens = task !== 'tts' && ((task === 'stt' && entry.mode !== 'offline') || hearsAudio(entry.architecture));
        const name = typeof entry.display_name === 'string' && entry.display_name.trim() ? entry.display_name.trim() : undefined;
        const size = [entry.max_input_tokens, entry.context_length, entry.context_window].find((value) => typeof value === 'number' && Number.isInteger(value) && value > 0) as number | undefined;
        models.push({ id, aliases, state, task, listens, ...(name ? { name } : {}), ...(size ? { contextSize: size } : {}) });
    }
    return models;
}

/** llama.cpp's `architecture.input_modalities`: whether the model takes audio in. */
function hearsAudio(architecture: unknown): boolean {
    const input = (architecture as { input_modalities?: unknown })?.input_modalities;
    return Array.isArray(input) && input.includes('audio');
}

/** llama.cpp's `architecture.output_modalities`: a model that only writes audio is a voice (`tts`). Null otherwise. */
function modalityTask(architecture: unknown): ModelTask | null {
    const output = (architecture as { output_modalities?: unknown })?.output_modalities;
    if (!Array.isArray(output)) return null;
    return output.includes('audio') && !output.includes('text') ? 'tts' : null;
}

/**
 * The body of a speech request (`POST /v1/audio/speech`, docs/voices.md): `ai.voice.ttsOptions` as they are, then the
 * model, the text and a WAV answer. A voice from the library is sent inline, as the engine's kind takes it: llama.cpp's
 * `speaker_ref_b64` and `speaker_ref_text` (and `lang`, from `language`), else audio.cpp's `voice_ref` (base64) and
 * `reference_text`. It replaces any voice the options name.
 */
export function speechBody(kind: EngineKind, options: Record<string, unknown>, model: string, input: string, voice: { wav: Buffer; transcript: string } | null): Record<string, unknown> {
    const body: Record<string, unknown> = { ...options };
    if (kind === 'llamacpp' && typeof body.language === 'string' && body.lang === undefined) body.lang = body.language;
    if (voice) {
        for (const key of ['voice', 'voice_ref', 'reference_text', 'speaker_ref_b64', 'speaker_ref_text']) delete body[key];
        const data = voice.wav.toString('base64');
        if (kind === 'llamacpp') Object.assign(body, { speaker_ref_b64: data, speaker_ref_text: voice.transcript });
        else Object.assign(body, { voice_ref: { type: 'base64', data }, reference_text: voice.transcript });
    }
    return { ...body, model, input, response_format: 'wav' };
}

// Chat replies (docs/engines.md, Talking to a model). Jarvis always speaks OpenAI chat completions, streamed.

/** What a reply's last chunk says about it: the token counts (`usage`), and llama.cpp's speed (`timings`). */
export interface ChatStats {
    inputTokens?: number;
    outputTokens?: number;
    tokensPerSecond?: number;
    contextSize?: number;
}

/** A tool call of the model's (OpenAI's `tool_calls`): its arguments are JSON text, as the model wrote them. */
export interface ChatToolCall {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
}

/**
 * One piece of a streamed reply: some text; some of the model's thinking (docs/conversations.md, Thinking); the tool calls the model made (once, at the end, when it made any; `cutOff`
 * when the reply hit its length limit, so the last call may be unfinished; `replay`: on an `anthropic` engine, the turn's
 * blocks as sent, to give back with the results so its thinking keeps its signature); or (once, at the end) what the engine said
 * about it.
 */
export type ChatPiece = { text: string } | { thinking: string } | { toolCalls: ChatToolCall[]; cutOff: boolean; replay?: Record<string, unknown>[] } | { stats: ChatStats };

/** The pieces of tool calls in one chunk of an OpenAI chat stream (`choices[0].delta.tool_calls`), by index. */
export function parseToolCallDeltas(json: unknown): { index: number | undefined; id?: string; name?: string; arguments?: string }[] {
    const calls = (json as { choices?: { delta?: { tool_calls?: unknown } }[] })?.choices?.[0]?.delta?.tool_calls;
    if (!Array.isArray(calls)) return [];
    return calls.map((call) => {
        const item = call as { index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } };
        return {
            index: typeof item.index === 'number' ? item.index : undefined,
            ...(typeof item.id === 'string' && item.id ? { id: item.id } : {}),
            ...(typeof item.function?.name === 'string' ? { name: item.function.name } : {}),
            ...(typeof item.function?.arguments === 'string' ? { arguments: item.function.arguments } : {})
        };
    });
}

/** Adds one chunk's tool-call pieces to the calls so far: the id and name come first, then the arguments bit by bit. */
export function addToolCallDeltas(calls: ChatToolCall[], json: unknown): void {
    for (const piece of parseToolCallDeltas(json)) {
        const index = piece.index ?? calls.length;
        const call = (calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (piece.id) call.id = piece.id;
        if (piece.name) call.function.name += piece.name;
        if (piece.arguments) call.function.arguments += piece.arguments;
    }
}

/**
 * The `data:` payloads of a Server-Sent Events body, as they arrive. Comments and other fields are skipped; an event with
 * several `data:` lines is joined with `\n`, as the spec says.
 */
export async function* sseData(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let buffer = '';
    // The events complete in the buffer; at the end (`final`), what is left too.
    const events = function* (final: boolean): Generator<string> {
        buffer = buffer.replace(/\r\n/g, '\n');
        for (;;) {
            let end = buffer.indexOf('\n\n');
            if (end < 0) {
                if (!final || buffer.trim() === '') return;
                end = buffer.length;
            }
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = block
                .split('\n')
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).replace(/^ /, ''));
            if (data.length > 0) yield data.join('\n');
        }
    };
    for await (const chunk of body) {
        buffer += decoder.decode(chunk, { stream: true });
        yield* events(false);
    }
    buffer += decoder.decode();
    yield* events(true);
}

const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined);

/**
 * One chunk of an OpenAI chat stream: the text it adds (`choices[0].delta.content`), the model's thinking it adds
 * (`reasoning_content`, as llama.cpp and Basalt send it, or `reasoning`), and, on the chunk that has them, the usage
 * (`stream_options.include_usage`) and llama.cpp's `timings`.
 */
export function parseChatChunk(json: unknown): { text: string; thinking: string; stats: ChatStats | null } {
    const chunk = json as {
        choices?: { delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } }[];
        usage?: Record<string, unknown> | null;
        timings?: Record<string, unknown> | null;
    };
    const delta = chunk?.choices?.[0]?.delta;
    const text = typeof delta?.content === 'string' ? delta.content : '';
    const reasoning = delta?.reasoning_content ?? delta?.reasoning;
    const thinking = typeof reasoning === 'string' ? reasoning : '';
    const usage = chunk?.usage;
    const timings = chunk?.timings;
    if (!usage && !timings) return { text, thinking, stats: null };
    const stats: ChatStats = {};
    const input = count(usage?.prompt_tokens) ?? (timings ? (count(timings.prompt_n) ?? 0) + (count(timings.cache_n) ?? 0) || undefined : undefined);
    const output = count(usage?.completion_tokens) ?? count(timings?.predicted_n);
    const speed = timings?.predicted_per_second;
    if (input !== undefined) stats.inputTokens = input;
    if (output !== undefined) stats.outputTokens = output;
    if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0) stats.tokensPerSecond = speed;
    return { text, thinking, stats };
}

/** The context size in a llama.cpp `/props` answer (`default_generation_settings.n_ctx`); null when it has none. */
export function parseContextSize(json: unknown): number | null {
    const props = json as { default_generation_settings?: { n_ctx?: unknown }; n_ctx?: unknown };
    const size = props?.default_generation_settings?.n_ctx ?? props?.n_ctx;
    return typeof size === 'number' && Number.isInteger(size) && size > 0 ? size : null;
}

/**
 * The effort levels a llama.cpp model's chat template lists (`/props`: `chat_template_caps.reasoning_effort_levels`),
 * without `none`; empty when it lists none (a model that only thinks or not, such as Qwen3), or when the answer doesn't say.
 */
export function parseEffortLevels(json: unknown): string[] {
    const caps = (json as { chat_template_caps?: { supports_reasoning_effort?: unknown; reasoning_effort_levels?: unknown } })?.chat_template_caps;
    if (!caps || caps.supports_reasoning_effort === false || !Array.isArray(caps.reasoning_effort_levels)) return [];
    return caps.reasoning_effort_levels.filter((level): level is string => typeof level === 'string' && level !== 'none');
}

/** The usual effort words, weakest first: to find the nearest of a template's levels to one of Jarvis's. */
const EFFORT_SCALE = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** Of `levels`, the one nearest to `effort` on the usual scale (a tie goes to the weaker); `effort` itself when it is listed. */
function nearestLevel(effort: Effort, levels: string[]): string {
    if (levels.includes(effort)) return effort;
    const at = EFFORT_SCALE.indexOf(effort);
    let best = levels[0]!;
    let distance = Infinity;
    for (const level of levels) {
        const index = EFFORT_SCALE.indexOf(level);
        // A word not on the scale is never nearer than one that is.
        const gap = index === -1 ? EFFORT_SCALE.length : Math.abs(index - at);
        if (gap < distance || (gap === distance && index < EFFORT_SCALE.indexOf(best))) {
            best = level;
            distance = gap;
        }
    }
    return best;
}

/**
 * What an effort adds to a chat request (docs/effort-and-sampling.md, What is sent). On llama.cpp, a model whose template
 * has levels (`levels`, from `parseEffortLevels`) gets `reasoning_effort`, the nearest it lists; one without them gets
 * thinking on or off, with a thinking budget at Low, Medium and High. Any other engine gets OpenAI's `reasoning_effort`.
 */
export function effortFields(kind: EngineKind, levels: string[], effort: Effort, budgets: ThinkingBudgets): Record<string, unknown> {
    if (kind !== 'llamacpp') return { reasoning_effort: effort === 'off' ? 'none' : effort === 'max' ? 'xhigh' : effort };
    if (levels.length > 0) return { reasoning_effort: effort === 'off' ? 'none' : nearestLevel(effort, levels) };
    if (effort === 'off') return { chat_template_kwargs: { enable_thinking: false } };
    if (effort === 'max') return { chat_template_kwargs: { enable_thinking: true } };
    return {
        chat_template_kwargs: { enable_thinking: true },
        thinking_budget_tokens: budgets[effort],
        // On a paragraph of its own: llama.cpp puts it straight after the last word of the cut-off thought.
        ...(budgets.message.trim() ? { reasoning_budget_message: `\n\n${budgets.message.trim()}` } : {})
    };
}

/** The message in an engine's error answer (`{ error: { message } }`, `{ error: "…" }`, `{ message }`), else its text, cut short. */
export function engineErrorText(body: string): string {
    let text = body.trim();
    try {
        const json = JSON.parse(text) as { error?: unknown; message?: unknown; detail?: unknown };
        const error = json.error as { message?: unknown } | string | undefined;
        const message =
            typeof error === 'string'
                ? error
                : typeof error?.message === 'string'
                  ? error.message
                  : typeof json.message === 'string'
                    ? json.message
                    : typeof json.detail === 'string'
                      ? json.detail
                      : null;
        if (message) text = message;
    } catch {
        // Not JSON: the text as it is.
    }
    return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}
