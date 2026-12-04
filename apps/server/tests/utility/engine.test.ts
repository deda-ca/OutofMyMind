import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    checkAi,
    engineErrorText,
    engineSpec,
    engineUrls,
    effortFields,
    loadsOnStartup,
    parseChatChunk,
    parseContextSize,
    parseEffortLevels,
    parseModels,
    speechBody,
    sseData,
    presetFiles,
    readAiSettings,
    resolvePresetPaths,
    specHash,
    splitModelRef,
    withLoadOnStartup
} from '../../src/utility/engine.ts';
import { EngineEntrySchema, LlamaPresetUpdateSchema, VoiceWaitSchema, normalizePreset, type LlamaPresetStored } from '../../src/types/index.ts';

// The engine settings in the config file, and the engine kinds (docs/engines.md).

let dir: string;
let file: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-engines-'));
    file = path.join(dir, 'config.jsonc');
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (text: string) => fs.writeFileSync(file, text);
/** A config file with this `ai` section. */
const writeAi = (ai: unknown) => write(JSON.stringify({ port: 6080, ai }));

describe('readAiSettings', () => {
    it('reads a config file with no ai section as no engines', () => {
        write('{ "port": 6080 }');
        expect(readAiSettings(file)).toMatchObject({ issues: [], data: { engines: [], voice: { ttsOptions: {}, sttOptions: {} } } });
    });

    it('reads JSONC, fills the defaults and replaces ${NAME}', () => {
        write(`{
            // A comment, and a trailing comma.
            "ai": {
                "defaultModel": "llama/qwen3-8b",
                "engines": [
                    { "id": "llama", "name": "llama.cpp", "kind": "llamacpp", "url": "http://127.0.0.1:7001/",
                      "command": "/opt/llama/llama-server", "args": ["--port", "7001"], "apiKey": "\${KEY}" },
                ],
            },
        }`);
        const read = readAiSettings(file, { KEY: 'secret' });
        expect(read.issues).toEqual([]);
        const engine = read.data!.engines[0]!;
        expect(engine).toMatchObject({ url: 'http://127.0.0.1:7001', apiKey: 'secret', enabled: true, autoStart: false, gateway: true, preset: false, env: {}, startTimeout: 300_000 });
        expect(read.data!.defaultModel).toBe('llama/qwen3-8b');
    });

    it('accepts a yes/no string for a switch (from a ${NAME}), like the rest of the config', () => {
        writeAi({ engines: [{ id: 'a', name: 'A', kind: 'openai', url: 'http://x', autoStart: '${AUTO}' }] });
        expect(readAiSettings(file, { AUTO: 'yes' }).data!.engines[0]!.autoStart).toBe(true);
    });

    it('reports invalid JSON, an unset variable, unknown keys, bad values and duplicate ids, by path in the config file', () => {
        write('{ "ai": { "engines": [ ');
        expect(readAiSettings(file).issues[0]).toMatchObject({ path: '', level: 'error' });

        writeAi({ engines: [{ id: 'a', name: 'A', kind: 'openai', url: 'http://x', apiKey: '${NOPE}' }] });
        expect(readAiSettings(file, {}).issues[0]!.message).toContain('NOPE');

        writeAi({ engine: [], engines: [{ id: 'Bad Id', name: 'A', kind: 'vllm', url: 'ftp://x' }] });
        const read = readAiSettings(file);
        expect(read.data).toBeNull();
        expect(read.issues.map((issue) => issue.path).sort()).toEqual(['ai', 'ai.engines[0].id', 'ai.engines[0].kind', 'ai.engines[0].url']);
        expect(read.issues.find((issue) => issue.path === 'ai')!.message).toBe('Unknown key: engine');

        // Checked once the rest is valid.
        writeAi({
            engines: [
                { id: 'b', name: 'B', kind: 'openai', url: 'http://x' },
                { id: 'b', name: 'B2', kind: 'openai', url: 'http://y' }
            ]
        });
        expect(readAiSettings(file).issues).toEqual([{ path: 'ai.engines[1].id', message: 'Another engine is "b" already', level: 'error' }]);
    });

    it('warns about references to missing engines and a port args never mention', () => {
        writeAi({
            defaultModel: 'nope/model',
            voice: { stt: 'audio/Qwen3-ASR', tts: 'gone/tts' },
            engines: [
                { id: 'audio', name: 'audio.cpp', kind: 'audiocpp', url: 'http://127.0.0.1:5455', command: '/a', args: ['--config', 'x.json'] },
                { id: 'basalt', name: 'Basalt', kind: 'basalt', url: 'http://127.0.0.1:5554', command: '/b', args: ['--port', '5554'] }
            ]
        });
        const read = readAiSettings(file);
        expect(read.data).not.toBeNull();
        expect(read.issues.map((issue) => [issue.path, issue.level])).toEqual([
            ['ai.defaultModel', 'warning'],
            ['ai.voice.tts', 'warning'],
            ['ai.engines[0].url', 'warning']
        ]);
    });

    it('allows a preset only on a llamacpp engine with a command', () => {
        const read = (engine: Record<string, unknown>) => {
            writeAi({ engines: [{ id: 'e', name: 'E', url: 'http://x', ...engine }] });
            return readAiSettings(file).issues.map((issue) => issue.path);
        };
        expect(read({ kind: 'basalt', command: '/b', preset: true })).toEqual(['ai.engines[0].preset']);
        expect(read({ kind: 'llamacpp', preset: true })).toEqual(['ai.engines[0].preset']);
        expect(read({ kind: 'llamacpp', command: '/l', preset: true })).toEqual([]);
    });
});

