import { onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue';
import type { DebugRequest, DebugResponse } from '@jarvis/api';
import { api } from '../../../api/index.ts';
import { errorMessage } from '../../../api/errors.ts';

// System → Debug (docs/debug.md): each request to a model and its answer, as the server sent and received them, while
// the page is open with Capture on. Kept in this page only, newest first, until cleared or the page is left.

/** How many exchanges are kept: each can be hundreds of KB. */
export const DEBUG_KEPT = 100;
/** Whether Capture is on, remembered in this browser. */
export const DEBUG_CAPTURE_KEY = 'jarvis.debug.capture';
/** How long to wait before reconnecting after the stream ended or failed. */
const RETRY_MS = 2000;

/** A request, and its answer once it ended. */
export interface DebugExchange {
    request: DebugRequest;
    response: DebugResponse | null;
}

/** A message in a request, as the OpenAI chat format writes it. */
export interface DebugMessage {
    role: string;
    /** Text, or parts (text and images). */
    content?: unknown;
    tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
    tool_call_id?: string;
}

/** A tool call in a reply. */
export interface DebugToolCall {
    id: string;
    name: string;
    arguments: string;
}

/** A streamed reply read back: what the model wrote. */
export interface DebugReply {
    text: string;
    thinking: string;
    toolCalls: DebugToolCall[];
    /** `stop`, `length`, `tool_calls`; null when it didn't say. */
    finishReason: string | null;
    /** What the engine counted (`usage`), and llama.cpp's `timings`. */
    usage: Record<string, unknown> | null;
    timings: Record<string, unknown> | null;
    /** An error the engine sent in the stream, or the body of a refused request. */
    error: string | null;
}

/** A request's messages. */
export function requestMessages(request: DebugRequest): DebugMessage[] {
    const messages = request.body.messages;
    return Array.isArray(messages) ? (messages as DebugMessage[]) : [];
}

/** The names of the tools offered. */
export function requestTools(request: DebugRequest): string[] {
    const tools = request.body.tools;
    if (!Array.isArray(tools)) return [];
    return tools.map((tool: { function?: { name?: unknown } }) => (typeof tool?.function?.name === 'string' ? tool.function.name : '?'));
}

/** A message's content as text: its text parts joined, any other part (an image) as its JSON. */
export function contentText(content: unknown): string {
    if (content == null) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content))
        return content.map((part: { type?: unknown; text?: unknown }) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : JSON.stringify(part))).join('\n');
    return JSON.stringify(content);
}

/** The system prompt: the system messages' text. */
export function systemPrompt(request: DebugRequest): string {
    return requestMessages(request)
        .filter((message) => message.role === 'system')
        .map((message) => contentText(message.content))
        .join('\n\n');
}

/** The last user message, on one line, for the row. */
export function lastUserText(request: DebugRequest, max = 160): string {
    const last = [...requestMessages(request)].reverse().find((message) => message.role === 'user');
    return contentText(last?.content).replace(/\s+/g, ' ').trim().slice(0, max);
}

/** A response's raw body read back as a reply: the `data:` events of a stream, or a plain body (a refusal). */
export function parseReply(raw: string): DebugReply {
    const reply: DebugReply = { text: '', thinking: '', toolCalls: [], finishReason: null, usage: null, timings: null, error: null };
    const calls: DebugToolCall[] = [];
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const events = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
    if (events.length === 0) {
        if (raw.trim()) reply.error = raw.trim();
        return reply;
    }
    for (const data of events) {
        if (data === '[DONE]') continue;
        let json: {
            choices?: { delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; tool_calls?: unknown }; finish_reason?: unknown }[];
            usage?: Record<string, unknown> | null;
            timings?: Record<string, unknown> | null;
            error?: unknown;
        };
        try {
            json = JSON.parse(data);
        } catch {
            continue;
        }
        if (json.error) reply.error = typeof json.error === 'string' ? json.error : JSON.stringify(json.error);
        const choice = json.choices?.[0];
        const delta = choice?.delta;
        if (typeof delta?.content === 'string') reply.text += delta.content;
        const reasoning = delta?.reasoning_content ?? delta?.reasoning;
        if (typeof reasoning === 'string') reply.thinking += reasoning;
        if (Array.isArray(delta?.tool_calls)) {
            for (const piece of delta.tool_calls as { index?: number; id?: string; function?: { name?: string; arguments?: string } }[]) {
                const index = typeof piece.index === 'number' ? piece.index : calls.length;
                const call = (calls[index] ??= { id: '', name: '', arguments: '' });
                if (piece.id) call.id = piece.id;
                if (piece.function?.name) call.name += piece.function.name;
                if (piece.function?.arguments) call.arguments += piece.function.arguments;
            }
        }
        if (typeof choice?.finish_reason === 'string') reply.finishReason = choice.finish_reason;
        if (json.usage) reply.usage = json.usage;
        if (json.timings) reply.timings = json.timings;
    }
    reply.toolCalls = calls.filter(Boolean);
    return reply;
}

