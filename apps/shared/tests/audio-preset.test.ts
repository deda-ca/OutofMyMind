import { describe, expect, it } from 'vitest';
import { audioConfig, audioConfigText, audioModelEntry, audioValue, extrasObject, optionOf, parseAudioConfig, type AudioModel, type AudioPresetData } from '../index.ts';

// audio.cpp's server config (docs/engines.md, audio.cpp models): the JSON writer and reader.

const row = (key: string, value = '', enabled = true) => ({ key, value, enabled });
const model = (name: string, fields: Partial<AudioModel> = {}): AudioModel => ({
    name,
    path: `/m/${name}.gguf`,
    family: 'qwen3_asr',
    task: 'asr',
    mode: '',
    notes: '',
    enabled: true,
    params: [],
    extras: '',
    ...fields
});

describe('audioValue', () => {
    it('gives each key the JSON type audio.cpp reads: numbers, flags, and text', () => {
        expect(audioValue('threads', '16')).toBe(16);
        expect(audioValue('threads', 'many')).toBe('many');
        expect(audioValue('lazy', '')).toBe(true);
        expect(audioValue('lazy', 'off')).toBe(false);
        expect(audioValue('backend', '0')).toBe('0');
        expect(audioValue('family', '123')).toBe('123');
        // A key it doesn't know is read as it looks.
        expect(audioValue('speed', '1.2')).toBe(1.2);
        expect(audioValue('other', 'true')).toBe(true);
        expect(audioValue('other', 'fast')).toBe('fast');
    });
});

describe('optionOf', () => {
    it('splits a row of one of the maps, and nothing else', () => {
        expect(optionOf('load_options.language')).toEqual({ map: 'load_options', option: 'language' });
        expect(optionOf('default_request_options.a.b')).toEqual({ map: 'default_request_options', option: 'a.b' });
        expect(optionOf('lazy')).toBeNull();
        expect(optionOf('other.key')).toBeNull();
    });
});

describe('audioConfigText', () => {
    it('writes the server settings, then the models that are on, with maps of text and the model’s own fields first', () => {
        const preset: AudioPresetData = {
            global: [row('port', '5552'), row('threads', '16'), row('lazy_load'), row('device', '1', false), row('cors_origins', '*')],
            extras: '{ "live_ingest": { "idle_timeout_ms": 0 } }',
            models: [
                model('Qwen3-ASR', { mode: 'streaming', params: [row('lazy'), row('default_request_options.language', 'en'), row('default_request_options.seed', '123'), row('slots', '2', false)] }),
                model('Off', { enabled: false }),
                model('Qwen3-TTS', { family: 'qwen3_tts', task: 'tts', extras: '{ "voice_presets": { "a": { "voice_id": "ryan" } } }' })
            ]
        };
        expect(JSON.parse(audioConfigText(preset))).toEqual({
            port: 5552,
            threads: 16,
            lazy_load: true,
            cors_origins: '*',
            live_ingest: { idle_timeout_ms: 0 },
            models: [
                { id: 'Qwen3-ASR', family: 'qwen3_asr', path: '/m/Qwen3-ASR.gguf', task: 'asr', mode: 'streaming', lazy: true, default_request_options: { language: 'en', seed: '123' } },
                { id: 'Qwen3-TTS', family: 'qwen3_tts', path: '/m/Qwen3-TTS.gguf', task: 'tts', voice_presets: { a: { voice_id: 'ryan' } } }
            ]
        });
        expect(Object.keys(audioModelEntry(preset.models[0]!)).slice(0, 5)).toEqual(['id', 'family', 'path', 'task', 'mode']);
        expect(audioConfigText(preset).endsWith('}\n')).toBe(true);
    });

    it('leaves out an empty task and mode, and a row with no key, and lets a later row of a key win', () => {
        const entry = audioModelEntry(model('A', { task: '', params: [row(''), row('busy_timeout_ms', '1'), row('busy_timeout_ms', '2')] }));
        expect(entry).toEqual({ id: 'A', family: 'qwen3_asr', path: '/m/A.gguf', busy_timeout_ms: 2 });
        expect(audioConfig({ global: [], extras: '', models: [] })).toEqual({ models: [] });
    });
});

describe('extrasObject', () => {
    it('reads an object, empty text as none, and anything else as null', () => {
        expect(extrasObject('')).toEqual({});
        expect(extrasObject('{"a":1}')).toEqual({ a: 1 });
        expect(extrasObject('[1]')).toBeNull();
        expect(extrasObject('{')).toBeNull();
    });
});

describe('parseAudioConfig', () => {
    const file = {
        host: '127.0.0.1',
        port: 5552,
        backend: 'cuda',
        threads: 16,
        ui: false,
        lazy_load: true,
        live_ingest: { idle_timeout_ms: 5 },
        models: [
            { id: 'Qwen3-ASR', family: 'qwen3_asr', path: '/m/asr.gguf', task: 'asr', mode: 'streaming', default_request_options: { audio_chunk_seconds: '2' } },
            { id: 'Qwen3-TTS', family: 'qwen3_tts', path: '/m/tts.gguf', task: ['tts', 'clon'], mode: 'offline', speed: '1.2', voice_presets: { a: { voice_id: 'x' } } }
        ]
    };

    it('reads the server settings as rows, what has no row as extras, and each model with its options and extras', () => {
        const read = parseAudioConfig(JSON.stringify(file));
        expect(read.global).toEqual([row('host', '127.0.0.1'), row('port', '5552'), row('backend', 'cuda'), row('threads', '16'), row('ui', 'false'), row('lazy_load')]);
        expect(JSON.parse(read.extras)).toEqual({ live_ingest: { idle_timeout_ms: 5 } });
        expect(read.models[0]).toMatchObject({
            name: 'Qwen3-ASR',
            path: '/m/asr.gguf',
            family: 'qwen3_asr',
            task: 'asr',
            mode: 'streaming',
            enabled: true,
            params: [row('default_request_options.audio_chunk_seconds', '2')],
            extras: ''
        });
        // A task that is a list is read as its first item, and said so.
        expect(read.models[1]).toMatchObject({ task: 'tts', params: [row('speed', '1.2')] });
        expect(JSON.parse(read.models[1]!.extras)).toEqual({ voice_presets: { a: { voice_id: 'x' } } });
        expect(read.warnings).toEqual(['Qwen3-TTS: "task" is a list, which audio.cpp ignores: read as "tts"']);
    });

    it('writes back what it read, apart from the list task', () => {
        const again = JSON.parse(audioConfigText(parseAudioConfig(JSON.stringify(file))));
        expect(again).toEqual({ ...file, models: [file.models[0], { ...file.models[1], task: 'tts', speed: 1.2 }] });
    });

    it('leaves out a model that is not an object, has no id, or has a mode it does not know, and says so', () => {
        const read = parseAudioConfig(JSON.stringify({ models: [1, { family: 'x' }, { id: 'A', mode: 'fast' }] }));
        expect(read.models.map((item) => [item.name, item.mode])).toEqual([['A', '']]);
        expect(read.warnings).toHaveLength(3);
    });

    it('refuses text that is not a JSON object', () => {
        expect(() => parseAudioConfig('')).toThrow();
        expect(() => parseAudioConfig('[]')).toThrow();
        expect(() => parseAudioConfig('{')).toThrow();
    });
});