describe('the engine helpers', () => {
    const engine = (fields: Record<string, unknown>) => EngineEntrySchema.parse({ id: 'e', name: 'E', kind: 'basalt', url: 'http://127.0.0.1:9', ...fields });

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
        const ai = {
            defaultModel: undefined,
            voice: { ttsOptions: {}, sttOptions: {}, wait: VoiceWaitSchema.parse({}) },
            engines: [
                engine({ id: 'a', url: 'http://127.0.0.1:8080', command: '/a', args: ['--port=8080'] }),
                engine({ id: 'b', url: 'http://127.0.0.1:8081', command: '/b', args: ['--listen', '127.0.0.1:8081'] })
            ]
        };
        expect(checkAi(ai)).toEqual([]);
    });

    it('is on by default, and warns about a default or voice model on an engine turned off', () => {
        expect(engine({}).enabled).toBe(true);
        expect(engine({ enabled: 'no' }).enabled).toBe(false);
        const ai = {
            defaultModel: 'off/qwen',
            voice: { stt: 'on/asr', tts: 'off/tts', ttsOptions: {}, sttOptions: {}, wait: VoiceWaitSchema.parse({}) },
            engines: [engine({ id: 'on' }), engine({ id: 'off', enabled: false })]
        };
        expect(checkAi(ai)).toEqual([
            { path: 'ai.defaultModel', message: expect.stringContaining('"off" is disabled'), level: 'warning' },
            { path: 'ai.voice.tts', message: expect.stringContaining('"off" is disabled'), level: 'warning' }
        ]);
    });

    it('adds --models-preset after the arguments of a preset engine only, and a different preset text is a different hash', () => {
        const preset = engine({ kind: 'llamacpp', command: '/l/llama-server', args: ['--port', '5550'], preset: true });
        const plain = engine({ kind: 'llamacpp', command: '/l/llama-server', args: ['--port', '5551'] });
        expect(engineSpec(preset, '/d/engines/llama.ini').args).toEqual(['--port', '5550', '--models-preset', '/d/engines/llama.ini']);
        expect(engineSpec(plain, '/d/engines/plain.ini').args).toEqual(['--port', '5551']);
        const spec = engineSpec(preset, '/x.ini');
        expect(specHash(spec, 'a')).not.toBe(specHash(spec, 'b'));
    });
});

