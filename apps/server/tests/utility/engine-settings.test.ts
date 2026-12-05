import { describe, expect, it } from 'vitest';

import { cleanBlock, mergeBlock } from '../../src/utility/engine-settings.ts';
import { cloudProvider, cloudTask, isLocalHost } from '../../src/utility/engine.ts';

// Setting an engine field by field (docs/engines.md, Adding and editing engines on the screen), and telling a cloud
// engine from a local one (docs/engines.md, Cloud engines).

const LLAMA = {
    id: 'llama',
    name: 'llama.cpp',
    kind: 'llamacpp',
    url: 'http://127.0.0.1:7001',
    command: '/opt/llama-server',
    args: ['--port', '7001', '--api-key', '${LLAMA_KEY}'],
    apiKey: '${LLAMA_KEY}',
    custom: 1
};

describe('mergeBlock', () => {
    it('sets the dialog’s fields: the others, and the key, stay', () => {
        const next = mergeBlock(LLAMA, { ...LLAMA, name: 'llama.cpp (GPU)', autoStart: true, gateway: true });
        expect(next).toMatchObject({ name: 'llama.cpp (GPU)', autoStart: true, custom: 1, apiKey: '${LLAMA_KEY}' });
        // `gateway: true` is the default: not kept.
        expect(next).not.toHaveProperty('gateway');
    });

    it('removes a field set back to its default or emptied, and the key when it is managed', () => {
        const next = mergeBlock(LLAMA, { id: 'llama', name: 'llama.cpp', kind: 'llamacpp', url: 'http://127.0.0.1:7001', vaultKey: 'llama' }, ['command', 'args', 'apiKey', 'vaultKey']);
        expect(next).not.toHaveProperty('command');
        expect(next).not.toHaveProperty('args');
        expect(next).not.toHaveProperty('apiKey');
        expect(next.vaultKey).toBe('llama');
    });

    it('keeps enabled: false, and removes it when turned back on (on is the default)', () => {
        const off = mergeBlock(LLAMA, { enabled: false }, ['enabled']);
        expect(off.enabled).toBe(false);
        expect(mergeBlock(off, { enabled: true }, ['enabled'])).not.toHaveProperty('enabled');
    });
});

describe('cleanBlock', () => {
    it('leaves out what is not set, in the order a new engine is written', () => {
        expect(Object.keys(cleanBlock({ vaultKey: 'c', url: 'https://api.anthropic.com', args: [], preset: false, id: 'c', name: 'C', kind: 'anthropic' }))).toEqual([
            'id',
            'name',
            'kind',
            'url',
            'vaultKey'
        ]);
    });
});

describe('cloud engines', () => {
    it('tells this machine and the local network from the cloud', () => {
        for (const host of ['localhost', '127.0.0.1', '::1', '[::1]', '10.1.2.3', '172.20.0.1', '192.168.1.50', '169.254.1.1', 'nas', 'box.local', 'gpu.lan', 'fd12::1', '100.100.1.1'])
            expect(isLocalHost(host)).toBe(true);
        for (const host of ['api.openai.com', '8.8.8.8', '172.32.0.1', '2001:db8::1', 'openrouter.ai']) expect(isLocalHost(host)).toBe(false);
    });

    it('names the provider of a cloud engine, and none for a local or managed one', () => {
        expect(cloudProvider({ url: 'https://api.anthropic.com' })).toBe('Anthropic');
        expect(cloudProvider({ url: 'https://api.openai.com' })).toBe('OpenAI');
        expect(cloudProvider({ url: 'https://openrouter.ai/api' })).toBe('OpenRouter');
        expect(cloudProvider({ url: 'https://api.groq.com/openai' })).toBe('Groq');
        expect(cloudProvider({ url: 'https://llm.example.com' })).toBe('llm.example.com');
        expect(cloudProvider({ url: 'http://192.168.1.50:8080' })).toBeNull();
        expect(cloudProvider({ url: 'https://api.openai.com', command: '/bin/proxy' })).toBeNull();
    });

    it('gives an OpenAI list’s models their task by name', () => {
        expect(cloudTask('gpt-5.2')).toBe('chat');
        expect(cloudTask('whisper-1')).toBe('stt');
        expect(cloudTask('gpt-4o-mini-transcribe')).toBe('stt');
        expect(cloudTask('tts-1-hd')).toBe('tts');
        expect(cloudTask('text-embedding-3-large')).toBeNull();
        expect(cloudTask('dall-e-3')).toBeNull();
    });
});
