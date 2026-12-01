// llama.cpp's router preset (docs/engines.md, llama.cpp models): the models and their settings, and the INI file the router
// reads (`--models-preset`). The server writes the file and the client shows and edits it as text, so the writer and the
// reader are here, in one place, and plain functions of plain data.

/**
 * One row of a model's settings: a setting, or a header that separates groups of them. A setting is a llama-server
 * argument without its dashes (`ctx-size`) and its value (empty for a flag); off, it is a comment in the file. A header
 * (`header: true`) has no argument: its `value` is its name, written as a `## Name` comment.
 */
export interface PresetParam {
    key: string;
    value: string;
    enabled: boolean;
    header?: boolean;
}

/**
 * One model of the router. Its `name` is its identity in Jarvis and the INI section (what the router reports as its `id`);
 * its `alias` is llama.cpp's `alias` argument: another name a client may ask for (empty for none; several, comma-separated).
 */
export interface PresetModel {
    name: string;
    alias: string;
    model: string;
    /** No longer edited: a vision projector is an ordinary `mmproj` setting. Older saved models may still have one; the server moves it into the settings when it reads them. Always empty from the dialog and the INI. */
    mmproj: string;
    notes: string;
    /** Off: kept, but left out of the file. */
    enabled: boolean;
    params: PresetParam[];
}

/** The shared settings (`[*]`) and the models. */
export interface PresetData {
    global: PresetParam[];
    models: PresetModel[];
}

/** The comment at the top of the file Jarvis writes. */
export const PRESET_COMMENT = '; Written by Jarvis from AI → Engines → Models (docs/engines.md). Changes made here are overwritten.';

/** The arguments that are a model's own fields, not settings: the file and its alias (and their short forms). Everything else, `mmproj` too, is a setting. */
export const PRESET_FIELD_KEYS: Readonly<Record<string, 'model' | 'alias'>> = { m: 'model', model: 'model', a: 'alias', alias: 'alias' };

/**
 * The arguments whose value is a file (long and short forms). Jarvis checks these files exist (when a preset is saved, and
 * before the engine starts), and a value starting `./` or `../` is relative to the folder of the model's .gguf.
 */
export const PRESET_PATH_KEYS: ReadonlySet<string> = new Set([
    'mmproj',
    'mm',
    'model-draft',
    'md',
    'model-vocoder',
    'mv',
    'chat-template-file',
    'lora',
    'control-vector',
    'grammar-file',
    'json-schema-file'
]);

/** Whether a path is written relative to the model file's folder: `./x` or `../x`. */
export function isModelRelative(value: string): boolean {
    return value.startsWith('./') || value.startsWith('../');
}

/** The names in an alias field: comma-separated, trimmed, none empty. */
export function aliasList(alias: string): string[] {
    return alias
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '');
}

/** One row as an INI line: a header is a `## Name` comment; a setting off is a comment, and a flag with no value is `true`. */
function iniLine(param: PresetParam): string {
    if (param.header) return param.value === '' ? '##' : `## ${param.value}`;
    return `${param.enabled ? '' : '; '}${param.key} = ${param.value === '' ? 'true' : param.value}`;
}

/**
 * The preset as llama.cpp reads it: `version = 1`, the shared settings under `[*]`, then a section per model that is on,
 * named by its `name`, with its notes as comments, its file, projector and alias, and its settings in order.
 */
export function presetIni(preset: PresetData): string {
    const lines = ['version = 1', PRESET_COMMENT];
    if (preset.global.length > 0) lines.push('', '[*]', ...preset.global.map(iniLine));
    for (const model of preset.models) {
        if (!model.enabled) continue;
        lines.push('', `[${model.name}]`);
        for (const note of model.notes.split('\n')) if (note.trim()) lines.push(`; ${note.trim()}`);
        lines.push(`model = ${model.model}`);
        if (model.mmproj) lines.push(`mmproj = ${model.mmproj}`);
        if (aliasList(model.alias).length > 0) lines.push(`alias = ${aliasList(model.alias).join(',')}`);
        lines.push(...model.params.map(iniLine));
    }
    return `${lines.join('\n')}\n`;
}

/**
 * What llama.cpp would actually read from an INI: the text without its comment lines (`;` or `#`: the notes, the headers,
 * and the settings that are off). That is what tells whether a running router is out of date, so a change to a header or a
 * note doesn't ask for a restart.
 */