describe('parseModels', () => {
    it("reads OpenAI's list, llama.cpp's and Basalt's status, the router's aliases, a loaded flag and a task", () => {
        expect(
            parseModels({
                object: 'list',
                data: [
                    { id: 'qwen3-8b', aliases: ['fast', 'q'], status: { value: 'loaded', args: [] } },
                    { id: 'gemma', status: { value: 'unloaded' } },
                    { id: 'plain' },
                    { id: 'asr', loaded: true, task: 'asr' },
                    { id: 'tts', task: 'tts', status: 'loading' },
                    { name: 'no-id' },
                    { nothing: true }
                ]
            })
        ).toEqual([
            { id: 'qwen3-8b', aliases: ['fast', 'q'], state: 'loaded', task: null, listens: false },
            { id: 'gemma', aliases: [], state: 'unloaded', task: null, listens: false },
            { id: 'plain', aliases: [], state: null, task: null, listens: false },
            { id: 'asr', aliases: [], state: 'loaded', task: 'stt', listens: true },
            { id: 'tts', aliases: [], state: 'loading', task: 'tts', listens: false },
            { id: 'no-id', aliases: [], state: null, task: null, listens: false }
        ]);
    });

    it("takes a model that only writes audio for a voice (llama.cpp's output_modalities)", () => {
        expect(
            parseModels({
                data: [
                    { id: 'Qwen3-TTS', architecture: { input_modalities: ['text', 'audio'], output_modalities: ['audio'] } },
                    { id: 'omni', architecture: { output_modalities: ['text', 'audio'] } },
                    { id: 'qwen', architecture: { output_modalities: ['text'] } }
                ]
            }).map((model) => [model.id, model.task])
        ).toEqual([
            ['Qwen3-TTS', 'tts'],
            ['omni', null],
            ['qwen', null]
        ]);
    });

    it('marks the models that can be dictated to: a speech-to-text model not offline, or one with audio input (not a voice)', () => {
        expect(
            parseModels({
                data: [
                    { id: 'r2t2', task: 'asr', mode: 'streaming' },
                    { id: 'qwen-asr', task: 'asr', mode: 'offline' },
                    { id: 'other-stt', task: 'transcription' },
                    { id: 'voxtral-realtime', architecture: { input_modalities: ['text', 'audio'], output_modalities: ['text'] } },
                    { id: 'Qwen3-TTS', architecture: { input_modalities: ['text', 'audio'], output_modalities: ['audio'] } },
                    { id: 'vision', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }
                ]
            }).map((model) => [model.id, model.listens])
        ).toEqual([
            ['r2t2', true],
            ['qwen-asr', false],
            ['other-stt', true],
            ['voxtral-realtime', true],
            ['Qwen3-TTS', false],
            ['vision', false]
        ]);
    });

    it('reads nothing from an answer that is not a list', () => {
        expect(parseModels(null)).toEqual([]);
        expect(parseModels({ data: 'x' })).toEqual([]);
    });
});

