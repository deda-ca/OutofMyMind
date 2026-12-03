import type { ChatMessage, ChatOptions } from '../models/engine.ts';
import type { Effort } from '../types/index.ts';
import type { ChatPiece, ChatStats, ChatToolCall } from './engine.ts';

// The Anthropic dialect (docs/engines.md, The Anthropic dialect): Jarvis's replies on an `anthropic` engine go through the
// Messages API. Everything above `EngineModel.chat` speaks OpenAI-shaped messages and pieces, so this turns those messages
// into a Messages request, and the request's stream back into pieces. Pure: the request is sent by the engine model.

/** The API version sent with every request (`anthropic-version`). */
export const ANTHROPIC_VERSION = '2023-06-01';

/** How many tokens a reply may write: a stream has no time limit, so it is high. */
export const ANTHROPIC_MAX_TOKENS = 64_000;

/** What a model that refuses `ANTHROPIC_MAX_TOKENS` is asked again with. */
export const ANTHROPIC_PLAIN_MAX_TOKENS = 8192;

/** One content block as the Messages API takes and gives it. Only the fields Jarvis reads are named. */
export type AnthropicBlock = Record<string, unknown> & { type: string };

/** One message of a Messages request. */
export interface AnthropicMessage {
    role: 'user' | 'assistant';
    content: AnthropicBlock[];
}

/** The headers of a request to an Anthropic engine: its key (when it has one) and the API version. */
export function anthropicHeaders(apiKey: string | undefined): Record<string, string> {
    return { 'anthropic-version': ANTHROPIC_VERSION, ...(apiKey ? { 'x-api-key': apiKey } : {}) };
}

/** A data URL's media type and base64 data; null when it isn't one. */
function dataUrl(url: string): { mediaType: string; data: string } | null {
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
    return match ? { mediaType: match[1]!, data: match[2]! } : null;
}

/** A user's content as blocks: text, and images (a data URL as base64, anything else by its URL). */
function userBlocks(content: ChatMessage['content']): AnthropicBlock[] {
    if (content === null) return [];
    if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
    return content.flatMap((part): AnthropicBlock[] => {
        if (part.type === 'text') return part.text ? [{ type: 'text', text: part.text }] : [];
        const inline = dataUrl(part.image_url.url);
        return [inline ? { type: 'image', source: { type: 'base64', media_type: inline.mediaType, data: inline.data } } : { type: 'image', source: { type: 'url', url: part.image_url.url } }];
    });
}

