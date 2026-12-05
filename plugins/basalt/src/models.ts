import os from 'node:os';
import path from 'node:path';

import type { EngineModelParam, EngineModelSetup, EngineModelsData, EngineModelsDefinition, EngineModelsImported } from '@jarvis/plugin';

// Basalt's models, set up on AI → Engines → Models in the same dialog as llama.cpp's (docs/engine-plugins.md, Basalt), and
// the file they make: Basalt's `version: 2` JSON (its src/docs/configuration/models.md), read with `--config <file>`.
//
// - The shared settings are its `engine` block; a setting named `server.<name>` goes to its `server` block.
// - Each model that is On is an entry: `model` (absolute), `alias`, then its settings that are On, in order.
// - A value is written as Basalt's reader wants it: a flag (no value) and `true` as true, `false` as false (its switches
//   take only booleans), a number as a number, the rest as text. Two settings of one key that are On make a list (a flag
//   given several values).
// - Basalt serves a model by its alias, and one with none by the name stored in its file, which Jarvis can't know: so the
//   alias is always written, the model's name when it has none.

/** The prefix of a shared setting that goes to Basalt's `server` block. */
const SERVER = 'server.';

/** The settings whose value is a file or a folder: Basalt reads them relative to its file; Jarvis writes them absolute. */
const FILE_KEYS = ['tokenizer', 'image-dir', `${SERVER}image-dir`];

/** Where Basalt listens: the engine's arguments and URL say it, so the file doesn't. */
const LISTEN_KEYS = new Set(['host', 'port']);

/** A JSON value of Basalt's file. */
type Value = string | number | boolean | (string | number)[];

/** A setting's value as Basalt's reader wants it. */
function jsonValue(value: string): string | number | boolean {
    const text = value.trim();
    if (text === '' || text.toLowerCase() === 'true') return true;
    if (text.toLowerCase() === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
    return text;
}

/** The settings that are On as an object, in order: a key given twice is a list. */
function block(params: readonly EngineModelParam[]): Record<string, Value> {
    const out: Record<string, Value> = {};
    for (const param of params) {
        if (param.header || !param.enabled) continue;
        const value = jsonValue(param.value);
        const had = out[param.key];
        if (had === undefined) out[param.key] = value;
        else if (typeof value !== 'boolean' && typeof had !== 'boolean') out[param.key] = [...(Array.isArray(had) ? had : [had]), value];
        else out[param.key] = value;
    }
    return out;
}

/** Basalt's file: the shared settings (`engine`, and `server.` ones to `server`), and the models that are On. */
function basaltFile(models: EngineModelsData): string {
    const engine = block(models.global.filter((param) => !param.key.startsWith(SERVER)));
    const server = block(models.global.filter((param) => param.key.startsWith(SERVER)).map((param) => ({ ...param, key: param.key.slice(SERVER.length) })));
    const entries = models.models.filter((model) => model.enabled).map((model) => ({ model: model.model, alias: served(model), ...block(model.params) }));
    const file: Record<string, unknown> = { version: 2 };
    if (Object.keys(server).length > 0) file.server = server;
    if (Object.keys(engine).length > 0) file.engine = engine;
    file.models = entries;
    return `${JSON.stringify(file, null, 4)}\n`;
}

/** The id Basalt serves a model by: its alias, else its name (written as its alias). */
function served(model: EngineModelSetup): string {
    return model.alias.trim() || model.name;
}

/** A key as Basalt reads it: lower-case, `_` as `-`, without leading dashes. */
function basaltKey(key: string): string {
    return key.trim().toLowerCase().replace(/_/g, '-').replace(/^-+/, '');
}

/** What Basalt would refuse, or Jarvis sets itself: said before the file is written. */
function check(models: EngineModelsData): string[] {
    const problems: string[] = [];
    const rows = (params: readonly EngineModelParam[], where: string, shared: boolean) => {
        for (const param of params) {
            if (param.header) continue;
            const key = basaltKey(param.key);
            const name = key.startsWith(SERVER) ? key.slice(SERVER.length) : key;
            if (/^api-?key/.test(name)) problems.push(`${where}: ${param.key}: Basalt takes its key only on the command line (the engine’s arguments, --api-key)`);
            else if (key === 'version') problems.push(`${where}: version: Jarvis writes it`);
            else if (name === 'engine-bin') problems.push(`${where}: ${param.key}: basalt serve sets it`);
            else if (key.startsWith(SERVER) && !shared) problems.push(`${where}: ${param.key}: a server setting is shared: put it in Shared settings`);
            else if (key.startsWith(SERVER) && LISTEN_KEYS.has(name)) problems.push(`${where}: ${param.key}: the engine’s arguments and URL say where it listens`);
        }
    };
    rows(models.global, 'Shared settings', true);
    for (const model of models.models) rows(model.params, model.name, false);
    return problems;
}

/** A path as Basalt reads it from its file: `~/` is the home folder, anything else relative starts from the file's folder. */
function fromFile(value: string, folder: string): string {
    if (value === '') return value;
    return path.resolve(folder, value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value);
}

/** One value of Basalt's file as rows: true is a flag, a list several rows (`gpu`'s numbers one row, as Basalt joins them). */
function rowsOf(key: string, value: unknown, where: string, folder: string, fileKeys: ReadonlySet<string>): EngineModelParam[] {
    if (key === 'gpu' || key === 'gpu-share') {
        if (Array.isArray(value)) return [{ key, value: value.join(','), enabled: true }];
    }
    if (Array.isArray(value)) return value.flatMap((item) => rowsOf(key, item, where, folder, fileKeys));
    if (value === true) return [{ key, value: '', enabled: true }];
    if (value === false) return [{ key, value: 'false', enabled: true }];
    if (typeof value === 'number') return [{ key, value: String(value), enabled: true }];
    if (typeof value === 'string') return [{ key, value: fileKeys.has(key) ? fromFile(value, folder) : value, enabled: true }];
    throw new Error(`${where}.${key}: expected a string, a number, true or false, or a list of them`);
}

/** An object of Basalt's file, or an error naming it. */
function object(value: unknown, where: string): Record<string, unknown> {
    if (value === undefined) return {};
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`"${where}" must be an object`);
    return value as Record<string, unknown>;
}