describe('the llama.cpp preset rules', () => {
    const param = (key: string, value = '', enabled = true) => ({ key, value, enabled });
    const header = (value: string) => ({ key: '', value, enabled: true, header: true });
    const model = (name: string, fields: Record<string, unknown> = {}) => ({ name, alias: '', model: `/m/${name}.gguf`, mmproj: '', notes: '', enabled: true, params: [], ...fields });
    const issues = (input: unknown) => LlamaPresetUpdateSchema.safeParse(input).error?.issues.map((issue) => issue.path.join('.')) ?? [];

    it('trims what the dialog sends, drops the dashes of a key, and keeps a header and its place', () => {
        const parsed = LlamaPresetUpdateSchema.parse({
            global: [param(' --ctx-size ', ' 8192 ')],
            models: [model(' Qwen ', { alias: ' fast ', model: ' /m/q.gguf ', params: [header('  GPU '), param('-ngl', '999')] })]
        });
        expect(parsed.global).toEqual([param('ctx-size', '8192')]);
        expect(parsed.models[0]).toMatchObject({ name: 'Qwen', alias: 'fast', model: '/m/q.gguf' });
        expect(parsed.models[0]!.params).toEqual([header('GPU'), param('ngl', '999')]);
    });

    it('refuses what would break the INI: a setting with a space or a line break, brackets in a name, no model file', () => {
        expect(issues({ global: [param('ctx size', '1')], models: [] })).toEqual(['global.0.key']);
        expect(issues({ global: [param('c', '1\n[evil]')], models: [] })).toEqual(['global.0.value']);
        expect(issues({ global: [], models: [model('a]b')] })).toEqual(['models.0.name']);
        expect(issues({ global: [], models: [model('A', { alias: 'x;y' })] })).toEqual(['models.0.alias']);
        expect(issues({ global: [], models: [model('A', { model: '  ' })] })).toEqual(['models.0.model']);
    });

    it('refuses a header with an argument, a setting with none, or a header name on two lines', () => {
        expect(issues({ global: [{ ...header('x'), key: 'ctx' }], models: [] })).toEqual(['global.0.key']);
        expect(issues({ global: [{ key: '', value: '1', enabled: true }], models: [] })).toEqual(['global.0.key']);
        expect(issues({ global: [header('a\nb')], models: [] })).toEqual(['global.0.value']);
    });

    it('keeps names unique whatever the case, and refuses model and alias as settings', () => {
        expect(issues({ global: [], models: [model('Same'), model('same')] })).toEqual(['models.1.name']);
        for (const key of ['model', 'm', 'alias', 'a']) {
            expect(issues({ global: [], models: [model('A', { params: [param(key, '/x')] })] })).toEqual(['models.0.params.0.key']);
            expect(issues({ global: [param(key, 'x')], models: [] })).toEqual(['global.0.key']);
        }
    });

    it('lets variants share an alias while only one is on, and refuses a clash between models that are on', () => {
        // The use case: the same model set up several ways, tried one at a time.
        expect(issues({ global: [], models: [model('Qwen-a', { alias: 'Qwen' }), model('Qwen-b', { alias: 'Qwen', enabled: false }), model('Qwen-c', { alias: 'Qwen', enabled: false })] })).toEqual(
            []
        );
        expect(issues({ global: [], models: [model('Qwen-a', { alias: 'Qwen' }), model('Qwen-b', { alias: 'Qwen' })] })).toEqual(['models.0.alias', 'models.1.alias']);
        // An alias that is another model's name, or the model's own.
        expect(issues({ global: [], models: [model('A', { alias: 'B' }), model('B')] })).toEqual(['models.0.alias']);
        expect(issues({ global: [], models: [model('A', { alias: 'A' })] })).toEqual(['models.0.alias']);
        // Several, comma-separated; each is checked. A model that is off clashes with nothing.
        expect(issues({ global: [], models: [model('A', { alias: 'x, y' }), model('B', { alias: 'y' })] })).toEqual(['models.0.alias', 'models.1.alias']);
        expect(issues({ global: [], models: [model('A', { alias: 'B' }), model('B', { enabled: false })] })).toEqual([]);
    });

    it('reads a model saved before names and aliases were separate with its old alias as its name', () => {
        const stored = {
            engine: 'llama',
            global: [],
            updatedAt: new Date(),
            models: [
                { alias: 'Old', model: '/m/o.gguf', mmproj: '', notes: '', enabled: true, params: [] },
                { name: 'New', alias: 'n', model: '/m/n.gguf', mmproj: '', notes: '', enabled: true, params: [] }
            ]
        } as unknown as LlamaPresetStored;
        expect(normalizePreset(stored).models.map((item) => [item.name, item.alias])).toEqual([
            ['Old', ''],
            ['New', 'n']
        ]);
    });
});

