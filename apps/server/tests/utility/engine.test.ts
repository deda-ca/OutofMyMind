import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkEngines, engineSpec, engineUrls, parseModels, readEnginesFile, specHash, splitModelRef } from '../../src/utility/engine.ts';
import { EnginesFileSchema } from '../../src/types/index.ts';

// The engines file and the engine kinds (docs/engines.md).

let dir: string;
let file: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-engines-'));
    file = path.join(dir, 'engines.jsonc');
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (text: string) => fs.writeFileSync(file, text);

describe('readEnginesFile', () => {
    it('reads no file as no engines, with no issue', () => {
        expect(readEnginesFile(file)).toEqual({ exists: false, data: { engines: [] }, issues: [] });
    });

    it('reads JSONC, fills the defaults and replaces ${NAME}', () => {
        write(`{
            // A comment, and a trailing comma.
            "defaultModel": "llama/qwen3-8b",
            "engines": [
                { "id": "llama", "name": "llama.cpp", "kind": "llamacpp", "url": "http://127.0.0.1:7001/",
                  "command": "/opt/llama/llama-server", "args": ["--port", "7001"], "apiKey": "\${KEY}" },
            ],
        }`);
        const read = readEnginesFile(file, { KEY: 'secret' });
        expect(read.issues).toEqual([]);
        const engine = read.data!.engines[0]!;
        expect(engine).toMatchObject({ url: 'http://127.0.0.1:7001', apiKey: 'secret', autoStart: false, gateway: true, env: {}, models: [], startTimeout: 300_000 });
        expect(read.data!.defaultModel).toBe('llama/qwen3-8b');
    });

    it('reports invalid JSON, an unset variable, unknown keys, bad values and duplicate ids', () => {
        write('{ "engines": [ ');
        expect(readEnginesFile(file).issues[0]).toMatchObject({ path: '', level: 'error' });

        write('{ "engines": [{ "id": "a", "name": "A", "kind": "openai", "url": "http://x", "apiKey": "${NOPE}" }] }');
        expect(readEnginesFile(file, {}).issues[0]!.message).toContain('NOPE');

        write('{ "engine": [], "engines": [{ "id": "Bad Id", "name": "A", "kind": "vllm", "url": "ftp://x" }] }');
        const read = readEnginesFile(file);
        expect(read.data).toBeNull();
        expect(read.issues.map((issue) => issue.path).sort()).toEqual(['', 'engines[0].id', 'engines[0].kind', 'engines[0].url']);
        expect(read.issues.find((issue) => issue.path === '')!.message).toBe('Unknown key: engine');

        // Checked once the rest is valid.
        write('{ "engines": [{ "id": "b", "name": "B", "kind": "openai", "url": "http://x" }, { "id": "b", "name": "B2", "kind": "openai", "url": "http://y" }] }');
        expect(readEnginesFile(file).issues).toEqual([{ path: 'engines[1].id', message: 'Another engine is "b" already', level: 'error' }]);
    });

    it('warns about references to missing engines and a port args never mention', () => {
        write(`{
            "defaultModel": "nope/model",
            "voice": { "stt": "audio/Qwen3-ASR", "tts": "gone/tts" },
            "engines": [
                { "id": "audio", "name": "audio.cpp", "kind": "audiocpp", "url": "http://127.0.0.1:5455", "command": "/a", "args": ["--config", "x.json"] },
                { "id": "basalt", "name": "Basalt", "kind": "basalt", "url": "http://127.0.0.1:5554", "command": "/b", "args": ["--port", "5554"] }
            ]
        }`);
        const read = readEnginesFile(file);
        expect(read.data).not.toBeNull();
        expect(read.issues.map((issue) => [issue.path, issue.level])).toEqual([
            ['defaultModel', 'warning'],
            ['voice.tts', 'warning'],
            ['engines[0].url', 'warning']
        ]);
    });
});

describe('the engine helpers', () => {
    const engine = (fields: Record<string, unknown>) => EnginesFileSchema.parse({ engines: [{ id: 'e', name: 'E', kind: 'basalt', url: 'http://127.0.0.1:9', ...fields }] }).engines[0]!;

    it('splits a model reference at the first slash', () => {
        expect(splitModelRef('llama/unsloth/Qwen3-8B-GGUF')).toEqual({ engine: 'llama', model: 'unsloth/Qwen3-8B-GGUF' });
    });

    it('builds the OpenAI and Anthropic base URLs', () => {
        expect(engineUrls('http://h:1', ['openai', 'anthropic'])).toEqual({ openai: 'http://h:1/v1', anthropic: 'http://h:1' });
        expect(engineUrls('http://h:1', ['openai'])).toEqual({ openai: 'http://h:1/v1', anthropic: null });
    });

    it("runs from the command's folder unless cwd is set, and hashes what it runs", () => {
        expect(engineSpec(engine({ command: '/opt/basalt/run.sh' })).cwd).toBe('/opt/basalt');
        expect(engineSpec(engine({ command: 'basalt' })).cwd).toBeUndefined();
        expect(engineSpec(engine({ command: '/opt/basalt/run.sh', cwd: '/srv' })).cwd).toBe('/srv');
        const a = specHash(engineSpec(engine({ command: '/x', env: { A: '1', B: '2' } })));
        expect(specHash(engineSpec(engine({ command: '/x', env: { B: '2', A: '1' } })))).toBe(a);
        expect(specHash(engineSpec(engine({ command: '/x', env: { A: '1', B: '3' } })))).not.toBe(a);
    });

    it("doesn't warn about a port given with = or host:port", () => {
        const file = EnginesFileSchema.parse({
            engines: [
                { id: 'a', name: 'A', kind: 'openai', url: 'http://127.0.0.1:8080', command: '/a', args: ['--port=8080'] },
                { id: 'b', name: 'B', kind: 'openai', url: 'http://127.0.0.1:8081', command: '/b', args: ['--listen', '127.0.0.1:8081'] }
            ]
        });
        expect(checkEngines(file)).toEqual([]);
    });
});

describe('parseModels', () => {
    it("reads OpenAI's list, llama.cpp's and Basalt's status, a loaded flag and a task", () => {
        expect(
            parseModels({
                object: 'list',
                data: [
                    { id: 'qwen3-8b', status: { value: 'loaded', args: [] } },
                    { id: 'gemma', status: { value: 'unloaded' } },
                    { id: 'plain' },
                    { id: 'asr', loaded: true, task: 'asr' },
                    { id: 'tts', task: 'tts', status: 'loading' },
                    { name: 'no-id' },
                    { nothing: true }
                ]
            })
        ).toEqual([
            { id: 'qwen3-8b', state: 'loaded', task: null },
            { id: 'gemma', state: 'unloaded', task: null },
            { id: 'plain', state: null, task: null },
            { id: 'asr', state: 'loaded', task: 'stt' },
            { id: 'tts', state: 'loading', task: 'tts' },
            { id: 'no-id', state: null, task: null }
        ]);
    });

    it('reads nothing from an answer that is not a list', () => {
        expect(parseModels(null)).toEqual([]);
        expect(parseModels({ data: 'x' })).toEqual([]);
    });
});
