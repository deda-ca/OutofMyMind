import z from 'zod';
import { describe, expect, it } from 'vitest';

import { LEAKED_NOTE, replyHistory, runToolLoop, type ChatRound, type LoopPiece } from '../../src/models/tool-loop.ts';
import type { ChatMessage, ChatOptions } from '../../src/models/engine.ts';
import { BuiltInProvider, Toolset, defineTool, type Tool, type ToolProvider } from '../../src/tools/index.ts';
import type { ChatPiece } from '../../src/utility/engine.ts';
import type { ConversationMessage, ToolCallView } from '../../src/types/index.ts';
import { AppError, StatusCode } from '../../src/utility/index.ts';

// The tool loop (docs/tools.md, The loop) with a scripted model: each round's pieces are given in advance, and every
// request it receives is kept to check what the model was sent.

/** A small provider: `add` adds two numbers; `boom` throws; `wait` waits until aborted. */
class MathsProvider extends BuiltInProvider {
    readonly id = 'maths';
    readonly name = 'Maths';
    readonly icon = '➕';
    readonly description = 'Adds.';
    readonly instructions = 'Add with maths__add.';
    calls: unknown[] = [];
    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'add',
                effect: 'read',
                description: 'Adds a and b.',
                args: z.object({ a: z.number(), b: z.number() }),
                run: async ({ a, b }) => {
                    this.calls.push({ a, b });
                    return String(a + b);
                }
            }),
            defineTool({
                name: 'boom',
                effect: 'read',
                description: 'Throws.',
                args: z.object({}),
                run: async () => {
                    throw new Error('kaboom');
                }
            }),
            defineTool({
                name: 'wait',
                effect: 'read',
                description: 'Waits until stopped.',
                args: z.object({}),
                run: async (_args, { signal }) => {
                    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
                    return 'stopped';
                }
            })
        ];
    }
}

/** Every tool of these providers, offered. */
function toolsetOf(...providers: ToolProvider[]): Toolset {
    return new Toolset({ tools: providers.flatMap((provider) => provider.tools().map((tool) => ({ provider, tool }))) });
}

/** A model that answers each round with the pieces given for it. */
function scripted(rounds: ChatPiece[][]): { chat: ChatRound; requests: { messages: ChatMessage[]; options: ChatOptions }[] } {
    const requests: { messages: ChatMessage[]; options: ChatOptions }[] = [];
    const chat: ChatRound = async function* (messages, options) {
        requests.push({ messages: structuredClone(messages), options });
        for (const piece of rounds[requests.length - 1] ?? [{ text: '(no more)' }]) yield piece;
    };
    return { chat, requests };
}

const call = (id: string, name: string, args: string) => ({ id, type: 'function' as const, function: { name, arguments: args } });

async function collect(pieces: AsyncIterable<LoopPiece>) {
    let text = '';
    let thinking = '';
    const calls: ToolCallView[] = [];
    let stats = {};
    for await (const piece of pieces) {
        if ('text' in piece) text += piece.text;
        else if ('thinking' in piece) thinking += piece.thinking;
        else if ('toolCall' in piece) calls.push(piece.toolCall);
        else stats = piece.stats;
    }
    return { text, thinking, calls, stats, done: calls.filter((item) => item.status === 'done') };
}

const user: ChatMessage[] = [{ role: 'user', content: 'What is 2 + 3?' }];