describe('llama.cpp preset paths', () => {
    const model = (file: string, params: { key: string; value: string; enabled?: boolean; header?: boolean }[] = [], enabled = true) => ({
        name: 'M',
        alias: '',
        model: file,
        mmproj: '',
        notes: '',
        enabled,
        params: params.map((param) => ({ enabled: true, ...param }))
    });

    it('starts a relative model file from the base, ./ file settings from the model file’s folder, and leaves other settings alone', () => {
        const preset = {
            global: [{ key: 'chat-template-file', value: './t.jinja', enabled: true }],
            models: [
                model('Qwen/q.gguf', [
                    { key: 'mmproj', value: './mmproj.gguf' },
                    { key: 'model-draft', value: '../draft/d.gguf' },
                    { key: 'md', value: 'other/d.gguf' },
                    { key: 'lora', value: '/abs/l.gguf' },
                    { key: 'ctx-size', value: './8192' },
                    { key: '', value: './Header', header: true }
                ]),
                model('/abs/x.gguf', [{ key: 'mmproj', value: '~/m.gguf' }])
            ]
        };
        const resolved = resolvePresetPaths(preset, '/models');
        expect(resolved.global[0]!.value).toBe('/models/t.jinja');
        expect(resolved.models[0]!.model).toBe('/models/Qwen/q.gguf');
        expect(resolved.models[0]!.params.map((param) => param.value)).toEqual(['/models/Qwen/mmproj.gguf', '/models/draft/d.gguf', '/models/other/d.gguf', '/abs/l.gguf', './8192', './Header']);
        expect(resolved.models[1]!.model).toBe('/abs/x.gguf');
        expect(resolved.models[1]!.params[0]!.value).toBe(path.join(os.homedir(), 'm.gguf'));
        // The preset itself is unchanged: it keeps the paths as typed.
        expect(preset.models[0]!.model).toBe('Qwen/q.gguf');
    });

    it('lists every file a preset names, and which ones llama.cpp would read', () => {
        const refs = presetFiles({
            global: [{ key: 'mmproj', value: '/g.gguf', enabled: false }],
            models: [
                model('/a.gguf', [
                    { key: 'model-draft', value: '/d.gguf' },
                    { key: 'mmproj', value: '/p.gguf', enabled: false }
                ]),
                model('/off.gguf', [], false)
            ]
        });
        expect(refs.map((ref) => [ref.path, ref.model, ref.file, ref.used])).toEqual([
            ['global[0].value', null, '/g.gguf', false],
            ['models[0].model', 'M', '/a.gguf', true],
            ['models[0].params[0].value', 'M', '/d.gguf', true],
            ['models[0].params[1].value', 'M', '/p.gguf', false],
            ['models[1].model', 'M', '/off.gguf', false]
        ]);
    });

    it('reads load-on-startup from the model, else the shared settings, and sets it by switching or adding its row', () => {
        const on = { key: 'load-on-startup', value: '', enabled: true };
        expect(loadsOnStartup(model('/a'), [])).toBe(false);
        expect(loadsOnStartup(model('/a', [on]), [])).toBe(true);
        expect(loadsOnStartup(model('/a', [{ ...on, enabled: false }]), [])).toBe(false);
        expect(loadsOnStartup(model('/a', [{ ...on, value: 'false' }]), [on])).toBe(false);
        expect(loadsOnStartup(model('/a'), [on])).toBe(true);

        // Added when missing, switched On or Off (a comment) when there.
        expect(withLoadOnStartup(model('/a', [{ key: 'ctx-size', value: '1' }]), [], true)).toEqual([
            { key: 'ctx-size', value: '1', enabled: true },
            { key: 'load-on-startup', value: '', enabled: true }
        ]);
        expect(withLoadOnStartup(model('/a', [on]), [], false)).toEqual([{ ...on, enabled: false }]);
        expect(withLoadOnStartup(model('/a', [{ ...on, enabled: false }]), [], true)).toEqual([on]);
        // Off while the shared settings say on: the model's own says false.
        expect(withLoadOnStartup(model('/a'), [on], false)).toEqual([{ key: 'load-on-startup', value: 'false', enabled: true }]);
    });
});

