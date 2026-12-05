import { aliasList, parsePresetParams, presetParamsIni, type PresetParseIssue } from '@jarvis/shared';
import type { LlamaModel, LlamaParam } from '@jarvis/api';

// The llama.cpp models dialog's logic (docs/engines.md, llama.cpp models), kept out of the component so it can be tested.
// The INI itself is written and read by `@jarvis/shared`, the same code the server writes the file with.

/**
 * Settings offered while typing a key: the llama-server arguments a model most often needs. Any other argument can be
 * typed (without its dashes); llama.cpp checks it when the router starts the model.
 */
export const COMMON_PARAMS: readonly { key: string; hint: string }[] = [
    { key: 'ctx-size', hint: 'Context length, in tokens' },
    { key: 'n-gpu-layers', hint: 'Layers on the GPU (999: all)' },
    { key: 'device', hint: 'GPUs to use, e.g. CUDA0 or CUDA2,CUDA3' },
    { key: 'split-mode', hint: 'none, layer, row or tensor' },
    { key: 'tensor-split', hint: 'Share per GPU, e.g. 16,16' },
    { key: 'threads', hint: 'CPU threads' },
    { key: 'flash-attn', hint: 'on, off or auto' },
    { key: 'cache-type-k', hint: 'K cache type, e.g. q8_0' },
    { key: 'cache-type-v', hint: 'V cache type, e.g. q8_0' },
    { key: 'batch-size', hint: 'Logical batch size' },
    { key: 'ubatch-size', hint: 'Physical batch size' },
    { key: 'parallel', hint: 'Requests served at once' },
    { key: 'jinja', hint: 'Use the jinja chat template' },
    { key: 'chat-template-file', hint: 'A jinja template file' },
    { key: 'mmproj', hint: 'Vision projector file (.gguf)' },
    { key: 'temp', hint: 'Sampling temperature' },
    { key: 'top-p', hint: 'Top-p sampling' },
    { key: 'top-k', hint: 'Top-k sampling' },
    { key: 'min-p', hint: 'Min-p sampling' },
    { key: 'presence-penalty', hint: 'Presence penalty' },
    { key: 'repeat-penalty', hint: 'Repeat penalty' },
    { key: 'reasoning', hint: 'on, off or auto' },
    { key: 'reasoning-budget', hint: 'Thinking tokens (-1: no limit)' },
    { key: 'reasoning-format', hint: 'none, deepseek or deepseek-legacy' },
    { key: 'spec-type', hint: 'Speculative decoding, e.g. draft-mtp' },
    { key: 'spec-draft-n-max', hint: 'Tokens drafted at a time' },
    { key: 'load-on-startup', hint: 'Load when the router starts' },
    { key: 'no-warmup', hint: 'Skip the warm-up run' },
    { key: 'mlock', hint: 'Keep the model in RAM' },
    { key: 'no-mmap', hint: 'Read the whole model at load' }
];

/**
 * A deep copy of plain data. Not `structuredClone`: the models in the dialog are Vue reactive objects (proxies), which
 * `structuredClone` refuses to copy.
 */
function copyOf<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/** A new, empty model. */
export function blankModel(name = ''): LlamaModel {
    return { name, alias: '', model: '', mmproj: '', notes: '', enabled: true, params: [] };
}

/** A new, empty setting, on. */
export function blankParam(): LlamaParam {
    return { key: '', value: '', enabled: true };
}

/** A new header: a name (in `value`) that separates groups of settings. */
export function blankHeader(name = ''): LlamaParam {
    return { key: '', value: name, enabled: true, header: true };
}

/** The rows that are settings (not headers). */
export function settingCount(params: readonly LlamaParam[]): number {
    return params.filter((param) => !param.header).length;
}

/** Moves the item at `from` to index `to`, in place. Out-of-range indexes change nothing; returns whether it moved. */
export function moveItem<T>(list: T[], from: number, to: number): boolean {
    if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return false;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item!);
    return true;
}

