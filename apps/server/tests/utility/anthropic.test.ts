import { describe, expect, it } from 'vitest';

import { AnthropicReply, AnthropicStreamError, anthropicMessages, anthropicRequest, refusedSetting } from '../../src/utility/anthropic.ts';
import type { ChatMessage } from '../../src/models/engine.ts';
import type { ChatPiece } from '../../src/utility/engine.ts';

// The Anthropic dialect (docs/engines.md, The Anthropic dialect): OpenAI-shaped messages to a Messages request, and a
// recorded Messages stream back to a reply's pieces.

const TOOL = { type: 'function' as const, function: { name: 'clock__now', description: 'The time now.', parameters: { type: 'object', properties: {} } } };

describe('anthropicMessages', () => {
    it('moves the system messages to the top and turns calls and results into blocks', () => {
        const messages: ChatMessage[] = [
            { role: 'system', content: 'You are Jarvis.' },
            { role: 'user', content: 'What time is it?' },
            { role: 'assistant', content: 'Let me check.', tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'clock__now', arguments: '{"zone":"UTC"}' } }] },
            { role: 'tool', tool_call_id: 'toolu_1', content: '12:00' },
            { role: 'assistant', content: null, tool_calls: [{ id: 'toolu_2', type: 'function', function: { name: 'clock__now', arguments: 'not json' } }] },
            { role: 'tool', tool_call_id: 'toolu_2', content: 'Error: no such zone' },
            { role: 'system', content: 'Be brief.' }
        ];
        const out = anthropicMessages(messages);
        expect(out.system).toBe('You are Jarvis.\n\nBe brief.');
        expect(out.messages).toEqual([
            { role: 'user', content: [{ type: 'text', text: 'What time is it?' }] },
            {
                role: 'assistant',
                content: [
                    { type: 'text', text: 'Let me check.' },
                    { type: 'tool_use', id: 'toolu_1', name: 'clock__now', input: { zone: 'UTC' } }
                ]
            },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '12:00' }] },
            { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_2', name: 'clock__now', input: {} }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'Error: no such zone', is_error: true }] }
        ]);
    });

    it('gives an Anthropic turn back as it was sent, and images as base64', () => {
        const replay = [
            { type: 'thinking', thinking: 'The clock.', signature: 'sig' },
            { type: 'tool_use', id: 'toolu_1', name: 'clock__now', input: {} }
        ];
        const out = anthropicMessages([
            {
                role: 'user',
                content: [
                    { type: 'text', text: 'Look' },
                    { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }
                ]
            },
            { role: 'assistant', content: null, reasoning_content: 'The clock.', replay, tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'clock__now', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 'toolu_1', content: '12:00' },
            { role: 'user', content: 'Thanks' }
        ]);
        expect(out.messages[0]!.content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
        expect(out.messages[1]).toEqual({ role: 'assistant', content: replay });
        // The result and the next message are one user turn.
        expect(out.messages[2]).toEqual({
            role: 'user',
            content: [
                { type: 'tool_result', tool_use_id: 'toolu_1', content: '12:00' },
                { type: 'text', text: 'Thanks' }
            ]
        });
    });
});

