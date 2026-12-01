import { audioModelEntry, audioRowsObject, extrasObject, type AudioPresetData } from '@jarvis/shared';
import type { AudioImported, AudioModel, AudioParam } from '@jarvis/api';
import { newName } from './llama-preset.ts';

// The audio.cpp models dialog's logic (docs/engines.md, audio.cpp models), kept out of the component so it can be tested.
// The JSON itself is written and read by `@jarvis/shared`, the same code the server writes the file with. The helpers the
// llama.cpp dialog shares (`newName`, `issuesByPath`, …) are in `llama-preset.ts`.

/** Settings offered while typing a key in the server settings: the keys of audio.cpp's server config that are rows. */
export const SERVER_PARAMS: readonly { key: string; hint: string }[] = [
    { key: 'backend', hint: 'cuda, cpu, hip, vulkan or metal' },
    { key: 'device', hint: 'The device number on that backend' },
    { key: 'threads', hint: 'CPU threads' },
    { key: 'lazy_load', hint: 'Load a model on its first request, not at start' },
    { key: 'max_loaded_models', hint: 'Models kept loaded (0: no limit)' },
    { key: 'idle_unload_ms', hint: 'Unload idle models after this long (0: never)' },
    { key: 'min_free_memory_mb', hint: 'Refuse a load below this much free memory (0: off)' },
    { key: 'busy_timeout_ms', hint: 'Fail a request after the model was busy this long (0: never)' },
    { key: 'cors_origins', hint: '* or empty' },
    { key: 'voice_dir', hint: 'A folder of reference voices (.wav files)' },
    { key: 'model_spec_override', hint: 'A file or folder that overrides the model specs' },
    { key: 'ui', hint: 'Serve audio.cpp’s own web page' },
    { key: 'log_request_body', hint: 'Log request bodies (debugging)' }
];

/** Settings offered while typing a key in a model: its own keys, and the options its family reads (see its `model_specs/` file). */
export const MODEL_PARAMS: readonly { key: string; hint: string }[] = [
    { key: 'lazy', hint: 'Load on its first request' },
    { key: 'busy_timeout_ms', hint: 'This model’s busy timeout (0: never)' },
    { key: 'slots', hint: 'Requests at once (1-16); needs --parallel-jobs in the engine’s arguments' },
    { key: 'default_request_options.language', hint: 'Language used unless the request names one' },
    { key: 'default_request_options.seed', hint: 'A fixed seed' },
    { key: 'default_request_options.temperature', hint: 'Sampling temperature' },
    { key: 'default_request_options.instruct', hint: 'A voice described in words (Qwen3-TTS)' },
    { key: 'default_request_options.voice_id', hint: 'A built-in voice (Qwen3-TTS)' },
    { key: 'default_request_options.audio_chunk_duration_sec', hint: 'Seconds of audio per chunk (Qwen3-ASR)' },
    { key: 'session_options.attention', hint: 'mixed, auto, eager or flash' },
    { key: 'session_options.perf_mode', hint: 'off, flash_attention or cuda_perf' },
    { key: 'session_options.kv_cache_type', hint: 'f32 or f16' },
    { key: 'session_options.lora', hint: 'A LoRA file' },
    { key: 'load_options.<option>', hint: 'An option the loader reads' }
];

/** The families audio.cpp ships specs for that Jarvis is used with. Any family in its `model_specs/` folder can be typed. */
export const FAMILIES: readonly string[] = ['qwen3_asr', 'qwen3_tts', 'breeze_tts'];

/** A new, empty model. */
export function blankAudioModel(name = ''): AudioModel {
    return { name, path: '', family: '', task: '', mode: '', notes: '', enabled: true, params: [], extras: '' };
}

/** A new, empty setting, on. */
export function blankAudioParam(): AudioParam {
    return { key: '', value: '', enabled: true };
}

/** A copy of a model under `name`, to try it another way beside the original. */
export function copyAudioModel(model: AudioModel, name: string): AudioModel {
    return { ...(JSON.parse(JSON.stringify(model)) as AudioModel), name };
}

/** A name from a model file: its file name without the folder and extension. */
export function audioNameFromFile(file: string): string {
    const name = file.trim().split('/').pop() ?? '';
    return name.replace(/\.(gguf|bin|safetensors)$/i, '');
}

/** The settings that are On, as indented JSON: what the settings box shows for the server settings. Just the text, as written. */
export function globalJson(preset: Pick<AudioPresetData, 'global' | 'extras'>): string {
    return `${JSON.stringify({ ...audioRowsObject(preset.global), ...extrasObject(preset.extras) }, null, 2)}\n`;
}

/** A model as its entry in the file (paths as typed), as indented JSON. Off: the entry is still shown, because it is what it would be. */
export function modelJson(model: AudioModel): string {
    return `${JSON.stringify(audioModelEntry(model), null, 2)}\n`;
}

/** Whether extras text can't be read as an object: it blocks saving, with the server's reason in its own words. */
export function extrasInvalid(text: string): boolean {
    return extrasObject(text) === null;
}

/**
 * Adds what an imported file holds to the dialog's models, which are changed in place. Models take free names (an imported
 * `Qwen3-TTS` beside one called that becomes `Qwen3-TTS 2`). Server settings are added only where the dialog has no row of
 * that key: what is already set up wins. Returns the names the models got. (The server's extras are the dialog's to keep or take.)
 */
export function mergeImported(into: { global: AudioParam[]; models: AudioModel[] }, imported: AudioImported): string[] {
    const names: string[] = [];
    for (const model of imported.models) {
        const added = { ...model, name: newName(into.models, model.name) };
        into.models.push(added);
        names.push(added.name);
    }
    const have = new Set(into.global.map((param) => param.key));
    for (const param of imported.global) if (!have.has(param.key)) into.global.push(param);
    return names;
}
