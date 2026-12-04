import { PLUGIN_LABEL, breakTags, wrapPlugin } from '@jarvis/module';

import type { Logger } from '../utility/index.ts';
import { McpClient, McpError, type McpServerInfo, type McpToolHints } from '../utility/mcp.ts';
import { TOOL_RESULT_MAX, type McpEntry, type ProviderSource, type ProviderStatus, type ToolNature } from '../types/index.ts';
import type { Tool, ToolOutcome, ToolProvider } from './tool.ts';

/** How long after a failure a call may start a failed server again. */
const RETRY_AFTER_MS = 30_000;
/** The environment every MCP server gets, from Jarvis's own: enough to run a program, no secrets. */
const BASE_ENV = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'USER', 'NODE_EXTRA_CA_CERTS'];
/** The most of a plugin's instructions the model is given (docs/tools.md, What the model sees of a plugin). */
export const PLUGIN_INSTRUCTIONS_MAX = 2000;
/** The most of a plugin tool's description the model is offered. */
export const PLUGIN_DESCRIPTION_MAX = 1000;
/** The most of a result, wrapped and labelled, so the toolset's cut (`TOOL_RESULT_MAX`) never cuts off the wrapper's end. */
const WRAPPED_MAX = TOOL_RESULT_MAX - 200;

/**
 * A plugin's text as the model is given it (docs/tools.md, What the model sees of a plugin): labelled, and wrapped with the
 * plugin's name as its source, so nothing in it can close the wrapper. A long text is cut inside the wrapper, saying so.
 */
export function pluginText(text: string, plugin: string): string {
    const wrapped = (inside: string) => `${PLUGIN_LABEL}\n${wrapPlugin(inside, plugin)}`;
    let inside = text;
    let out = wrapped(inside);
    // Breaking up a `<plugin` inside adds a character, so cut by what the wrapped text is over: each one cut takes one off.
    if (out.length > WRAPPED_MAX) {
        inside = inside.slice(0, inside.length - (out.length - WRAPPED_MAX));
        out = wrapped(inside);
    }
    return inside.length < text.length ? `${out}\n[Cut: only the first ${inside.length} of ${text.length} characters are shown.]` : out;
}

