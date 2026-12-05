import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

import type { Logger } from './logger.ts';

// A small MCP client (docs/tools.md, MCP servers): an MCP server run as a child process, spoken to in JSON-RPC over its
// stdin and stdout, one message per line, as the MCP stdio transport says. Only what Jarvis needs: `initialize`,
// `tools/list` and `tools/call`; a `ping` from the server is answered, and any other request it makes is refused.

/** The protocol version Jarvis asks for. A server answers with the one it speaks; any is accepted. */
export const MCP_PROTOCOL_VERSION = '2025-06-18';
/** How long `initialize` and `tools/list` may take. */
const START_TIMEOUT_MS = 20_000;
/** The longest line read from a server: a bigger message is a broken server. */
const LINE_MAX = 16 * 1024 * 1024;
/** How much of the server's stderr is kept, to say why it failed. */
const STDERR_TAIL = 2000;

/** One tool, as the server lists it. */
export interface McpTool {
    name: string;
    description: string;
    /** Its arguments' JSON schema. */
    inputSchema: Record<string, unknown>;
    /** What it says it does (MCP's tool annotations): only the hints Jarvis reads, each absent when not given. */
    annotations: McpToolHints;
}

/** MCP's hints about what a tool does (docs/tools.md, Effects). */
export interface McpToolHints {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    openWorldHint?: boolean;
}

/** What a server says about itself when it starts. */
export interface McpServerInfo {
    name: string;
    version: string;
    /** Its instructions for the model, if it gives any. */
    instructions: string;
    tools: McpTool[];
}

/** What a call gave back: its text (the text parts, joined), and whether the server marked it as a failure. */
export interface McpCallResult {
    text: string;
    isError: boolean;
}

/** The program to run. */
export interface McpSpec {
    command: string;
    args: string[];
    cwd?: string;
    /** The whole environment it gets. */
    env: Record<string, string>;
}

interface Pending {
    resolve(value: unknown): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
}

/** An MCP server that failed: it couldn't start, exited, answered with an error, or took too long. */
export class McpError extends Error {}

/** One MCP server process, and the requests to it. `start()` once; `close()` when done. */
export class McpClient {
    private readonly spec: McpSpec;
    private readonly logger: Logger;
    private child: ChildProcess | null = null;
    private nextId = 1;
    private readonly pending = new Map<number, Pending>();
    private buffer = '';
    private stderrTail = '';
    private exitListener: ((reason: string) => void) | null = null;
    private closed = false;

    constructor(spec: McpSpec, logger: Logger) {
        this.spec = spec;
        this.logger = logger;
    }

    /** Called once when the process ends without `close()`: it exited, or couldn't be started. */
    public onExit(listener: (reason: string) => void): void {
        this.exitListener = listener;
    }

    /** Starts the process, then `initialize` and `tools/list`. Throws `McpError` with the reason. */
    public async start(): Promise<McpServerInfo> {
        const cwd = this.spec.cwd ?? (path.isAbsolute(this.spec.command) ? path.dirname(this.spec.command) : undefined);
        const child = spawn(this.spec.command, this.spec.args, { cwd, env: this.spec.env, stdio: ['pipe', 'pipe', 'pipe'] });
        this.child = child;
        child.stdout!.setEncoding('utf8');
        child.stdout!.on('data', (chunk: string) => this.read(chunk));
        child.stderr!.setEncoding('utf8');
        child.stderr!.on('data', (chunk: string) => {
            this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL);
            for (const line of chunk.split('\n')) if (line.trim()) this.logger.debug({ stderr: line.slice(0, 1000) }, 'MCP server output.');
        });
        // A write to a server that has gone is reported by its exit, not here.
        child.stdin!.on('error', () => undefined);
        child.on('error', (error) => this.ended(`It could not be started: ${error.message}`));
        child.on('exit', (code, signal) => this.ended(`It exited (${signal ?? `code ${code}`})${this.stderrTail.trim() ? `: ${lastLines(this.stderrTail)}` : ''}`));

        const init = (await this.request('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'jarvis', version: '2' } }, START_TIMEOUT_MS)) as {
            serverInfo?: { name?: unknown; version?: unknown };
            instructions?: unknown;
        };
        this.notify('notifications/initialized');
        const tools: McpTool[] = [];
        let cursor: string | undefined;
        do {
            const page = (await this.request('tools/list', cursor ? { cursor } : {}, START_TIMEOUT_MS)) as { tools?: unknown[]; nextCursor?: unknown };
            for (const tool of page.tools ?? []) {
                const item = tool as { name?: unknown; description?: unknown; inputSchema?: unknown; annotations?: Record<string, unknown> };
                if (typeof item.name !== 'string' || !item.name) continue;
                const annotations: McpToolHints = {};
                for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint'] as const) if (typeof item.annotations?.[hint] === 'boolean') annotations[hint] = item.annotations[hint];
                tools.push({
                    name: item.name,
                    description: typeof item.description === 'string' ? item.description : '',
                    inputSchema: item.inputSchema && typeof item.inputSchema === 'object' ? (item.inputSchema as Record<string, unknown>) : { type: 'object', properties: {} },
                    annotations
                });
            }
            cursor = typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : undefined;
        } while (cursor);
        return {
            name: typeof init.serverInfo?.name === 'string' ? init.serverInfo.name : '',
            version: typeof init.serverInfo?.version === 'string' ? init.serverInfo.version : '',
            instructions: typeof init.instructions === 'string' ? init.instructions : '',
            tools
        };
    }

