import { describe, expect, it } from 'vitest';
import type { AudioImported, AudioModel } from '@jarvis/api';
import { audioNameFromFile, blankAudioModel, copyAudioModel, extrasInvalid, globalJson, mergeImported, modelJson } from '../src/pages/ai/common/audio-preset.ts';

// The audio.cpp models dialog's logic (docs/engines.md, audio.cpp models).

const model = (name: string, fields: Partial<AudioModel> = {}): AudioModel => ({ ...blankAudioModel(name), path: '/m/a.gguf', family: 'qwen3_asr', ...fields });

describe('audio preset helpers', () => {
    it('names a model from its file, without folder or extension', () => {
        expect(audioNameFromFile(' /m/Qwen3-ASR-1.7B-Q8_0.gguf ')).toBe('Qwen3-ASR-1.7B-Q8_0');
        expect(audioNameFromFile('weights.safetensors')).toBe('weights');
    });

    it('copies a model by value, under the new name', () => {
        const original = model('A', { params: [{ key: 'lazy', value: '', enabled: true }] });
        const copy = copyAudioModel(original, 'A copy');
        copy.params[0]!.enabled = false;
        expect(copy.name).toBe('A copy');
        expect(original.params[0]!.enabled).toBe(true);
    });

    it('shows a model, and the server settings, as the JSON they make', () => {
        expect(JSON.parse(modelJson(model('A', { task: 'asr', params: [{ key: 'slots', value: '2', enabled: true }] })))).toEqual({
            id: 'A',
            family: 'qwen3_asr',
            path: '/m/a.gguf',
            task: 'asr',
            slots: 2
        });
        expect(JSON.parse(globalJson({ global: [{ key: 'threads', value: '4', enabled: true }], extras: '{"ui":false}' }))).toEqual({ threads: 4, ui: false });
    });

    it('tells extras that are not an object', () => {
        expect([extrasInvalid(''), extrasInvalid('{}'), extrasInvalid('[]'), extrasInvalid('{"a"')]).toEqual([false, false, true, true]);
    });

    it('adds imported models under free names, and only the server settings it has no row for', () => {
        const into = { global: [{ key: 'threads', value: '8', enabled: true }], models: [model('Qwen3-TTS')] };
        const imported: AudioImported = {
            global: [
                { key: 'threads', value: '16', enabled: true },
                { key: 'backend', value: 'cuda', enabled: true }
            ],
            extras: '',
            models: [model('Qwen3-TTS'), model('Qwen3-ASR')],
            warnings: []
        };
        expect(mergeImported(into, imported)).toEqual(['Qwen3-TTS 2', 'Qwen3-ASR']);
        expect(into.models.map((item) => item.name)).toEqual(['Qwen3-TTS', 'Qwen3-TTS 2', 'Qwen3-ASR']);
        expect(into.global).toEqual([
            { key: 'threads', value: '8', enabled: true },
            { key: 'backend', value: 'cuda', enabled: true }
        ]);
    });
});