describe('chat streams', () => {
    /** The data of a stream that arrives in these pieces. */
    async function data(...pieces: (string | Uint8Array)[]): Promise<string[]> {
        const encoder = new TextEncoder();
        const body = (async function* () {
            for (const piece of pieces) yield typeof piece === 'string' ? encoder.encode(piece) : piece;
        })();
        const out: string[] = [];
        for await (const item of sseData(body)) out.push(item);
        return out;
    }

    it('reads the data of each event, however the bytes are split', async () => {
        expect(await data('data: {"a":1}\n\ndata: {"b"', ':2}\n', '\n: comment\n\nevent: x\ndata: one\ndata: two\n\n')).toEqual(['{"a":1}', '{"b":2}', 'one\ntwo']);
        expect(await data('data: a\r\n\r', '\ndata: [DONE]')).toEqual(['a', '[DONE]']);
        // A character split across chunks.
        const bytes = new TextEncoder().encode('data: é\n\n');
        expect(await data(bytes.slice(0, 7), bytes.slice(7))).toEqual(['é']);
    });

    it('takes the text and thinking of a chunk, and the counts and speed of the last', () => {
        expect(parseChatChunk({ choices: [{ delta: { content: 'Hi' } }] })).toEqual({ text: 'Hi', thinking: '', stats: null });
        // llama.cpp's and Basalt's `reasoning_content`, and the `reasoning` some servers send.
        expect(parseChatChunk({ choices: [{ delta: { reasoning_content: 'hmm' } }] })).toEqual({ text: '', thinking: 'hmm', stats: null });
        expect(parseChatChunk({ choices: [{ delta: { reasoning: 'so', content: null } }] })).toEqual({ text: '', thinking: 'so', stats: null });
        expect(
            parseChatChunk({
                choices: [],
                usage: { prompt_tokens: 18, completion_tokens: 8 },
                timings: { prompt_n: 18, cache_n: 0, predicted_n: 8, predicted_per_second: 58.56 }
            })
        ).toEqual({ text: '', thinking: '', stats: { inputTokens: 18, outputTokens: 8, tokensPerSecond: 58.56 } });
        // Timings only: the prompt is what was read plus what was cached.
        expect(parseChatChunk({ timings: { prompt_n: 5, cache_n: 100, predicted_n: 3 } }).stats).toEqual({ inputTokens: 105, outputTokens: 3 });
        expect(parseChatChunk({ usage: null, choices: [{ delta: { content: '' } }] })).toEqual({ text: '', thinking: '', stats: null });
    });

    it("reads a model's context size, and an engine's error message", () => {
        expect(parseContextSize({ default_generation_settings: { n_ctx: 262144 } })).toBe(262144);
        expect(parseContextSize({ n_ctx: 4096 })).toBe(4096);
        expect(parseContextSize({})).toBeNull();
        expect(engineErrorText('{"error":{"code":404,"message":"model not found"}}')).toBe('model not found');
        expect(engineErrorText('{"error":"bad"}')).toBe('bad');
        expect(engineErrorText('{"detail":"nope"}')).toBe('nope');
        expect(engineErrorText(' plain text ')).toBe('plain text');
        expect(engineErrorText('x'.repeat(400))).toHaveLength(300);
    });
});

