// audio.cpp's server config (docs/engines.md, audio.cpp models): the models and their settings, and the JSON file the
// server reads (`audiocpp_server --config`). Like the llama.cpp preset, the server writes the file and the client shows it,
// so the writer and the reader are here, in one place, and plain functions of plain data. The rows are `PresetParam`s too
// (a key, a value, On or Off), except that the key is a JSON key and there are no headers: a JSON object has no comments.

import type { PresetParam } from './preset.ts';

/** The mode of a model. */
export type AudioMode = '' | 'offline' | 'streaming';

/** One model of the audio.cpp server. Its `name` is its `id` in the file: what a client asks for (`model`). */
export interface AudioModel {
    name: string;
    /** The model file (`path` in the file). */
    path: string;
    /** The model family audio.cpp loads it as (`family`): see its `model_specs/` folder. */
    family: string;
    /** What it does (`task`): `asr`, `tts`, … One string: audio.cpp ignores a list. */
    task: string;
    /** `offline` (whole file) or `streaming`; empty for audio.cpp's default (offline). */
    mode: AudioMode;
    /** Kept here only: JSON has no comments. */
    notes: string;
    /** Off: kept, but left out of the file. */
    enabled: boolean;
    /** The other settings: a model key (`lazy`, `slots`), or an option of a map (`load_options.x`, `session_options.x`, `default_request_options.x`). */
    params: PresetParam[];
    /** More keys as JSON text, an object: what has no row (`voice_presets`, `default_voice_preset`, `live_ingest`). Empty for none. */
    extras: string;
}

/** The server settings (top-level keys of the file), their extras, and the models. */
export interface AudioPresetData {
    global: PresetParam[];
    /** More top-level keys as JSON text, an object (`live_ingest`, `frontend_options`). Empty for none. */
    extras: string;
    models: AudioModel[];
}

/** The `task` values audio.cpp's command line knows (the server keeps the text as it is). */
export const AUDIO_TASKS: readonly string[] = ['asr', 'tts', 'clon', 'vdes', 'vc', 's2s', 'align', 'spk', 'svc', 'vad', 'diar', 'sep', 'gen', 'midi'];

/** The two modes of a model. */
export const AUDIO_MODES: readonly AudioMode[] = ['offline', 'streaming'];

/** The keys of a model that are its own fields, not rows. */
export const AUDIO_FIELD_KEYS: ReadonlySet<string> = new Set(['id', 'path', 'family', 'task', 'mode']);

/** The keys whose value is a map of text (`load_options.language = en`): a row `<map>.<option>` is written inside it. */
export const AUDIO_OPTION_MAPS: readonly string[] = ['load_options', 'session_options', 'default_request_options'];

/** Rows whose value is a whole number. */
export const AUDIO_NUMBER_KEYS: ReadonlySet<string> = new Set(['port', 'device', 'threads', 'busy_timeout_ms', 'max_loaded_models', 'idle_unload_ms', 'min_free_memory_mb', 'slots']);

/** Rows that are on or off: a bare one (no value) is on. */
export const AUDIO_BOOL_KEYS: ReadonlySet<string> = new Set(['lazy', 'lazy_load', 'ui', 'ui_management', 'log_request_body']);

/** Rows whose value is always text, even when it looks like something else. */
export const AUDIO_TEXT_KEYS: ReadonlySet<string> = new Set(['host', 'backend', 'cors_origins', 'frontend_listener']);

/** Rows whose value is a file or folder: written absolute. A relative one is read from the config file's folder by audio.cpp, which is not where the models are. */
export const AUDIO_PATH_KEYS: ReadonlySet<string> = new Set(['voice_dir', 'model_spec_override']);

/** What the row key is, in the settings of a model: its map and option (`load_options.language`), or null for a plain key. */
export function optionOf(key: string): { map: string; option: string } | null {
    const dot = key.indexOf('.');
    if (dot < 1) return null;
    const map = key.slice(0, dot);
    return AUDIO_OPTION_MAPS.includes(map) ? { map, option: key.slice(dot + 1) } : null;
}

/** A row's value as the JSON value it stands for: a number or flag where the key is one, else text; any other key is read as it looks. */
export function audioValue(key: string, value: string): string | number | boolean {
    const text = value.trim();
    if (AUDIO_BOOL_KEYS.has(key)) return text === '' ? true : !['false', '0', 'off', 'no'].includes(text.toLowerCase());
    if (AUDIO_NUMBER_KEYS.has(key)) return text !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
    if (AUDIO_FIELD_KEYS.has(key) || AUDIO_TEXT_KEYS.has(key) || AUDIO_PATH_KEYS.has(key)) return text;
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (text !== '' && String(Number(text)) === text) return Number(text);
    return text;
}

/** The inverse, for a value read from a file: a flag with no value (`true`) is written as an empty value, as the llama rows do. */
function rowValue(key: string, value: unknown): string {
    if (typeof value === 'boolean') return value && AUDIO_BOOL_KEYS.has(key) ? '' : String(value);
    return String(value);
}

