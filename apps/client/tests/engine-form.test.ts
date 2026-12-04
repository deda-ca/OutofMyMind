import { describe, expect, it } from 'vitest';
import { parseCollapsed, withCollapsed } from '../src/pages/ai/common/engine-collapse.ts';
import {
    ENGINE_PRESETS,
    engineBaseUrl,
    engineErrorText,
    formFromSettings,
    formProblems,
    freeId,
    parseEnv,
    parseLines,
    presetForm,
    settingsFromForm,
    slugify
} from '../src/pages/ai/common/engine-form.ts';

// The engine dialog and the collapsed cards on AI → Engines (docs/engines.md, Adding and editing engines on the screen).

describe('collapsed cards', () => {
    it('reads what was stored, and anything else as none', () => {
        expect(parseCollapsed('["llama","claude"]')).toEqual(['llama', 'claude']);
        expect(parseCollapsed('[1,"basalt"]')).toEqual(['basalt']);
        expect(parseCollapsed('{')).toEqual([]);
        expect(parseCollapsed(null)).toEqual([]);
    });

    it('collapses each engine once, and opens them again', () => {
        expect(withCollapsed(['llama'], ['llama', 'claude'], true)).toEqual(['llama', 'claude']);
        expect(withCollapsed(['llama', 'claude'], ['llama'], false)).toEqual(['claude']);
        expect(withCollapsed(['llama', 'claude'], ['llama', 'claude'], false)).toEqual([]);
    });
});

describe('the dialog’s form', () => {
    it('makes an id from the name, and one not taken', () => {
        expect(slugify('llama.cpp (GPU)')).toBe('llama-cpp-gpu');
        expect(slugify('  Clàude  ')).toBe('claude');
        expect(slugify('x'.repeat(50))).toHaveLength(40);
        expect(freeId('openai', ['openai', 'openai-2'])).toBe('openai-3');
        expect(freeId('claude', ['llama'])).toBe('claude');
    });

    it('fills the form from a preset', () => {
        const anthropic = presetForm(ENGINE_PRESETS.find((preset) => preset.id === 'anthropic')!);
        expect(anthropic).toMatchObject({ id: 'anthropic', name: 'Anthropic', kind: 'anthropic', url: 'https://api.anthropic.com', local: false });
        const llama = presetForm(ENGINE_PRESETS.find((preset) => preset.id === 'llamacpp')!);
        expect(llama).toMatchObject({ id: 'llama-cpp', kind: 'llamacpp', local: true });
        expect(ENGINE_PRESETS.filter((preset) => preset.cloud).map((preset) => preset.id)).toEqual(['openai', 'anthropic', 'compatible']);
    });

    it('reads arguments one per line and the environment as NAME=value', () => {
        expect(parseLines('--port\n7001\n\n--alias  big model \r\n')).toEqual(['--port', '7001', '--alias  big model ']);
        expect(parseEnv('CUDA_VISIBLE_DEVICES=0,1\nKEY=a=b\n\nnope\n=x')).toEqual({ env: { CUDA_VISIBLE_DEVICES: '0,1', KEY: 'a=b' }, bad: [4, 5] });
    });

    it('goes from settings to the form and back, keeping ${NAME} as written', () => {
        const settings = {
            id: 'llama',
            name: 'llama.cpp',
            kind: 'llamacpp' as const,
            url: 'http://127.0.0.1:7001',
            command: '/opt/llama-server',
            args: ['--port', '7001', '--api-key', '${LLAMA_KEY}'],
            env: { CUDA_VISIBLE_DEVICES: '0' },
            preset: true,
            autoStart: '${AUTO}',
            enabled: false,
            gateway: true
        };
        const form = formFromSettings(settings);
        expect(form).toMatchObject({ local: true, args: '--port\n7001\n--api-key\n${LLAMA_KEY}', env: 'CUDA_VISIBLE_DEVICES=0', autoStart: '${AUTO}', enabled: false });
        expect(settingsFromForm(form)).toEqual(settings);
    });

    it('leaves out what only goes with a command for an engine Jarvis doesn’t run', () => {
        const form = { ...formFromSettings({ id: 'lab', name: 'Lab', kind: 'openai', url: 'http://192.168.1.50:8080/ ' }), command: '/bin/x', args: '--port\n1', autoStart: true };
        expect(settingsFromForm(form)).toEqual({ id: 'lab', name: 'Lab', kind: 'openai', url: 'http://192.168.1.50:8080/', enabled: true, gateway: true });
    });

    it('names what is wrong before it is sent', () => {
        const form = formFromSettings({ id: 'Bad Id', name: 'x', kind: 'basalt', url: 'http://127.0.0.1:5554', command: '/run.sh' });
        expect(formProblems({ ...form, env: 'OK=1\nbroken' })).toEqual([{ key: 'ai.engine.idInvalid' }, { key: 'ai.engine.envInvalid', params: { line: 2 } }]);
        expect(formProblems({ ...form, id: 'basalt' })).toEqual([]);
    });
});

describe('the card', () => {
    it('tests a saved engine at the URL the server has', () => {
        expect(engineBaseUrl({ directUrls: { openai: 'https://api.anthropic.com/v1' } })).toBe('https://api.anthropic.com');
    });

    it('says an engine’s error with only the values its text asks for', () => {
        expect(engineErrorText('api.engine.keyRefused', { name: 'Claude', url: 'https://api.anthropic.com', status: 401 })).toBe('Claude refused the API key.');
        expect(engineErrorText('api.engine.unreachable', { name: 'Lab', url: 'http://lab:8080' })).toBe('Lab could not be reached at http://lab:8080.');
        expect(engineErrorText('api.nope.nothing', {})).toBeNull();
    });
});
