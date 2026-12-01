import type { Logger } from '../utility/index.ts';
import { McpClient, McpError, type McpServerInfo, type McpToolHints } from '../utility/mcp.ts';
import type { McpEntry, ProviderSource, ProviderStatus, ToolNature } from '../types/index.ts';
import type { Tool, ToolOutcome, ToolProvider } from './tool.ts';

/** How long after a failure a call may start a failed server again. */
const RETRY_AFTER_MS = 30_000;
/** The environment every MCP server gets, from Jarvis's own: enough to run a program, no secrets. */
const BASE_ENV = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'USER', 'NODE_EXTRA_CA_CERTS'];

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

    /** `from` says where it came from (`plugins/weather`); `env` is where the base environment is taken from (Jarvis's own). */
    constructor(entry: McpEntry, from: string, logger: Logger, env: NodeJS.ProcessEnv = process.env) {
        this.entry = entry;
        this.from = from;
        this.id = entry.id;
        this.name = entry.name;
        this.icon = entry.icon;
        this.logger = logger.child({ plugin: entry.id });
        this.env = env;
    }

    get description(): string {
        return this.entry.description || (this.info?.name ? `The MCP server "${this.info.name}".` : 'An MCP server.');
    }

    get instructions(): string {
        return this.info?.instructions.trim() ?? '';
    }

    public status(): { status: ProviderStatus; error: string | null } {
        return { status: this.state, error: this.error };
    }

    public tools(): Tool[] {
        return (this.info?.tools ?? []).map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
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

    /** A call through the server; a failed one is started again first when it failed long enough ago. */
    private async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
        if (this.state === 'failed' && Date.now() - this.failedAt > RETRY_AFTER_MS) await this.start();
        if (this.state === 'starting') await this.starting;
        if (!this.client || this.state !== 'ready') return { text: `${this.name} is not available: ${this.error ?? 'it is starting'}.`, isError: true };
        try {
            const result = await this.client.call(name, args, signal, this.entry.timeout);
            return { text: result.text || '(no output)', isError: result.isError };
        } catch (error) {
            if (error instanceof McpError) return { text: `${this.name} failed: ${error.message}`, isError: true };
            throw error;
        }
    }
}
