import { describe, expect, it, vi } from 'vitest';
import { ApiError, type EngineListView, type VoiceListView } from '@jarvis/api';
import { createVoiceSettings, ttsCount } from '../src/pages/ai/common/voice-settings.ts';
import { DEFAULT_WAIT } from '../src/components/waiting-lines.ts';

const view: VoiceListView = { dir: '/v', voices: [], model: null, defaultModel: 'llama/tts', voice: 'zoe', speed: 1.2, stt: null, sttDefault: null, wait: DEFAULT_WAIT };
const model = (ref: string, task: 'chat' | 'stt' | 'tts' | null, listens: boolean) => ({
    ref,
    id: ref.split('/')[1],
    name: ref.split('/')[1],
    aliases: [],
    task,
    state: null,
    source: 'engine',
    enabled: null,
    loadOnStartup: null,
    listens
});
const engines = {
    engines: [
        { id: 'audio', name: 'audio.cpp', status: 'running', models: [model('audio/r2t2', 'stt', true), model('audio/qwen-asr', 'stt', false), model('audio/tts', 'tts', false)] },
        { id: 'llama', name: 'llama.cpp', status: 'running', models: [model('llama/voxtral', 'chat', true), model('llama/qwen', 'chat', false)] }
    ],
    defaultModel: null
} as unknown as EngineListView;

function fake() {
    return {
        voice: { list: vi.fn(async () => view), choose: vi.fn(async () => ({ success: true as const })) },
        engine: { list: vi.fn(async () => engines) }
    };
}

describe('createVoiceSettings', () => {
    it('loads what speaks, and the model is the default until one is chosen', async () => {
        const api = fake();
        const settings = createVoiceSettings(api);
        await settings.load();
        expect(settings.state).toMatchObject({ voice: 'zoe', speed: 1.2, ttsChoice: null, ttsDefault: 'llama/tts', loaded: true });
        expect(settings.speaker()).toBe('llama/tts');
        await settings.chooseTts('kokoro/tts');
        expect(api.voice.choose).toHaveBeenCalledWith({ model: 'kokoro/tts' });
        expect(settings.speaker()).toBe('kokoro/tts');
        await settings.chooseSpeed(1.5);
        expect(api.voice.choose).toHaveBeenLastCalledWith({ speed: 1.5 });
        expect(ttsCount([])).toBe(0);
    });

    it('lists the models that can listen, and the one that listens is chosen, else none', async () => {
        const api = fake();
        const settings = createVoiceSettings(api);
        await settings.load();
        expect(settings.state.sttModels.map((group) => [group.engine, group.models.map((item) => item.ref)])).toEqual([
            ['audio', ['audio/r2t2']],
            ['llama', ['llama/voxtral']]
        ]);
        expect(settings.listener()).toBeNull();
        await settings.chooseStt('llama/voxtral');
        expect(api.voice.choose).toHaveBeenLastCalledWith({ stt: 'llama/voxtral' });
        expect(settings.listener()).toBe('llama/voxtral');
    });

    it('goes back and says why when a choice is refused', async () => {
        const api = fake();
        api.voice.choose.mockRejectedValueOnce(new ApiError(404, 'api.voice.notFound', { params: { name: 'x' } }));
        const settings = createVoiceSettings(api);
        await settings.load();
        await settings.chooseVoice('x');
        expect(settings.state.voice).toBe('zoe');
        expect(settings.state.error).not.toBe('');
    });
});