/** Reads Basalt's own file (`basalt_config.json`) into models: every path absolute from its folder, as Basalt reads them. */
function importFile(text: string, file: string): EngineModelsImported {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        throw new Error(`Not JSON: ${(error as Error).message}`);
    }
    const root = object(raw, 'the file');
    if (root.version !== 2) throw new Error('Basalt’s config of version 2 only ("version": 2), with its models in "models"');
    if (!Array.isArray(root.models)) throw new Error('"models" must be a list of models');
    const folder = path.dirname(file);
    const keys = new Set(FILE_KEYS);
    const warnings: string[] = [];

    const global: EngineModelParam[] = [];
    for (const [key, value] of Object.entries(object(root.server, 'server'))) {
        const name = basaltKey(key);
        if (LISTEN_KEYS.has(name)) {
            warnings.push(`server.${name} was left out: the engine’s arguments and URL say where it listens`);
            continue;
        }
        global.push(...rowsOf(`${SERVER}${name}`, value, 'server', folder, keys));
    }
    for (const [key, value] of Object.entries(object(root.engine, 'engine'))) global.push(...rowsOf(basaltKey(key), value, 'engine', folder, keys));

    const names = new Set<string>();
    const models = root.models.map((entry, index): EngineModelSetup => {
        const where = `models[${index}]`;
        const fields = object(entry, where);
        if (typeof fields.model !== 'string' || fields.model.trim() === '') throw new Error(`${where}: "model" names the model file`);
        const modelFile = fromFile(fields.model.trim(), folder);
        let name = typeof fields.alias === 'string' && fields.alias.trim() ? fields.alias.trim() : '';
        if (!name) {
            name = path.basename(modelFile).replace(/\.basalt$/, '');
            warnings.push(`${where} has no alias: named "${name}" here, and served by that name from now on`);
        }
        if (names.has(name.toLowerCase())) throw new Error(`${where}: another model is "${name}" already`);
        names.add(name.toLowerCase());
        const params = Object.entries(fields)
            .filter(([key]) => !['model', 'alias'].includes(basaltKey(key)))
            .flatMap(([key, value]) => rowsOf(basaltKey(key), value, where, folder, keys));
        // Its alias is its name: an alias of its own would be the same, which the dialog refuses.
        return { name, alias: '', model: modelFile, mmproj: '', notes: '', enabled: true, params };
    });
    return { global, models, warnings };
}

/** Basalt's models (docs/engine-plugins.md): its JSON file, read with `--config`. */
export const BASALT_MODELS: EngineModelsDefinition = {
    extension: 'json',
    file: basaltFile,
    args: (file) => ['--config', file],
    fileKeys: FILE_KEYS,
    aliases: 'one',
    served,
    check,
    import: importFile
};