/** A text trimmed to at most `max` characters, cut with `…`. */
function bounded(text: string, max: number): string {
    const trimmed = text.trim();
    return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** A tool's parameters (a JSON schema) with every tag in their text broken up, as its description's are. */
function tamed<T>(value: T): T {
    return JSON.parse(breakTags(JSON.stringify(value))) as T;
}

/**
 * What an MCP tool does, from its hints (docs/tools.md, Effects), with MCP's own defaults: a tool that says nothing is
 * destructive and external, so it reaches no read-only or offline Jarvis until you say otherwise.
 */
export function natureFromHints(hints: McpToolHints): ToolNature {
    const effect = hints.readOnlyHint === true ? 'read' : hints.destructiveHint === false ? 'write' : 'destructive';
    return { effect, external: hints.openWorldHint !== false };
}

/**
 * A plugin (docs/tools.md, Plugins): an MCP server, started with Jarvis, its tools listed when it starts and called
 * through it. A server that fails (exits, or doesn't start) is `failed` with why; a call after `RETRY_AFTER_MS` starts it
 * again, and so does Reload.
 */
export class McpProvider implements ToolProvider {
    readonly id: string;
    readonly name: string;
    readonly icon: string;
    readonly source: ProviderSource = 'plugin';
    readonly entry: McpEntry;
    readonly from: string;
    private readonly logger: Logger;
    private readonly env: NodeJS.ProcessEnv;
    private client: McpClient | null = null;
    private info: McpServerInfo | null = null;
    private state: ProviderStatus = 'starting';
    private error: string | null = null;
    private failedAt = 0;
    private starting: Promise<void> | null = null;

    /** `from` says where it came from (`plugins/stocks`); `env` is where the base environment is taken from (Jarvis's own). */
    constructor(entry: McpEntry, from: string, logger: Logger, env: NodeJS.ProcessEnv = process.env) {
        this.entry = entry;
        this.from = from;
        this.id = entry.id;
        this.name = entry.name;
        this.icon = entry.icon;
        this.logger = logger.child({ plugin: entry.id });
        this.env = env;
    }

    /** What the config entry or `plugin.json` says, else the name the server gives itself (on one line, short, no tags). */
    get description(): string {
        const server = bounded(breakTags((this.info?.name ?? '').replace(/\s+/g, ' ')), 60);
        return breakTags(this.entry.description.replace(/\s+/g, ' ')) || (server ? `The MCP server "${server}".` : 'An MCP server.');
    }

    /** The plugin's own text, cut to `PLUGIN_INSTRUCTIONS_MAX`: the toolset gives it to the model as untrusted (`pluginText`). */
    get instructions(): string {
        return bounded(this.info?.instructions ?? '', PLUGIN_INSTRUCTIONS_MAX);
    }

    public status(): { status: ProviderStatus; error: string | null } {
        return { status: this.state, error: this.error };
    }

    public tools(): Tool[] {
        return (this.info?.tools ?? []).map((tool) => ({
            name: tool.name,
            description: bounded(breakTags(tool.description), PLUGIN_DESCRIPTION_MAX),
            parameters: tamed(tool.inputSchema),
            ...natureFromHints(tool.annotations),
            run: (args, context) => this.call(tool.name, args, context.signal)
        }));
    }

    /** Starts the server, once at a time. Never throws: a failure is the status. */
    public start(): Promise<void> {
        this.starting ??= this.launch().finally(() => (this.starting = null));
        return this.starting;
    }

    public async stop(): Promise<void> {
        this.client?.close();
        this.client = null;
    }

    private async launch(): Promise<void> {
        this.client?.close();
        this.state = 'starting';
        this.error = null;
        const env: Record<string, string> = {};
        for (const name of BASE_ENV) if (this.env[name] !== undefined) env[name] = this.env[name]!;
        Object.assign(env, this.entry.env);
        const client = new McpClient({ command: this.entry.command, args: this.entry.args, cwd: this.entry.cwd, env }, this.logger);
        this.client = client;
        client.onExit((reason) => {
            if (this.client !== client) return;
            this.client = null;
            this.failed(reason);
        });
        try {
            this.info = await client.start();
            if (this.client !== client) return;
            this.state = 'ready';
            this.logger.info({ server: this.info.name, tools: this.info.tools.length }, 'Plugin started.');
        } catch (error) {
            if (this.client !== client) return;
            client.close();
            this.client = null;
            this.failed((error as Error).message);
        }
    }

    private failed(reason: string): void {
        this.state = 'failed';
        this.error = reason;
        this.failedAt = Date.now();
        this.logger.warn({ reason }, 'Plugin failed.');
    }

    /**
     * A call through the server; a failed one is started again first when it failed long enough ago. Whatever the plugin
     * said (its result, its error, why it stopped) reaches the model as its untrusted text (`pluginText`).
     */
    private async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
        if (this.state === 'failed' && Date.now() - this.failedAt > RETRY_AFTER_MS) await this.start();
        if (this.state === 'starting') await this.starting;
        if (!this.client || this.state !== 'ready')
            return { text: this.error ? `${this.name} is not available:\n${pluginText(this.error, this.name)}` : `${this.name} is not available: it is starting.`, isError: true };
        try {
            const result = await this.client.call(name, args, signal, this.entry.timeout);
            return { text: result.text ? pluginText(result.text, this.name) : '(no output)', isError: result.isError };
        } catch (error) {
            if (error instanceof McpError) return { text: `${this.name} failed:\n${pluginText(error.message, this.name)}`, isError: true };
            throw error;
        }
    }
}