describe('anthropicRequest', () => {
    const messages: ChatMessage[] = [{ role: 'user', content: 'Hi' }];

    it('streams, with the tools, the effort as adaptive thinking, and the temperature', () => {
        const body = anthropicRequest('claude-opus-5-5', messages, { tools: [TOOL], toolChoice: 'none', effort: 'high', temperature: 0.5 }, { eager: true });
        expect(body).toMatchObject({
            model: 'claude-opus-5-5',
            max_tokens: 64_000,
            stream: true,
            tools: [{ name: 'clock__now', description: 'The time now.', input_schema: { type: 'object', properties: {} }, eager_input_streaming: true }],
            tool_choice: { type: 'none' },
            thinking: { type: 'adaptive', display: 'summarized' },
            output_config: { effort: 'high' },
            temperature: 0.5
        });
        expect(body).not.toHaveProperty('system');
    });

    it('asks for little thought at Off, and leaves the settings out when plain', () => {
        expect(anthropicRequest('m', messages, { effort: 'off' })).toMatchObject({ output_config: { effort: 'low' } });
        expect(anthropicRequest('m', messages, { effort: 'off' })).not.toHaveProperty('thinking');
        const plain = anthropicRequest('m', messages, { effort: 'max', temperature: 1, tools: [TOOL] }, { plain: true });
        expect(plain).toMatchObject({ max_tokens: 8192 });
        for (const key of ['thinking', 'output_config', 'temperature']) expect(plain).not.toHaveProperty(key);
        expect((plain.tools as unknown[])[0]).not.toHaveProperty('eager_input_streaming');
    });

    it('sends again plainly only after a refused setting', () => {
        expect(refusedSetting(400, 'temperature: not supported on this model')).toBe(true);
        expect(refusedSetting(400, 'output_config.effort: Extra inputs are not permitted')).toBe(true);
        expect(refusedSetting(400, 'messages: roles must alternate')).toBe(false);
        expect(refusedSetting(401, 'invalid x-api-key')).toBe(false);
    });
});

/** A recorded stream: some thinking (with its signature), a sentence, then a tool call whose input arrives in pieces. */
const RECORDED = [
    { type: 'message_start', message: { id: 'msg_1', model: 'claude-opus-5-5', usage: { input_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'They want the time.' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'EqQBCkY' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Let me ' } },
    { type: 'ping' },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'check.' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_01', name: 'clock__now', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"zone": ' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"UTC"}' } },
    { type: 'content_block_stop', index: 2 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_details: null }, usage: { output_tokens: 42 } },
    { type: 'message_stop' }
];

describe('AnthropicReply', () => {
    it('reads a recorded stream into text, thinking, the call with its turn, and the usage', () => {
        const reply = new AnthropicReply();
        const pieces: ChatPiece[] = RECORDED.flatMap((event) => reply.push(event));
        expect(pieces).toEqual([{ thinking: 'They want the time.' }, { text: 'Let me ' }, { text: 'check.' }]);
        expect(reply.finished).toBe(true);
        const end = reply.finish();
        expect(end.toolCalls).toEqual([{ id: 'toolu_01', type: 'function', function: { name: 'clock__now', arguments: '{"zone": "UTC"}' } }]);
        expect(end.cutOff).toBe(false);
        expect(end.replay).toEqual([
            { type: 'thinking', thinking: 'They want the time.', signature: 'EqQBCkY' },
            { type: 'text', text: 'Let me check.' },
            { type: 'tool_use', id: 'toolu_01', name: 'clock__now', input: { zone: 'UTC' } }
        ]);
        expect(end.stats).toEqual({ inputTokens: 120, outputTokens: 42 });
    });

    it('marks the calls cut off at the length limit, and keeps a redacted thought', () => {
        const reply = new AnthropicReply();
        for (const event of [
            { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 0 } } },
            { type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', data: 'opaque' } },
            { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_9', name: 'workspace__write', input: {} } },
            { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"text": "a very lo' } },
            { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 8192 } },
            { type: 'message_stop' }
        ])
            reply.push(event);
        const end = reply.finish();
        expect(end.cutOff).toBe(true);
        expect(end.toolCalls[0]!.function.arguments).toBe('{"text": "a very lo');
        expect(end.replay).toEqual([
            { type: 'redacted_thinking', data: 'opaque' },
            { type: 'tool_use', id: 'toolu_9', name: 'workspace__write', input: {} }
        ]);
    });

    it('fails on a refusal with nothing written, and on an error event', () => {
        const refused = new AnthropicReply();
        refused.push({ type: 'message_start', message: { usage: { input_tokens: 5 } } });
        refused.push({ type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'Declined for safety.' } } });
        refused.push({ type: 'message_stop' });
        expect(() => refused.finish()).toThrow('Declined for safety.');

        const failed = new AnthropicReply();
        expect(() => failed.push({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })).toThrow(AnthropicStreamError);
    });
});
