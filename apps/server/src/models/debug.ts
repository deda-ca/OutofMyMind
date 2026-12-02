import type { Logger } from '../utility/index.ts';

// System → Debug (docs/debug.md): every request to a model and its answer, exactly as sent and received, live to the
// Debug pages open with capture on. Nothing is kept: with no page listening, `begin` returns null and a reply costs
// nothing more.

/** At most this many Debug pages listen at once: each gets a copy of every request. */
export const DEBUG_STREAMS = 3;
/** A response's raw text past this is cut (a long reply with its thinking is a few MB of events). */
export const DEBUG_RAW_MAX = 4 * 1024 * 1024;
/** A string in a request longer than this that is a data URL (an image, a file) is shown as its type and size. */
const DATA_URL_MIN = 256;

/** A request to a model, as sent. */
export interface DebugRequest {
    id: number;
    at: string;
    /** The engine's name, and the model asked. */
    engine: string;
    model: string;
    method: 'POST';
    url: string;
    /** Keys and tokens are hidden. */
    headers: Record<string, string>;
    /** The JSON body as sent, a data URL (an image) as `[image/jpeg, 240 KB]`. */
    body: unknown;
}

/** Its answer, once it ended. */
export interface DebugResponse {
    id: number;
    at: string;
    /** 0: no answer (the engine couldn't be reached, or the request was stopped before one). */
    status: number;
    headers: Record<string, string>;
    /** The body as received: for a streamed reply, the raw Server-Sent Events. */
    raw: string;
    /** `raw` was cut at `DEBUG_RAW_MAX`. */
    truncated: boolean;
    /** From sending to the first byte of the body; null when none came. */
    firstByteMs: number | null;
    durationMs: number;
    /** `done`: as a reply ends; `stopped` (by the user, or a newer request); `noAnswer` (nothing for too long); `failed`. */
    ended: DebugEnd;
    /** Why it failed, as the reply's error: its i18n key and values. */
    error: { key: string; params: Record<string, string | number> } | null;
}

export type DebugEnd = 'done' | 'stopped' | 'noAnswer' | 'failed';

export type DebugEvent = { type: 'request'; request: DebugRequest } | { type: 'response'; response: DebugResponse };

/** One request being followed: what came back, then how it ended. Only the first `end` counts. */
export interface DebugExchange {
    /** The answer's status and headers arrived. */
    answered(status: number, headers: Headers): void;
    /** A piece of the body. */
    received(text: string): void;
    /** It ended: as a reply ends, or not (`error`: why it failed). */
    end(ended: DebugEnd, error?: DebugResponse['error']): void;
}

/** What the engines are given: a request to follow, or null when no page listens. */
export interface DebugTap {
    begin(request: Omit<DebugRequest, 'id' | 'at' | 'method'>): DebugExchange | null;
}

/** A response body passed on as it is, each piece copied to `exchange` as text. */
export async function* debugCopy(body: AsyncIterable<Uint8Array>, exchange: DebugExchange): AsyncGenerator<Uint8Array> {
    const decoder = new TextDecoder();
    for await (const chunk of body) {
        const text = decoder.decode(chunk, { stream: true });
        if (text) exchange.received(text);
        yield chunk;
    }
    const rest = decoder.decode();
    if (rest) exchange.received(rest);
}

/** What the debug model receives. */
export interface DebugContext {
    logger: Logger;
}

/** Headers as a plain object, keys and tokens hidden. */
export function debugHeaders(headers: Headers | Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers);
    for (const [key, value] of entries) out[key] = /^(authorization|x-api-key|api-key|cookie|set-cookie)$/i.test(key) ? '(hidden)' : value;
    return out;
}

/** A body with each long data URL (an image or a file sent to the model) as its type and size, the rest as it is. */
export function shortenDataUrls(value: unknown): unknown {
    if (typeof value === 'string') {
        if (value.length < DATA_URL_MIN) return value;
        const match = /^data:([^;,]*)[;,]/.exec(value);
        if (!match) return value;
        const comma = value.indexOf(',');
        const bytes = Math.round(((value.length - comma - 1) * 3) / 4);
        return `[${match[1] || 'data'}, ${bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024).toLocaleString('en')} KB`}]`;
    }
    if (Array.isArray(value)) return value.map(shortenDataUrls);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shortenDataUrls(item)]));
    return value;
}

/** The Debug pages listening (domain `debug`, area `system`), and the requests they are sent. */
export class DebugModel implements DebugTap {
    private readonly logger: Logger;
    private readonly listeners = new Map<number, { send: (event: DebugEvent) => void; end: () => void }>();
    private nextListener = 1;
    private nextId = 1;

    constructor(ctx: DebugContext) {
        this.logger = ctx.logger;
    }

    public start(): void {
        this.logger.debug('Debug model started.');
    }

    /** Ends every page's stream: they never end on their own, and the server waits for open requests when it stops. */
    public stop(): void {
        const all = [...this.listeners.values()];
        this.listeners.clear();
        for (const listener of all) listener.end();
    }

    /** How many pages listen. */
    public get count(): number {
        return this.listeners.size;
    }

    /**
     * A page listens: `send` is told each request and response from now on, `end` ends its stream (the server stops).
     * Returns how to stop; null when `DEBUG_STREAMS` listen already.
     */
    public listen(send: (event: DebugEvent) => void, end: () => void): (() => void) | null {
        if (this.listeners.size >= DEBUG_STREAMS) return null;
        const id = this.nextListener++;
        this.listeners.set(id, { send, end });
        this.logger.debug({ listening: this.listeners.size }, 'A Debug page is listening.');
        return () => {
            if (this.listeners.delete(id)) this.logger.debug({ listening: this.listeners.size }, 'A Debug page stopped listening.');
        };
    }

    public begin(request: Omit<DebugRequest, 'id' | 'at' | 'method'>): DebugExchange | null {
        if (this.listeners.size === 0) return null;
        const id = this.nextId++;
        const started = performance.now();
        this.publish({
            type: 'request',
            request: {
                id,
                at: new Date().toISOString(),
                engine: request.engine,
                model: request.model,
                method: 'POST',
                url: request.url,
                headers: debugHeaders(request.headers),
                body: shortenDataUrls(request.body)
            }
        });
        let status = 0;
        let headers: Record<string, string> = {};
        let raw = '';
        let truncated = false;
        let firstByte: number | null = null;
        let done = false;
        return {
            answered: (code, answer) => {
                status = code;
                headers = debugHeaders(answer);
            },
            received: (text) => {
                firstByte ??= performance.now();
                if (truncated) return;
                raw += text;
                if (raw.length > DEBUG_RAW_MAX) {
                    raw = raw.slice(0, DEBUG_RAW_MAX);
                    truncated = true;
                }
            },
            end: (ended, error) => {
                if (done) return;
                done = true;
                const now = performance.now();
                this.publish({
                    type: 'response',
                    response: {
                        id,
                        at: new Date().toISOString(),
                        status,
                        headers,
                        raw,
                        truncated,
                        firstByteMs: firstByte === null ? null : Math.round(firstByte - started),
                        durationMs: Math.round(now - started),
                        ended,
                        error: error ?? null
                    }
                });
            }
        };
    }

    /** Tells every page; one that fails stops listening. */
    private publish(event: DebugEvent): void {
        for (const [id, listener] of this.listeners) {
            try {
                listener.send(event);
            } catch {
                this.listeners.delete(id);
            }
        }
    }
}