describe('runToolLoop', () => {
    it('runs the calls, gives back the results, and asks again until the model answers', async () => {
        const maths = new MathsProvider();
        const { chat, requests } = scripted([
            [{ text: 'Let me add.' }, { toolCalls: [call('c1', 'maths__add', '{"a":2,"b":3}')], cutOff: false }, { stats: { inputTokens: 50, outputTokens: 10 } }],
            [{ text: 'It is 5.' }, { stats: { inputTokens: 80, outputTokens: 4, tokensPerSecond: 30 } }]
        ]);
        const out = await collect(runToolLoop(chat, user, toolsetOf(maths), new AbortController().signal));

        // Rounds are joined with a space.
        expect(out.text).toBe('Let me add. It is 5.');
        expect(maths.calls).toEqual([{ a: 2, b: 3 }]);
        expect(out.calls.map((item) => item.status)).toEqual(['running', 'done']);
        expect(out.done[0]).toMatchObject({
            id: 'c1',
            round: 1,
            at: 11,
            provider: 'maths',
            tool: 'add',
            args: '{"a":2,"b":3}',
            result: '5',
            isError: false,
            providerName: 'Maths',
            providerIcon: '➕'
        });
        // Input tokens and speed from the last round; output tokens added up.
        expect(out.stats).toEqual({ inputTokens: 80, outputTokens: 14, tokensPerSecond: 30 });

        expect(requests).toHaveLength(2);
        expect(requests[0]!.options.toolChoice).toBe('auto');
        expect(requests[0]!.options.tools!.map((tool) => tool.function.name)).toEqual(['maths__add', 'maths__boom', 'maths__wait']);
        expect(requests[1]!.messages.slice(1)).toEqual([
            { role: 'assistant', content: 'Let me add.', tool_calls: [call('c1', 'maths__add', '{"a":2,"b":3}')] },
            { role: 'tool', tool_call_id: 'c1', content: '5' }
        ]);
    });

    it('gives the model what went wrong instead of running a bad call', async () => {
        const { chat, requests } = scripted([
            [
                {
                    toolCalls: [
                        call('a', 'maths__add', '{"a":1,'),
                        call('b', 'maths__nope', '{}'),
                        call('c', 'other__x', '{}'),
                        call('d', 'maths__boom', '{}'),
                        call('e', 'maths__add', '{"a":"one","b":2}')
                    ],
                    cutOff: true
                }
            ],
            [{ text: 'Sorry.' }]
        ]);
        const out = await collect(runToolLoop(chat, user, toolsetOf(new MathsProvider()), new AbortController().signal));
        expect(out.text).toBe('Sorry.');
        const results = Object.fromEntries(out.done.map((item) => [item.id, item]));
        expect(results.a).toMatchObject({ isError: true, args: '{}', result: expect.stringContaining('cut off') });
        expect(results.b).toMatchObject({ isError: true, result: expect.stringContaining('There is no tool "maths__nope"') });
        expect(results.c).toMatchObject({ isError: true, provider: '', tool: 'other__x' });
        expect(results.d).toMatchObject({ isError: true, result: 'The tool failed: kaboom' });
        expect(results.e).toMatchObject({ isError: true, result: expect.stringContaining('refused') });
        // The broken call goes in the history as {} (llama.cpp re-reads it), and each result as an error.
        const sent = requests[1]!.messages;
        expect((sent[1]!.tool_calls ?? [])[0]!.function.arguments).toBe('{}');
        expect(sent.filter((message) => message.role === 'tool').every((message) => String(message.content).startsWith('Error: '))).toBe(true);
    });

    it('ends in words: the last round may not call tools', async () => {
        const forever = Array.from({ length: 5 }, (_, at) => [{ text: `Step ${at + 1}.` }, { toolCalls: [call(`c${at}`, 'maths__add', '{"a":1,"b":1}')], cutOff: false }] as ChatPiece[]);
        const { chat, requests } = scripted(forever);
        const out = await collect(runToolLoop(chat, user, toolsetOf(new MathsProvider()), new AbortController().signal, 3));
        expect(requests.map((request) => request.options.toolChoice)).toEqual(['auto', 'auto', 'none']);
        // The third round's calls are not run.
        expect(out.done).toHaveLength(2);
        expect(out.text).toBe('Step 1. Step 2. Step 3.');
    });

    it('drops leaked tool-call markup and ends the reply with a note', async () => {
        const { chat, requests } = scripted([[{ text: 'Checking. <tool_' }, { text: 'call>{"name":"maths__add"}' }]]);
        const out = await collect(runToolLoop(chat, user, toolsetOf(new MathsProvider()), new AbortController().signal));
        expect(out.text).toBe(`Checking. ${LEAKED_NOTE}`);
        expect(requests).toHaveLength(1);
    });

    it('stops a running tool when the reply is stopped', async () => {
        const abort = new AbortController();
        const { chat, requests } = scripted([[{ toolCalls: [call('w', 'maths__wait', '{}')], cutOff: false }], [{ text: 'never' }]]);
        const pieces: LoopPiece[] = [];
        for await (const piece of runToolLoop(chat, user, toolsetOf(new MathsProvider()), abort.signal)) {
            pieces.push(piece);
            if ('toolCall' in piece && piece.toolCall.status === 'running') setTimeout(() => abort.abort(), 20);
        }
        expect(pieces.at(-1)).toMatchObject({ toolCall: { status: 'done', result: 'stopped' } });
        expect(requests).toHaveLength(1);
    });

    it('does not run a call once the reply is stopped', async () => {
        const abort = new AbortController();
        const maths = new MathsProvider();
        const { chat } = scripted([[{ toolCalls: [call('a', 'maths__add', '{"a":1,"b":1}')], cutOff: false }]]);
        const pieces: LoopPiece[] = [];
        for await (const piece of runToolLoop(chat, user, toolsetOf(maths), abort.signal)) {
            pieces.push(piece);
            if ('toolCall' in piece && piece.toolCall.status === 'running') abort.abort();
        }
        expect(maths.calls).toEqual([]);
        expect(pieces.at(-1)).toMatchObject({ toolCall: { status: 'done', isError: true, result: 'Stopped before it ran.' } });
    });

    it('asks again without tools when the engine refuses them', async () => {
        const requests: ChatOptions[] = [];
        const chat: ChatRound = async function* (_messages, options) {
            requests.push(options);
            if (options.tools) throw new AppError(StatusCode.BadGateway, 'api.engine.replyFailed', { params: { name: 'x', reason: 'tools param requires --jinja flag' } });
            yield { text: 'Hello without tools.' };
        };
        const out = await collect(runToolLoop(chat, user, toolsetOf(new MathsProvider()), new AbortController().signal));
        expect(out.text).toBe('Hello without tools.');
        expect(requests.map((options) => Boolean(options.tools))).toEqual([true, false]);
    });

    it('passes on any other failure', async () => {
        const chat: ChatRound = async function* () {
            yield* [];
            throw new AppError(StatusCode.BadGateway, 'api.engine.unreachable', { params: { name: 'x', url: 'y' } });
        };
        await expect(collect(runToolLoop(chat, user, toolsetOf(new MathsProvider()), new AbortController().signal))).rejects.toMatchObject({ key: 'api.engine.unreachable' });
    });

    it("passes the thinking on, and gives each round's back with its calls", async () => {
        const { chat, requests } = scripted([
            [{ thinking: 'I should add.' }, { toolCalls: [call('c1', 'maths__add', '{"a":2,"b":3}')], cutOff: false }, { stats: { outputTokens: 10 } }],
            [{ thinking: 'Got 5.' }, { text: 'It is 5.' }, { stats: { outputTokens: 4 } }]
        ]);
        const out = await collect(runToolLoop(chat, user, toolsetOf(new MathsProvider()), new AbortController().signal));
        expect(out).toMatchObject({ text: 'It is 5.', thinking: 'I should add.Got 5.' });
        expect(requests[1]!.messages[1]).toEqual({ role: 'assistant', content: null, reasoning_content: 'I should add.', tool_calls: [call('c1', 'maths__add', '{"a":2,"b":3}')] });
    });

    it('with no tools, is just the model', async () => {
        const { chat, requests } = scripted([[{ thinking: 'Greet.' }, { text: 'Hi.' }, { stats: { outputTokens: 2 } }]]);
        const out = await collect(runToolLoop(chat, user, toolsetOf(), new AbortController().signal));
        expect(out).toMatchObject({ text: 'Hi.', thinking: 'Greet.', stats: { outputTokens: 2 } });
        expect(requests[0]!.options).toEqual({});
    });
});