    /** Calls a tool. Aborting `signal` cancels it (and tells the server). Throws `McpError` when the server fails or is too slow. */
    public async call(name: string, args: Record<string, unknown>, signal: AbortSignal, timeoutMs: number): Promise<McpCallResult> {
        const result = (await this.request('tools/call', { name, arguments: args }, timeoutMs, signal)) as { content?: unknown[]; isError?: unknown; structuredContent?: unknown };
        const parts: string[] = [];
        for (const item of result.content ?? []) {
            const part = item as { type?: unknown; text?: unknown; resource?: { text?: unknown; uri?: unknown } };
            if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
            else if (part.type === 'resource' && typeof part.resource?.text === 'string') parts.push(part.resource.text);
            else if (typeof part.type === 'string') parts.push(`[${part.type} content, not shown]`);
        }
        if (parts.length === 0 && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
        return { text: parts.join('\n'), isError: result.isError === true };
    }

    /** Ends the process (stdin closed, then SIGTERM), and fails what is still waiting. */
    public close(): void {
        if (this.closed) return;
        this.closed = true;
        this.failAll('The MCP server was stopped.');
        const child = this.child;
        if (!child) return;
        child.stdin?.end();
        if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
            const timer = setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), 2000);
            timer.unref();
        }
    }

    /** A request, and its result. */
    private request(method: string, params: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
        if (this.closed || !this.child) return Promise.reject(new McpError('The MCP server is not running.'));
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const done = () => {
                clearTimeout(timer);
                this.pending.delete(id);
                signal?.removeEventListener('abort', onAbort);
            };
            const timer = setTimeout(() => {
                done();
                this.notify('notifications/cancelled', { requestId: id, reason: 'timeout' });
                reject(new McpError(`It took longer than ${Math.round(timeoutMs / 1000)} s.`));
            }, timeoutMs);
            const onAbort = () => {
                done();
                this.notify('notifications/cancelled', { requestId: id, reason: 'cancelled' });
                reject(new McpError('Cancelled.'));
            };
            if (signal?.aborted) return onAbort();
            signal?.addEventListener('abort', onAbort, { once: true });
            this.pending.set(id, {
                resolve: (value) => {
                    done();
                    resolve(value);
                },
                reject: (error) => {
                    done();
                    reject(error);
                },
                timer
            });
            this.send({ jsonrpc: '2.0', id, method, params });
        });
    }

    private notify(method: string, params?: Record<string, unknown>): void {
        this.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    }

    private send(message: unknown): void {
        const stdin = this.child?.stdin;
        if (stdin && !stdin.destroyed && stdin.writable) stdin.write(`${JSON.stringify(message)}\n`);
    }

    /** Lines from the server: answers to our requests, its own requests, and notifications (ignored). */
    private read(chunk: string): void {
        this.buffer += chunk;
        if (this.buffer.length > LINE_MAX) {
            this.logger.warn('An MCP server sent a message too long to read; stopping it.');
            this.buffer = '';
            this.close();
            return;
        }
        let end: number;
        while ((end = this.buffer.indexOf('\n')) >= 0) {
            const line = this.buffer.slice(0, end).trim();
            this.buffer = this.buffer.slice(end + 1);
            if (!line) continue;
            let message: { id?: unknown; method?: unknown; result?: unknown; error?: { message?: unknown } };
            try {
                message = JSON.parse(line) as typeof message;
            } catch {
                this.logger.debug({ line: line.slice(0, 500) }, 'An MCP server wrote a line that is not JSON.');
                continue;
            }
            if (typeof message.method === 'string') {
                // A request from the server: only ping is answered.
                if (message.id !== undefined) {
                    if (message.method === 'ping') this.send({ jsonrpc: '2.0', id: message.id, result: {} });
                    else this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Jarvis does not offer ${message.method}` } });
                }
                continue;
            }
            const pending = typeof message.id === 'number' ? this.pending.get(message.id) : undefined;
            if (!pending) continue;
            if (message.error) pending.reject(new McpError(typeof message.error.message === 'string' ? message.error.message : 'The server answered with an error.'));
            else pending.resolve(message.result ?? {});
        }
    }

    /** The process ended (or never started): everything waiting fails with why. */
    private ended(reason: string): void {
        if (this.closed) return;
        this.closed = true;
        this.failAll(reason);
        this.exitListener?.(reason);
    }

    private failAll(reason: string): void {
        for (const pending of [...this.pending.values()]) pending.reject(new McpError(reason));
        this.pending.clear();
    }
}

/** The last few lines of a text, on one line: why a server failed. */
function lastLines(text: string): string {
    return text.trim().split('\n').slice(-3).join(' ').slice(0, 500);
}