describe('effortFields', () => {
    const budgets = { low: 1024, medium: 4096, high: 16384, message: 'Time to answer.' };

    it("reads a template's effort levels, without none", () => {
        expect(parseEffortLevels({ chat_template_caps: { supports_reasoning_effort: true, reasoning_effort_levels: ['none', 'low', 'medium', 'high'] } })).toEqual(['low', 'medium', 'high']);
        expect(parseEffortLevels({ chat_template_caps: { supports_reasoning_effort: false, reasoning_effort_levels: [] } })).toEqual([]);
        expect(parseEffortLevels({})).toEqual([]);
    });

    it('turns thinking on or off, with a budget, for a llama.cpp model without levels', () => {
        expect(effortFields('llamacpp', [], 'off', budgets)).toEqual({ chat_template_kwargs: { enable_thinking: false } });
        expect(effortFields('llamacpp', [], 'medium', budgets)).toEqual({
            chat_template_kwargs: { enable_thinking: true },
            thinking_budget_tokens: 4096,
            reasoning_budget_message: '\n\nTime to answer.'
        });
        expect(effortFields('llamacpp', [], 'max', budgets)).toEqual({ chat_template_kwargs: { enable_thinking: true } });
    });

    it('picks the nearest level a llama.cpp template lists', () => {
        const levels = ['low', 'medium', 'high'];
        expect(effortFields('llamacpp', levels, 'off', budgets)).toEqual({ reasoning_effort: 'none' });
        expect(effortFields('llamacpp', levels, 'low', budgets)).toEqual({ reasoning_effort: 'low' });
        expect(effortFields('llamacpp', levels, 'max', budgets)).toEqual({ reasoning_effort: 'high' });
        expect(effortFields('llamacpp', ['high', 'max'], 'low', budgets)).toEqual({ reasoning_effort: 'high' });
        expect(effortFields('llamacpp', ['minimal', 'high'], 'medium', budgets)).toEqual({ reasoning_effort: 'high' });
    });

    it("sends OpenAI's reasoning_effort to other engines", () => {
        expect(effortFields('basalt', [], 'off', budgets)).toEqual({ reasoning_effort: 'none' });
        expect(effortFields('openai', [], 'high', budgets)).toEqual({ reasoning_effort: 'high' });
        expect(effortFields('basalt', [], 'max', budgets)).toEqual({ reasoning_effort: 'xhigh' });
    });
});

describe('speechBody', () => {
    const voice = { wav: Buffer.from('RIFF-voice'), transcript: 'Hello sir.' };
    const data = Buffer.from('RIFF-voice').toString('base64');

    it('adds the options as they are, then the model, the text and a WAV answer', () => {
        expect(speechBody('audiocpp', { language: 'en', voice: 'jarvis', model: 'ignored' }, 'tts', 'Hi.', null)).toEqual({
            language: 'en',
            voice: 'jarvis',
            model: 'tts',
            input: 'Hi.',
            response_format: 'wav'
        });
    });

    it("sends a library voice inline as audio.cpp takes it, in place of the options' voice", () => {
        expect(speechBody('audiocpp', { language: 'en', voice: 'jarvis' }, 'tts', 'Hi.', voice)).toEqual({
            language: 'en',
            voice_ref: { type: 'base64', data },
            reference_text: 'Hello sir.',
            model: 'tts',
            input: 'Hi.',
            response_format: 'wav'
        });
    });

    it("sends it as llama.cpp takes it, with the language as llama.cpp's lang", () => {
        expect(speechBody('llamacpp', { language: 'en', voice: 'jarvis' }, 'Qwen3-TTS', 'Hi.', voice)).toEqual({
            language: 'en',
            lang: 'en',
            speaker_ref_b64: data,
            speaker_ref_text: 'Hello sir.',
            model: 'Qwen3-TTS',
            input: 'Hi.',
            response_format: 'wav'
        });
        expect(speechBody('llamacpp', { language: 'en', lang: 'fr' }, 'm', 'Hi.', null)).toMatchObject({ lang: 'fr' });
    });
});