describe('replyHistory', () => {
    const base = { _id: 1, role: 'assistant' as const, createdAt: new Date() };
    const record = (id: string, round: number, at: number, result: string, isError = false) => ({
        id,
        round,
        at,
        provider: 'maths',
        tool: 'add',
        args: '{"a":1,"b":2}',
        result,
        isError,
        durationMs: 3,
        providerName: 'Maths',
        providerIcon: '➕'
    });

    it('builds the rounds back from the text and the calls', () => {
        const message: ConversationMessage = {
            ...base,
            text: 'Let me add. And again. It is 3 and 3.',
            tools: [record('a', 1, 11, '3'), record('b', 1, 11, 'oops', true), record('c', 2, 22, '3')]
        };
        expect(replyHistory(message)).toEqual([
            { role: 'assistant', content: 'Let me add.', tool_calls: [call('a', 'maths__add', '{"a":1,"b":2}'), call('b', 'maths__add', '{"a":1,"b":2}')] },
            { role: 'tool', tool_call_id: 'a', content: '3' },
            { role: 'tool', tool_call_id: 'b', content: 'Error: oops' },
            { role: 'assistant', content: 'And again.', tool_calls: [call('c', 'maths__add', '{"a":1,"b":2}')] },
            { role: 'tool', tool_call_id: 'c', content: '3' },
            { role: 'assistant', content: 'It is 3 and 3.' }
        ]);
    });

    it('is the text alone without calls, and nothing without either', () => {
        expect(replyHistory({ ...base, text: 'Hello.' })).toEqual([{ role: 'assistant', content: 'Hello.' }]);
        expect(replyHistory({ ...base, text: '' })).toEqual([]);
        // Calls with no text at all (stopped before it wrote).
        expect(replyHistory({ ...base, text: '', tools: [record('a', 1, 0, '3')] })).toEqual([
            { role: 'assistant', content: null, tool_calls: [call('a', 'maths__add', '{"a":1,"b":2}')] },
            { role: 'tool', tool_call_id: 'a', content: '3' }
        ]);
    });
});
