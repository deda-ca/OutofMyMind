import { describe, expect, it, vi } from 'vitest';
import { ApiError, type EngineListView, type VoiceListView } from '@jarvis/api';
import { createVoiceSettings, speedKeyStep, ttsCount } from '../src/pages/ai/common/voice-settings.ts';
import { nextSpeed } from '../src/pages/assistant/common/conversation.ts';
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

describe('reading speed keys', () => {
    it('Shift+[ slows down and Shift+] speeds up, by the key; anything else is not a step', () => {
        const key = (code: string, shiftKey: boolean) => ({ code, shiftKey }) as KeyboardEvent;
        expect(speedKeyStep(key('BracketLeft', true))).toBe(-1);
        expect(speedKeyStep(key('BracketRight', true))).toBe(1);
        expect(speedKeyStep(key('BracketRight', false))).toBe(0);
        expect(speedKeyStep(key('KeyA', true))).toBe(0);
    });

    it('steps through the offered speeds, stops at either end, and steps from a speed set elsewhere', () => {
        expect(nextSpeed(1, 1)).toBe(1.1);
        expect(nextSpeed(1.5, 1)).toBe(1.75);
        expect(nextSpeed(1, -1)).toBe(0.9);
        expect(nextSpeed(2, 1)).toBe(2);
        expect(nextSpeed(0.8, -1)).toBe(0.8);
        expect(nextSpeed(1.25, 1)).toBe(1.3);
        expect(nextSpeed(1.25, -1)).toBe(1.2);
    });

    it('saves the next speed, and calls nothing at the end', async () => {
        const api = fake();
        const settings = createVoiceSettings(api);
        await settings.load();
        await settings.stepSpeed(1);
        expect(settings.state.speed).toBe(1.3);
        expect(api.voice.choose).toHaveBeenLastCalledWith({ speed: 1.3 });
        settings.state.speed = 2;
        api.voice.choose.mockClear();
        await settings.stepSpeed(1);
        expect(api.voice.choose).not.toHaveBeenCalled();
    });
});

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