/** A text content as one string (an assistant's, a tool result's, a system message's). */
function textOf(content: ChatMessage['content']): string {
    if (content === null) return '';
    if (typeof content === 'string') return content;
    return content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

/** A call's arguments as an object: what the model wrote, or `{}` when it isn't a JSON object. */
function argumentsOf(call: ChatToolCall): Record<string, unknown> {
    try {
        const value: unknown = JSON.parse(call.function.arguments || '{}');
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/**
 * The messages of a conversation as a Messages request has them: the `system` messages joined into the top-level system
 * prompt; an assistant's tool calls as `tool_use` blocks (or its turn exactly as Anthropic sent it, `replay`, so its
 * thinking keeps its signature); each `tool` message as a `tool_result` block, the results of one turn together in one
 * user turn. Turns of the same role next to each other are joined.
 */
export function anthropicMessages(messages: readonly ChatMessage[]): { system: string; messages: AnthropicMessage[] } {
    const system: string[] = [];
    const out: AnthropicMessage[] = [];
    const add = (role: AnthropicMessage['role'], blocks: AnthropicBlock[]) => {
        if (blocks.length === 0) return;
        const last = out.at(-1);
        if (last?.role === role) last.content.push(...blocks);
        else out.push({ role, content: blocks });
    };
    for (const message of messages) {
        if (message.role === 'system') {
            const text = textOf(message.content).trim();
            if (text) system.push(text);
        } else if (message.role === 'user') {
            add('user', userBlocks(message.content));
        } else if (message.role === 'tool') {
            const text = textOf(message.content);
            add('user', [{ type: 'tool_result', tool_use_id: message.tool_call_id ?? '', content: text || '(empty)', ...(text.startsWith('Error:') ? { is_error: true } : {}) }]);
        } else if (message.replay?.length) {
            add('assistant', structuredClone(message.replay) as AnthropicBlock[]);
        } else {
            const text = textOf(message.content);
            add('assistant', [
                ...(text.trim() ? [{ type: 'text', text }] : []),
                ...(message.tool_calls ?? []).map((call) => ({ type: 'tool_use', id: call.id, name: call.function.name, input: argumentsOf(call) }))
            ]);
        }
    }
    return { system: system.join('\n\n'), messages: out };
}

/**
 * What an effort adds to a Messages request (docs/effort-and-sampling.md): Off asks for little thought (`effort: low`, no
 * thinking setting, since the newest models can't turn it off); the others turn adaptive thinking on, summarised so it can
 * be shown, at that effort.
 */
export function anthropicEffort(effort: Effort): Record<string, unknown> {
    if (effort === 'off') return { output_config: { effort: 'low' } };
    return { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort } };
}

/**
 * A Messages request for a reply, streamed. `plain` leaves out what some models refuse (the effort, thinking and
 * temperature) and asks for fewer tokens: the request sent again after such a refusal. `eager` streams the tools' input as
 * it is written (Anthropic's own API).
 */
export function anthropicRequest(model: string, messages: readonly ChatMessage[], options: ChatOptions, flags: { plain?: boolean; eager?: boolean } = {}): Record<string, unknown> {
    const converted = anthropicMessages(messages);
    const tools = options.tools ?? [];
    return {
        model,
        max_tokens: flags.plain ? ANTHROPIC_PLAIN_MAX_TOKENS : ANTHROPIC_MAX_TOKENS,
        ...(converted.system ? { system: converted.system } : {}),
        messages: converted.messages,
        stream: true,
        ...(tools.length
            ? {
                  tools: tools.map((tool) => ({
                      name: tool.function.name,
                      description: tool.function.description,
                      input_schema: tool.function.parameters,
                      ...(flags.eager ? { eager_input_streaming: true } : {})
                  })),
                  tool_choice: { type: options.toolChoice ?? 'auto' }
              }
            : {}),
        ...(!flags.plain && options.effort ? anthropicEffort(options.effort) : {}),
        ...(!flags.plain && options.temperature !== undefined ? { temperature: options.temperature } : {})
    };
}

/** Whether a refused request (400) may be sent again plainly: what it refused is one of the settings `plain` leaves out. */
export function refusedSetting(status: number, reason: string): boolean {
    return status === 400 && /thinking|effort|output_config|temperature|max_tokens|budget/i.test(reason);
}

/** Whether `url` is Anthropic's own API (where the tools' input may stream as it is written). */
export function isAnthropicApi(url: string): boolean {
    try {
        return new URL(url).hostname === 'api.anthropic.com';
    } catch {
        return false;
    }
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0);

/** A block being written: what was streamed of it so far. */
interface OpenBlock {
    type: string;
    text: string;
    thinking: string;
    signature: string;
    /** A redacted thinking block's data. */
    data: string;
    id: string;
    name: string;
    json: string;
    /** Whatever else the block started with (a server tool's fields), kept for its replay. */
    start: Record<string, unknown>;
}

/** Why a reply stream failed: the model's or the API's words. */
export class AnthropicStreamError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'AnthropicStreamError';
    }
}

/**
 * Reads a Messages stream's events (each `data:` of the SSE, parsed) into a reply's pieces: the text and the thinking as
 * they come; at the end (`finish`), the tool calls with the turn's blocks as Anthropic sent them (for the next request of
 * the reply), and the usage. Throws `AnthropicStreamError` on an `error` event.
 */
export class AnthropicReply {
    private readonly blocks: (OpenBlock | undefined)[] = [];
    private inputTokens = 0;
    private outputTokens = 0;
    private stopReason: string | null = null;
    private refusal = '';
    private wrote = false;
    /** `message_stop` came: the reply ended as a reply ends. */
    public finished = false;