/** JSON as text, indented; a tool call's arguments (a JSON string) shown as JSON when they are. */
export function pretty(value: unknown): string {
    if (typeof value === 'string') {
        try {
            return JSON.stringify(JSON.parse(value), null, 2);
        } catch {
            return value;
        }
    }
    return JSON.stringify(value, null, 2);
}

/** A request as it went: its line, headers, then its body. */
export function requestText(request: DebugRequest): string {
    const headers = Object.entries(request.headers).map(([key, value]) => `${key}: ${value}`);
    return [`${request.method} ${request.url}`, ...headers, '', JSON.stringify(request.body, null, 2)].join('\n');
}

/** A response as it came: its status, headers, then its body. */
export function responseText(response: DebugResponse): string {
    const headers = Object.entries(response.headers).map(([key, value]) => `${key}: ${value}`);
    return [`HTTP ${response.status || '—'}`, ...headers, '', response.raw].join('\n');
}

/** Adds a request to the exchanges, newest first, at most `kept`. */
export function addRequest(list: DebugExchange[], request: DebugRequest, kept = DEBUG_KEPT): DebugExchange[] {
    return [{ request, response: null }, ...list].slice(0, kept);
}

/** Its answer, to the request it answers; one whose request isn't here (it was asked before Capture) is dropped. */
export function addResponse(list: DebugExchange[], response: DebugResponse): DebugExchange[] {
    const at = list.findIndex((exchange) => exchange.request.id === response.id);
    if (at < 0) return list;
    const next = [...list];
    next[at] = { ...next[at]!, response };
    return next;
}

function savedCapture(): boolean {
    try {
        return localStorage.getItem(DEBUG_CAPTURE_KEY) === 'on';
    } catch {
        return false;
    }
}

/**
 * The debug stream for the page: open while Capture is on and the page is open, reconnecting after it ends (the access
 * token expired) or fails; closed when Capture is turned off or the page goes.
 */
export function useDebugStream() {
    const capture = ref(savedCapture());
    const exchanges: Ref<DebugExchange[]> = shallowRef([]);
    const live = ref(false);
    const error = ref('');
    let abort: AbortController | null = null;
    let gone = false;

    async function run(): Promise<void> {
        const mine = new AbortController();
        abort = mine;
        while (!mine.signal.aborted) {
            try {
                await api.debug.stream(
                    {
                        start: () => {
                            live.value = true;
                            error.value = '';
                        },
                        request: (request) => (exchanges.value = addRequest(exchanges.value, request)),
                        response: (response) => (exchanges.value = addResponse(exchanges.value, response))
                    },
                    mine.signal
                );
            } catch (err) {
                if (!mine.signal.aborted) error.value = errorMessage(err);
            }
            live.value = false;
            if (mine.signal.aborted) return;
            await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
    }

    watch(
        capture,
        (on) => {
            try {
                localStorage.setItem(DEBUG_CAPTURE_KEY, on ? 'on' : 'off');
            } catch {
                // Not remembered: it still applies on this page.
            }
            abort?.abort();
            abort = null;
            live.value = false;
            error.value = '';
            if (on && !gone) void run();
        },
        { immediate: true }
    );

    onBeforeUnmount(() => {
        gone = true;
        abort?.abort();
    });

    const clear = () => (exchanges.value = []);
    return { capture, exchanges, live, error, clear };
}
