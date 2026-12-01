import { describe, expect, it, vi } from 'vitest';
import { ApiError, type EngineListView, type VoiceListView } from '@jarvis/api';
import { createVoiceSettings, ttsCount } from '../src/pages/ai/common/voice-settings.ts';

const view: VoiceListView = { dir: '/v', voices: [], model: null, defaultModel: 'llama/tts', voice: 'zoe', speed: 1.2 };
const engines = { engines: [], defaultModel: null } as unknown as EngineListView;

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