/** A name for a new model that no other has: "New model", "New model 2", … */
export function newName(models: readonly Pick<LlamaModel, 'name'>[], base: string): string {
    const taken = new Set(models.map((model) => model.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

/**
 * A copy of a model under a new name, to try it another way. It starts **off** when the model has an alias, because two
 * models that are on can't share one (llama.cpp would refuse it): turn it on when the original is off.
 */
export function copyModel(model: LlamaModel, models: readonly LlamaModel[]): LlamaModel {
    return { ...copyOf(model), name: newName(models, `${model.name} copy`), enabled: model.enabled && aliasList(model.alias).length === 0 };
}

/** The name a model file suggests: its file name without the folder and `.gguf`. */
export function nameFromFile(file: string): string {
    const name = file.trim().split('/').pop() ?? '';
    return name.replace(/\.(gguf|basalt)$/i, '');
}

/** The index of the model a name (or an alias) points at; -1 when none does. The name wins over an alias. */
export function findModel(models: readonly Pick<LlamaModel, 'name' | 'alias'>[], id: string): number {
    const byName = models.findIndex((model) => model.name === id);
    return byName >= 0 ? byName : models.findIndex((model) => aliasList(model.alias).includes(id));
}

/** What the server says is wrong, by path (`models.0.name`): the first message for each. */
export function issuesByPath(issues: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!Array.isArray(issues)) return out;
    for (const issue of issues as { path?: unknown; message?: unknown }[]) {
        if (!Array.isArray(issue?.path) || typeof issue.message !== 'string') continue;
        const key = issue.path.join('.');
        out[key] ??= issue.message;
    }
    return out;
}

/** The issues under a prefix (`models.2`), for marking a model in the list. */
export function hasIssueUnder(issues: Record<string, string>, prefix: string): boolean {
    return Object.keys(issues).some((key) => key === prefix || key.startsWith(`${prefix}.`));
}

/** A server warning's path (`models[0].model`) in the issues' form (`models.0.model`). */
export function warningPath(path: string): string {
    return path.replace(/\[(\d+)\]/g, '.$1');
}

/** The server's warnings (missing files) by path, in the issues' form, for marking the fields. */
export function warningsByPath(warnings: readonly { path: string; message: string }[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const warning of warnings) out[warningPath(warning.path)] ??= warning.message;
    return out;
}

// A list of settings as INI text (the Rows / INI switch above a model's settings): the lines llama.cpp reads in its section.

/** What applying a list's INI text gave: while there are errors, the rows were left as they were. */
export interface ParamsIniEdit {
    errors: PresetParseIssue[];
    warnings: PresetParseIssue[];
}

/** The settings as INI lines, for the INI view. */
export function paramsIni(params: readonly LlamaParam[]): string {
    return presetParamsIni(params);
}

/**
 * Reads INI text into a list of settings, **in place** (the list is the model's, as the dialog holds it), when it reads.
 * When it doesn't, the list is left as it was and the errors say why, by line.
 */
export function applyParamsIni(params: LlamaParam[], text: string): ParamsIniEdit {
    const parsed = parsePresetParams(text);
    if (parsed.errors.length === 0) params.splice(0, params.length, ...parsed.params);
    return { errors: parsed.errors, warnings: parsed.warnings };
}

/** Whether a model file path starts from the root (or the home folder); otherwise it is relative to the engine's `modelDir`. */
export function isAbsolutePath(value: string): boolean {
    const path = value.trim();
    return path === '' || path.startsWith('/') || path.startsWith('~/');
}

/**
 * Adds the models read from an engine's own file (`api.engine.importPreset`) after the ones here, each renamed if the name
 * is taken, and the shared settings whose name isn't here yet. The names added, in order.
 */
export function mergeImportedModels(into: { global: LlamaParam[]; models: LlamaModel[] }, imported: { global: readonly LlamaParam[]; models: readonly LlamaModel[] }): string[] {
    const names: string[] = [];
    for (const model of imported.models) {
        const added = { ...model, name: newName(into.models, model.name) };
        into.models.push(added);
        names.push(added.name);
    }
    const have = new Set(into.global.map((param) => param.key));
    for (const param of imported.global) if (param.header || !have.has(param.key)) into.global.push(param);
    return names;
}