    /** The pieces one event gives. */
    public push(event: unknown): ChatPiece[] {
        const json = event as Record<string, unknown> & { type?: unknown };
        switch (json?.type) {
            case 'message_start': {
                const usage = (json.message as { usage?: Record<string, unknown> } | undefined)?.usage;
                this.inputTokens = count(usage?.input_tokens) + count(usage?.cache_read_input_tokens) + count(usage?.cache_creation_input_tokens);
                this.outputTokens = count(usage?.output_tokens);
                return [];
            }
            case 'content_block_start': {
                const index = count(json.index);
                const block = (json.content_block ?? {}) as Record<string, unknown>;
                const { type, text, thinking, signature, data, id, name, input: _input, ...rest } = block;
                this.blocks[index] = {
                    type: String(type ?? ''),
                    text: typeof text === 'string' ? text : '',
                    thinking: typeof thinking === 'string' ? thinking : '',
                    signature: typeof signature === 'string' ? signature : '',
                    data: typeof data === 'string' ? data : '',
                    id: typeof id === 'string' ? id : '',
                    name: typeof name === 'string' ? name : '',
                    json: '',
                    start: rest
                };
                const pieces: ChatPiece[] = [];
                if (typeof text === 'string' && text) pieces.push(this.text(text));
                if (typeof thinking === 'string' && thinking) pieces.push({ thinking });
                return pieces;
            }
            case 'content_block_delta': {
                const block = this.blocks[count(json.index)];
                const delta = (json.delta ?? {}) as Record<string, unknown>;
                if (!block) return [];
                if (delta.type === 'text_delta' && typeof delta.text === 'string') {
                    block.text += delta.text;
                    return delta.text ? [this.text(delta.text)] : [];
                }
                if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
                    block.thinking += delta.thinking;
                    return delta.thinking ? [{ thinking: delta.thinking }] : [];
                }
                if (delta.type === 'signature_delta' && typeof delta.signature === 'string') block.signature += delta.signature;
                if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') block.json += delta.partial_json;
                return [];
            }
            case 'message_delta': {
                const delta = (json.delta ?? {}) as Record<string, unknown>;
                if (typeof delta.stop_reason === 'string') this.stopReason = delta.stop_reason;
                const details = delta.stop_details as { explanation?: unknown } | null | undefined;
                if (typeof details?.explanation === 'string') this.refusal = details.explanation;
                const usage = json.usage as Record<string, unknown> | undefined;
                if (usage?.output_tokens !== undefined) this.outputTokens = count(usage.output_tokens);
                if (usage?.input_tokens !== undefined) this.inputTokens = count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens);
                return [];
            }
            case 'message_stop':
                this.finished = true;
                return [];
            case 'error': {
                const error = json.error as { message?: unknown; type?: unknown } | undefined;
                throw new AnthropicStreamError(typeof error?.message === 'string' ? error.message : typeof error?.type === 'string' ? error.type : 'The stream failed');
            }
            default:
                // ping, content_block_stop, and anything newer: nothing to show.
                return [];
        }
    }

    /**
     * The reply as it ended: the tool calls (with `cutOff` when it hit its length limit) and the turn's blocks to send back
     * with them, and the usage. Throws `AnthropicStreamError` when the model declined and wrote nothing.
     */
    public finish(): { toolCalls: ChatToolCall[]; cutOff: boolean; replay: Record<string, unknown>[]; stats: ChatStats } {
        if (this.stopReason === 'refusal' && !this.wrote) throw new AnthropicStreamError(this.refusal || 'The model declined to answer.');
        const toolCalls: ChatToolCall[] = [];
        const replay: Record<string, unknown>[] = [];
        for (const block of this.blocks) {
            if (!block) continue;
            if (block.type === 'text') {
                if (block.text) replay.push({ type: 'text', text: block.text });
            } else if (block.type === 'thinking') replay.push({ type: 'thinking', thinking: block.thinking, signature: block.signature });
            else if (block.type === 'redacted_thinking') replay.push({ type: 'redacted_thinking', data: block.data });
            else if (block.type === 'tool_use') {
                toolCalls.push({ id: block.id, type: 'function', function: { name: block.name, arguments: block.json } });
                replay.push({ type: 'tool_use', id: block.id, name: block.name, input: parseInput(block.json) });
            } else replay.push({ ...block.start, type: block.type });
        }
        const stats: ChatStats = {};
        if (this.inputTokens) stats.inputTokens = this.inputTokens;
        if (this.outputTokens) stats.outputTokens = this.outputTokens;
        return { toolCalls, cutOff: this.stopReason === 'max_tokens', replay, stats };
    }

    private text(text: string): ChatPiece {
        this.wrote = true;
        return { text };
    }
}

/** A tool call's input as an object, for its replay: `{}` when what was streamed isn't a JSON object. */
function parseInput(json: string): Record<string, unknown> {
    try {
        const value: unknown = JSON.parse(json || '{}');
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}
