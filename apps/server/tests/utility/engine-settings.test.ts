import { describe, expect, it } from 'vitest';

import { engineBlocks, removeEngineBlock, setEngineBlock } from '../../src/utility/engine-settings.ts';
import { cloudProvider, cloudTask, isLocalHost } from '../../src/utility/engine.ts';

// Writing the engines' block of the config file (docs/engines.md, How the file is written), and telling a cloud engine
// from a local one (docs/engines.md, Cloud engines).

const FILE = `// Jarvis's settings.
{
    "port": 6080,
    "ai": {
        // The model a new conversation uses.
        "defaultModel": "llama/qwen3-8b",
        "engines": [
            {
                "id": "llama", // the slug
                "name": "llama.cpp",
                "kind": "llamacpp",
                // Where it listens.
                "url": "http://127.0.0.1:7001",
                "command": "/opt/llama-server",
                "args": ["--port", "7001", "--api-key", "\${LLAMA_KEY}"],
                "apiKey": "\${LLAMA_KEY}",
                "custom": 1
            },
            {
                "id": "lab",
                "name": "Lab box",
                "kind": "openai",
                "url": "http://192.168.1.50:8080"
            }
        ]
    }
}
`;

describe('engineBlocks', () => {
    it('reads the blocks as written, with no ${NAME} resolved', () => {
        const blocks = engineBlocks(FILE)!;
        expect(blocks.map((block) => block.id)).toEqual(['llama', 'lab']);
        expect(blocks[0]!.apiKey).toBe('${LLAMA_KEY}');
        expect(engineBlocks('{}')).toEqual([]);
        expect(engineBlocks('{ "ai": { "engines": 3 } }')).toBeNull();
        expect(engineBlocks('{ nope')).toBeNull();
    });
});

describe('setEngineBlock', () => {
    it('changes a block field by field: comments, other fields and the other engines stay', () => {
        const next = setEngineBlock(FILE, 0, {
            id: 'llama',
            name: 'llama.cpp (GPU)',
            kind: 'llamacpp',
            url: 'http://127.0.0.1:7001',
            command: '/opt/llama-server',
            args: ['--port', '7001', '--api-key', '${LLAMA_KEY}'],
            autoStart: true,
            gateway: true
        });
        expect(next).toContain("// Jarvis's settings.");
        expect(next).toContain('// The model a new conversation uses.');
        expect(next).toContain('"id": "llama", // the slug');
        expect(next).toContain('// Where it listens.');
        expect(next).toContain('"name": "llama.cpp (GPU)"');
        // A field the screen doesn't own, and the key, are left alone.
        expect(next).toContain('"custom": 1');
        expect(next).toContain('"apiKey": "${LLAMA_KEY}"');
        const blocks = engineBlocks(next)!;
        expect(blocks[0]).toMatchObject({ autoStart: true, custom: 1 });
        // `gateway: true` is the default: not written.
        expect(blocks[0]).not.toHaveProperty('gateway');
        expect(blocks[1]).toEqual({ id: 'lab', name: 'Lab box', kind: 'openai', url: 'http://192.168.1.50:8080' });
    });

    it('removes a field set back to its default or emptied, and the key when it is managed', () => {
        const next = setEngineBlock(FILE, 0, { id: 'llama', name: 'llama.cpp', kind: 'llamacpp', url: 'http://127.0.0.1:7001', vaultKey: 'llama' }, ['command', 'args', 'apiKey', 'vaultKey']);
        const block = engineBlocks(next)![0]!;
        expect(block).not.toHaveProperty('command');
        expect(block).not.toHaveProperty('args');
        expect(block).not.toHaveProperty('apiKey');
        expect(block.vaultKey).toBe('llama');
        expect(next).not.toContain('LLAMA_KEY');
    });

    it('adds a block at the end, and makes the list when there is none', () => {
        const added = setEngineBlock(FILE, null, { id: 'claude', name: 'Claude', kind: 'anthropic', url: 'https://api.anthropic.com', vaultKey: 'claude', args: [], preset: false });
        const blocks = engineBlocks(added)!;
        expect(blocks.map((block) => block.id)).toEqual(['llama', 'lab', 'claude']);
        expect(blocks[2]).toEqual({ id: 'claude', name: 'Claude', kind: 'anthropic', url: 'https://api.anthropic.com', vaultKey: 'claude' });
        expect(added).toContain('// Where it listens.');

        const fresh = setEngineBlock('{\n    // mine\n    "port": 6080\n}\n', null, { id: 'gpt', name: 'OpenAI', kind: 'openai', url: 'https://api.openai.com' });
        expect(fresh).toContain('// mine');
        expect(engineBlocks(fresh)).toEqual([{ id: 'gpt', name: 'OpenAI', kind: 'openai', url: 'https://api.openai.com' }]);
    });

    it('writes enabled: false, and removes it when turned back on (on is the default)', () => {
        const off = setEngineBlock(FILE, 1, { enabled: false }, ['enabled']);
        expect(engineBlocks(off)![1]).toEqual({ id: 'lab', name: 'Lab box', kind: 'openai', url: 'http://192.168.1.50:8080', enabled: false });
        expect(off).toContain('// Where it listens.');
        const on = setEngineBlock(off, 1, { enabled: true }, ['enabled']);
        expect(engineBlocks(on)![1]).not.toHaveProperty('enabled');
        // A save from the dialog with the switch on writes nothing either.
        const saved = setEngineBlock(FILE, 1, { id: 'lab', name: 'Lab box', kind: 'openai', url: 'http://192.168.1.50:8080', enabled: true });
        expect(engineBlocks(saved)![1]).not.toHaveProperty('enabled');
    });

    it('removes a block, keeping the rest', () => {
        const next = removeEngineBlock(FILE, 0);
        expect(engineBlocks(next)!.map((block) => block.id)).toEqual(['lab']);
        expect(next).toContain('// The model a new conversation uses.');
        expect(() => removeEngineBlock(FILE, 5)).toThrow();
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