export function presetEffective(text: string): string {
    return text
        .split('\n')
        .filter((line) => !/^\s*[;#]/.test(line))
        .join('\n');
}

/** A problem found while reading an INI, by line (from 1). */
export interface PresetParseIssue {
    line: number;
    message: string;
}

/** What reading an INI gives: the preset, and what could not be read (`errors`) or was left out (`warnings`). */
export interface PresetParsed extends PresetData {
    errors: PresetParseIssue[];
    warnings: PresetParseIssue[];
}

const KEY = /^-*([A-Za-z0-9][A-Za-z0-9_.-]*)$/;
const PAIR = /^-*([A-Za-z0-9][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;

/** A value as a row holds it: `true` is how a flag is written, so it is read back as a flag (empty). */
function flagValue(value: string): string {
    return value.toLowerCase() === 'true' ? '' : value;
}

/**
 * Reads an INI into a preset: `[*]` (and anything before the first section) is the shared settings, every other section
 * is a model named by it. Inside a section:
 * - `key = value` is a setting, or a model field (`model` and `alias`, and their short forms `m` and `a`);
 * - a bare `key` is a flag; `-` or `--` before a key is dropped;
 * - `## Name` is a header;
 * - `; key = value` (or `#`) is a setting that is off;
 * - any other comment is a note, kept in the model's notes (so a note that reads like `key = value` is a setting that is off).
 *
 * `version = 1` is skipped. A line that is none of these is an error, and the rest is still read.
 */
export function parsePresetIni(text: string): PresetParsed {
    const result: PresetParsed = { global: [], models: [], errors: [], warnings: [] };
    let model: PresetModel | null = null;
    let target = result.global;
    const names = new Set<string>();
    const lines = text.split(/\r?\n/);

    for (let index = 0; index < lines.length; index++) {
        const number = index + 1;
        const line = lines[index]!.trim();
        if (line === '') continue;

        const section = /^\[(.*)\]$/.exec(line);
        if (section) {
            const name = section[1]!.trim();
            if (name === '*') {
                model = null;
                target = result.global;
            } else if (name === '') {
                result.errors.push({ line: number, message: 'A section needs a name: [Name]' });
                model = null;
                target = [];
            } else {
                if (names.has(name.toLowerCase())) result.errors.push({ line: number, message: `Another model is called "${name}" already` });
                names.add(name.toLowerCase());
                model = { name, alias: '', model: '', mmproj: '', notes: '', enabled: true, params: [] };
                result.models.push(model);
                target = model.params;
            }
            continue;
        }

        if (line.startsWith('##')) {
            target.push({ key: '', value: line.replace(/^#+/, '').trim(), enabled: true, header: true });
            continue;
        }

        if (/^[;#]/.test(line)) {
            const body = line.replace(/^[;#]+/, '').trim();
            const pair = PAIR.exec(body);
            if (pair) {
                if (PRESET_FIELD_KEYS[pair[1]!] && model) result.warnings.push({ line: number, message: `A commented-out ${pair[1]} line is ignored` });
                else target.push({ key: pair[1]!, value: flagValue(pair[2]!.trim()), enabled: false });
            } else if (model && body !== '') {
                model.notes += (model.notes ? '\n' : '') + body;
            }
            continue;
        }

        const pair = PAIR.exec(line);
        if (pair) {
            const key = pair[1]!;
            const value = pair[2]!.trim();
            const field = PRESET_FIELD_KEYS[key];
            if (!model && key === 'version') continue;
            if (field && model) model[field] = value;
            else target.push({ key, value: flagValue(value), enabled: true });
            continue;
        }

        const bare = KEY.exec(line);
        if (bare) {
            if (PRESET_FIELD_KEYS[bare[1]!] && model) result.errors.push({ line: number, message: `${bare[1]} needs a value: ${bare[1]} = …` });
            else target.push({ key: bare[1]!, value: '', enabled: true });
            continue;
        }

        result.errors.push({ line: number, message: 'Expected "key = value", a [section], or a ; comment' });
    }
    return result;
}

/** One list of settings (a model's, or the shared ones) as INI lines: the text a model's INI view shows. */
export function presetParamsIni(params: readonly PresetParam[]): string {
    return params.length === 0 ? '' : `${params.map(iniLine).join('\n')}\n`;
}

/** What reading one list of settings gives. */
export interface PresetParamsParsed {
    params: PresetParam[];
    errors: PresetParseIssue[];
    warnings: PresetParseIssue[];
}

/**
 * Reads one list of settings back from its INI lines (a model's INI view): the lines of one section, without the section.
 * Read as `parsePresetIni` reads a section's body, except that `[section]` lines and the model's own fields (`model`,
 * `alias`, which have their own boxes) are errors, and a comment that isn't a setting is dropped with a warning (notes have
 * their own box too).
 */
export function parsePresetParams(text: string): PresetParamsParsed {
    const result: PresetParamsParsed = { params: [], errors: [], warnings: [] };
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
        const number = index + 1;
        const line = lines[index]!.trim();
        if (line === '') continue;
        if (/^\[.*\]$/.test(line)) {
            result.errors.push({ line: number, message: 'No [sections] here: these are one model’s settings' });
            continue;
        }
        if (line.startsWith('##')) {
            result.params.push({ key: '', value: line.replace(/^#+/, '').trim(), enabled: true, header: true });
            continue;
        }
        if (/^[;#]/.test(line)) {
            const pair = PAIR.exec(line.replace(/^[;#]+/, '').trim());
            if (pair && !PRESET_FIELD_KEYS[pair[1]!]) result.params.push({ key: pair[1]!, value: flagValue(pair[2]!.trim()), enabled: false });
            else result.warnings.push({ line: number, message: 'A comment that isn’t a setting is dropped: use Notes' });
            continue;
        }
        const pair = PAIR.exec(line) ?? KEY.exec(line);
        if (pair) {
            const key = pair[1]!;
            if (PRESET_FIELD_KEYS[key]) result.errors.push({ line: number, message: `${key} has its own box above` });
            else result.params.push({ key, value: flagValue((pair[2] ?? '').trim()), enabled: true });
            continue;
        }
        result.errors.push({ line: number, message: 'Expected "key = value", a ## header, or a ; comment' });
    }
    return result;
}
