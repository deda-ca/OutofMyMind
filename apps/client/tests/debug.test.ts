import { describe, expect, it } from 'vitest';
import type { DebugRequest, DebugResponse } from '@jarvis/api';
import { addRequest, addResponse, contentText, lastUserText, parseReply, requestTools, responseText, systemPrompt } from '../src/pages/system/common/debug.ts';

// System → Debug (docs/debug.md): the page's logic.

function request(id: number, body: Record<string, unknown> = {}): DebugRequest {
    return { id, at: '2026-12-02T10:00:00.000Z', engine: 'Llama', model: 'qwen', method: 'POST', url: 'u', headers: { 'Content-Type': 'application/json' }, body };
}

function response(id: number, raw = ''): DebugResponse {
    return { id, at: '2026-12-02T10:00:01.000Z', status: 200, headers: {}, raw, truncated: false, firstByteMs: 5, durationMs: 9, ended: 'done', error: null };
}

const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

describe('a request', () => {
    const body = {
        messages: [
            { role: 'system', content: 'Be brief.' },
            { role: 'user', content: 'First' },
            {
                role: 'user',
                content: [
                    { type: 'text', text: 'What is\nthis?' },
                    { type: 'image_url', image_url: { url: '[image/jpeg, 3 KB]' } }
                ]
            }
        ],
        tools: [
            { type: 'function', function: { name: 'workspace__read' } },
            { type: 'function', function: { name: 'clock__now' } }
        ]
    };

    it('reads its system prompt, last user message (on one line) and tools', () => {
        expect(systemPrompt(request(1, body))).toBe('Be brief.');
        expect(lastUserText(request(1, body))).toBe('What is this? {"type":"image_url","image_url":{"url":"[image/jpeg, 3 KB]"}}');
        expect(requestTools(request(1, body))).toEqual(['workspace__read', 'clock__now']);
        expect(requestTools(request(1))).toEqual([]);
        expect(contentText(null)).toBe('');
    });
});

describe('a reply', () => {
    it('is read back from the raw stream: text, thinking, tool calls, finish reason and counts', () => {
        const raw = [
            chunk({ choices: [{ delta: { reasoning_content: 'Hmm, ' } }] }),
            chunk({ choices: [{ delta: { reasoning_content: 'the time.' } }] }),
            chunk({ choices: [{ delta: { content: 'Let me ' } }] }),
            chunk({ choices: [{ delta: { content: 'check.' } }] }),
            chunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'clock__', arguments: '{"zone":' } }] } }] }),
            chunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'now', arguments: '"UTC"}' } }] } }] }),
            chunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
            chunk({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 8 }, timings: { predicted_per_second: 40 } }),
            'data: [DONE]\n\n'
        ].join('');
        expect(parseReply(raw)).toEqual({
            text: 'Let me check.',
            thinking: 'Hmm, the time.',
            toolCalls: [{ id: 'call_1', name: 'clock__now', arguments: '{"zone":"UTC"}' }],
            finishReason: 'tool_calls',
            usage: { prompt_tokens: 20, completion_tokens: 8 },
            timings: { predicted_per_second: 40 },
            error: null
        });
    });

    it('says what a refused request answered, and an error in the stream', () => {
        expect(parseReply('{"error":{"message":"context too long"}}').error).toBe('{"error":{"message":"context too long"}}');
        expect(parseReply(chunk({ error: { message: 'boom' } })).error).toBe('{"message":"boom"}');
        expect(parseReply('').error).toBeNull();
    });

    it('shows as it came: status, headers, then the body', () => {
        expect(responseText({ ...response(1, 'data: [DONE]'), headers: { 'content-type': 'text/event-stream' } })).toBe('HTTP 200\ncontent-type: text/event-stream\n\ndata: [DONE]');
    });
});

describe('the list', () => {
    it('is newest first, at most the number kept, and each answer goes to its request', () => {
        let list = addRequest([], request(1));
        list = addRequest(list, request(2));
        expect(list.map((exchange) => exchange.request.id)).toEqual([2, 1]);
        list = addResponse(list, response(1, 'x'));
        expect(list[1]!.response?.raw).toBe('x');
        expect(list[0]!.response).toBeNull();
        // An answer to a request asked before Capture: dropped.
        expect(addResponse(list, response(9))).toBe(list);
        expect(addRequest(list, request(3), 2).map((exchange) => exchange.request.id)).toEqual([3, 2]);
    });
});