/** The text of an `extras` box as an object, or null when it is empty or isn't one. */
export function extrasObject(text: string): Record<string, unknown> | null {
    if (text.trim() === '') return {};
    try {
        const value: unknown = JSON.parse(text);
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

/** The rows that are On as the object they make: option rows go inside their map, and a later row of a key wins. */
export function audioRowsObject(params: readonly PresetParam[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const param of params) {
        if (param.header || !param.enabled || param.key === '') continue;
        const option = optionOf(param.key);
        if (option) {
            const map = (out[option.map] ??= {}) as Record<string, string>;
            map[option.option] = param.value.trim();
        } else {
            out[param.key] = audioValue(param.key, param.value);
        }
    }
    return out;
}

/** One model as its entry in the file. Its own fields come first, then its rows, then its extras. */
export function audioModelEntry(model: AudioModel): Record<string, unknown> {
    const entry: Record<string, unknown> = { id: model.name, family: model.family, path: model.path };
    if (model.task !== '') entry.task = model.task;
    if (model.mode !== '') entry.mode = model.mode;
    return { ...entry, ...audioRowsObject(model.params), ...extrasObject(model.extras) };
}

/** The file's content: the server settings, then `models` (only the ones that are On). */
export function audioConfig(preset: AudioPresetData): Record<string, unknown> {
    return { ...audioRowsObject(preset.global), ...extrasObject(preset.extras), models: preset.models.filter((model) => model.enabled).map(audioModelEntry) };
}

/** The file as text. */
export function audioConfigText(preset: AudioPresetData): string {
    return `${JSON.stringify(audioConfig(preset), null, 2)}\n`;
}

/** What reading a config file gives: the preset, and what was left out (`warnings`). */
export interface AudioParsed extends AudioPresetData {
    warnings: string[];
}

/** An object's keys as rows (a map's options as `map.option`), except `skip`. Objects with no row go to `extras`. */
function pushRows(target: PresetParam[], object: Record<string, unknown>, skip: ReadonlySet<string>, extras: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(object)) {
        if (skip.has(key)) continue;
        if (AUDIO_OPTION_MAPS.includes(key) && value !== null && typeof value === 'object' && !Array.isArray(value)) {
            for (const [option, item] of Object.entries(value as Record<string, unknown>)) target.push({ key: `${key}.${option}`, value: String(item), enabled: true });
        } else if (value !== null && typeof value === 'object') {
            extras[key] = value;
        } else if (value !== null) {
            target.push({ key, value: rowValue(key, value), enabled: true });
        }
    }
}

/** `{}` as nothing, an object as indented JSON. */
function extrasText(extras: Record<string, unknown>): string {
    return Object.keys(extras).length === 0 ? '' : JSON.stringify(extras, null, 2);
}

/**
 * Reads an audio.cpp config file into a preset: the top-level keys are the server settings (the ones with no row, such as
 * `live_ingest`, go to the extras), and each item of `models` is a model, On. A `task` that is a list (the old file Jarvis
 * replaces had one, which audio.cpp ignores) is read as its first item, and said so. Anything that is not an object, or a
 * model without an `id`, is left out with a warning. Throws on text that is not a JSON object.
 */
export function parseAudioConfig(text: string): AudioParsed {
    const root = extrasObject(text);
    if (root === null || text.trim() === '') throw new Error('Expected a JSON object');
    const result: AudioParsed = { global: [], extras: '', models: [], warnings: [] };
    const extras: Record<string, unknown> = {};
    pushRows(result.global, root, new Set(['models']), extras);
    result.extras = extrasText(extras);

    const list = root.models;
    if (list !== undefined && !Array.isArray(list)) result.warnings.push('"models" is not a list: no models were read');
    (Array.isArray(list) ? list : []).forEach((item, index) => {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            result.warnings.push(`models[${index}] is not an object: left out`);
            return;
        }
        const entry = item as Record<string, unknown>;
        if (typeof entry.id !== 'string' || entry.id.trim() === '') {
            result.warnings.push(`models[${index}] has no "id": left out`);
            return;
        }
        let task = typeof entry.task === 'string' ? entry.task : '';
        if (Array.isArray(entry.task)) {
            task = typeof entry.task[0] === 'string' ? entry.task[0] : '';
            result.warnings.push(`${entry.id}: "task" is a list, which audio.cpp ignores: read as "${task}"`);
        }
        const modelExtras: Record<string, unknown> = {};
        const params: PresetParam[] = [];
        pushRows(params, entry, new Set([...AUDIO_FIELD_KEYS, ...(Array.isArray(entry.task) ? ['task'] : [])]), modelExtras);
        let mode: AudioMode = '';
        if (entry.mode === 'offline' || entry.mode === 'streaming') mode = entry.mode;
        else if (entry.mode !== undefined) result.warnings.push(`${entry.id}: "mode" is not offline or streaming: left out`);
        result.models.push({
            name: entry.id.trim(),
            path: typeof entry.path === 'string' ? entry.path : '',
            family: typeof entry.family === 'string' ? entry.family : '',
            task,
            mode,
            notes: '',
            enabled: true,
            params,
            extras: extrasText(modelExtras)
        });
    });
    return result;
}
