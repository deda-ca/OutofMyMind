import type { A2uiAction, SurfaceMessage } from '@jarvis/a2ui';
import z from 'zod';

import type { ProviderAction, ProviderSource, ProviderStatus, ToolEffect, ToolNotice } from './types.ts';

// What a tool is (docs/tools.md, Concepts): one function the model may call, with what it does to data. Tools come in
// groups, a provider each: built-in providers and plugins implement `ToolProvider` here; an MCP server is
// wrapped in one (`McpProvider`, in the server). The rest of Jarvis sees only `ToolProvider`.

/** What a tool gave back: text for the model, and whether it is a failure (the model is told, and may try again). */
export interface ToolOutcome {
    text: string;
    isError?: boolean;
    /**
     * This result carries text from outside (a run with the network, though the tool isn't `external` itself): the
     * reply is tainted from here on, as after an MCP server (docs/scripts.md, Untrusted input).
     */
    outside?: boolean;
}

/** What a call that asks says (docs/tools.md, Asking before acting): what it will do, and an Always it may offer. */
export interface ToolAskAnswer {
    summary: string;
    /** "Always allow ffmpeg": a third answer, which makes the tool save its own rule. Never offered after reading from outside. */
    always?: { label: string };
    /**
     * A form in place of Allow and Deny (docs/a2ui.md, Secrets): a surface the tool's code built with `@jarvis/a2ui`'s
     * `buildForm` and `ui` (profile `code`, so it may hold a `SecretField`). Its answer's values replace the arguments of the
     * same name, and what was typed in its `SecretField`s comes to `run` in `ToolContext.secret`, by slot. Cancel is a Deny.
     */
    form?: { title: string; surface: SurfaceMessage };
}

/** What became of a form: answered, cancelled, not answered in time, or the reply stopped. */
export type ToolFormOutcome = 'answered' | 'cancelled' | 'expired' | 'stopped';

/** A form a tool shows in the conversation (docs/a2ui.md, Forms in a conversation): its surface, and once it ends, the answer. */
export interface ToolForm {
    title: string;
    surface: SurfaceMessage;
    /** The answer, as the screen sent it (no secret ever: those come apart). */
    answer?: A2uiAction;
    /** Absent while it waits. */
    outcome?: ToolFormOutcome;
}

/** What `ask` is told about the reply. */
export interface ToolAskContext {
    /** Whether the reply has read from outside so far (an MCP server, a tool that leaves the machine, a result marked `outside`). */
    readOutside: boolean;
}

/** What a tool's run gets besides its arguments. */
export interface ToolContext {
    /** Aborted when the reply is stopped: a long tool should stop too. */
    signal: AbortSignal;
    /** The conversation the reply is in, when there is one: a notification sent from it says so. */
    conversationId?: number;
    /** The agent replying, when there is one: memory tools look up what applies to it. */
    agentId?: number;
    /** The model replying (`<engine>/<model>`), when there is one: `web__fetch` reads a page with it for a question. */
    model?: string;
    /** Whether the reply has read from outside so far: a tool decides what that means for it (docs/scripts.md, Untrusted input). */
    readOutside?: boolean;
    /** How the owner allowed a call that asked: once, or Always (the tool saves its own rule). Absent: it didn't ask. */
    approval?: 'once' | 'always';
    /** No one is there to answer (a scheduled task's reply). */
    unattended?: boolean;
    /** The call's id, as the model gave it: `screen__act` waits for the tab's answer to this call (docs/bubble.md, Step 5). */
    callId?: string;
    /**
     * Shows a form under the call (`form__ask`): called with no `outcome` while it waits (the screens draw it), then once
     * more with how it ended (the call's record keeps it). Absent: nowhere to show one.
     */
    form?: (form: ToolForm) => void;
    /** What the owner typed in the `SecretField`s of the call's form (`ToolAskAnswer.form`), by slot. Never logged or kept. */
    secret?: Readonly<Record<string, string>>;
    /** How many calls of this tool failed earlier in the reply: a tool that makes the model try again can stop it (`form__ask`). */
    attempt?: number;
}

/** One tool, as the model is offered it. */
export interface Tool {
    /** Its name within the provider (`write`); the model sees `<provider>__<name>`. */
    name: string;
    /** For the model: what it does and when to use it. */
    description: string;
    /**
     * Its description as it is now, for one that changes with the data (`screen__open` lists the to-do lists): asked each
     * time a reply's tools are made, `description` standing in if it fails. The Tools screen shows `description`.
     */
    describe?(): Promise<string>;
    /** Its arguments' JSON schema (an object). */
    parameters: Record<string, unknown>;
    /** What it does to data, as it declares it (docs/tools.md, Effects). */
    effect: ToolEffect;
    /** Whether it leaves this machine. */
    external: boolean;
    /** Runs it. `args` is what the model sent, parsed from JSON but not yet checked. A thrown error is a failed result. */
    run(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome>;
    /**
     * Whether this call asks the owner first, unless they said otherwise for the tool (docs/tools.md, Asking before
     * acting): null runs it; a string asks, saying what it will do ("Click Place order on amazon.ca"); '' asks with the
     * call itself as the summary. Without it, a call doesn't ask unless the owner set the tool to.
     */
    ask?(args: Record<string, unknown>, context?: ToolAskContext): Promise<string | ToolAskAnswer | null>;
    /** Every call asks, and the owner can't set it to Never: what it does can't be undone (an email sent). */
    alwaysAsks?: boolean;
    /**
     * Whether a call asks is the tool's own rule, which the owner can't set to Never: a blanket Never would skip the asks
     * that must stay (a destructive command, a run after reading from outside: docs/scripts.md, Permissions).
     */
    asksByRule?: boolean;
}

/** A group of tools: an id, how it is shown, what it tells the model, and its tools. */
export interface ToolProvider {
    readonly id: string;
    readonly name: string;
    readonly icon: string;
    readonly description: string;
    readonly source: ProviderSource;
    /** An MCP server's: where it came from (`mcp/weather`, `config.jsonc`). */
    readonly from: string | null;
    /** For the model, added to the system prompt when any of its tools is offered. One or two lines. `{{user}}` works. */
    readonly instructions: string;
    /** Whether it can be used now, and why not. A built-in provider is always ready. */
    status(): { status: ProviderStatus; error: string | null };
    /** Its tools now (an MCP server's are known once it has started). */
    tools(): Tool[];
    /** What isn't working as it should while it still is (a search engine refusing), for the Tools screen. */
    notices?(): ToolNotice[] | Promise<ToolNotice[]>;
    /** What the owner can do to it now, as buttons on the Tools screen (the browser's Open and Close). */
    actions?(): ProviderAction[];
    /** Does one of `actions()`. A failure it reports in its status or notices; a throw is an unexpected error. */
    act?(action: string): Promise<void>;
    /** Called when the server starts and stops (an MCP server's process). */
    start?(): Promise<void>;
    stop?(): Promise<void>;
}

/** A failure a tool reports to the model in its own words: thrown by a built-in tool's `run`, it becomes the result. */
export class ToolFailure extends Error {}

/**
 * A built-in tool from a zod schema for its arguments: the schema becomes the JSON schema the model sees, and checks what
 * the model sends before `run` gets it. A refused argument is a failed result naming the problem, so the model can fix it.
 * `effect` is required: every built-in tool says what it does (docs/tools.md, Effects).
 */
export function defineTool<Schema extends z.ZodObject>(tool: {
    name: string;
    description: string;
    /** Its description as it is now, when it changes with the data (`Tool.describe`). */
    describe?: () => Promise<string>;
    effect: ToolEffect;
    /** Whether it leaves this machine. Default: no. */
    external?: boolean;
    args: Schema;
    run(args: z.infer<Schema>, context: ToolContext): Promise<ToolOutcome | string>;
    /**
     * Whether a call asks the owner first (docs/tools.md, Asking before acting): `true` for every call, or a function of
     * its arguments giving what it will do, or null when this call needn't ask. Arguments that are refused don't ask.
     */
    ask?: true | ((args: z.infer<Schema>, context: ToolAskContext) => string | ToolAskAnswer | null | Promise<string | ToolAskAnswer | null>);
    /** Every call asks, whatever the owner set on the Tools screen (they can't choose Never): with `ask` for its summary. */
    alwaysAsks?: boolean;
    /** Whether a call asks is `ask`'s rule, and the owner can't set it to Never (`Tool.asksByRule`). */
    asksByRule?: boolean;
}): Tool {
    const { $schema: _schema, ...parameters } = z.toJSONSchema(tool.args, { io: 'input' }) as Record<string, unknown>;
    return {
        name: tool.name,
        description: tool.description,
        parameters,
        effect: tool.effect,
        external: tool.external ?? false,
        ...(tool.describe ? { describe: tool.describe } : {}),
        ...(tool.alwaysAsks ? { alwaysAsks: true } : {}),
        ...(tool.asksByRule ? { asksByRule: true } : {}),
        ...(tool.ask || tool.alwaysAsks
            ? {
                  ask: async (args: Record<string, unknown>, context: ToolAskContext = { readOutside: false }) => {
                      const parsed = tool.args.safeParse(args);
                      if (!parsed.success) return null;
                      if (!tool.ask || tool.ask === true) return '';
                      const summary = await tool.ask(parsed.data, context);
                      return summary === null && tool.alwaysAsks ? '' : summary;
                  }
              }
            : {}),
        run: async (args, context) => {
            const parsed = tool.args.safeParse(args);
            if (!parsed.success) {
                const problems = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join('; ');
                return { text: `The arguments were refused (${problems}). Nothing was done.`, isError: true };
            }
            try {
                const outcome = await tool.run(parsed.data, context);
                return typeof outcome === 'string' ? { text: outcome } : outcome;
            } catch (error) {
                if (error instanceof ToolFailure) return { text: error.message, isError: true };
                throw error;
            }
        }
    };
}

/** A built-in provider: always ready, its tools fixed. */
export abstract class BuiltInProvider implements ToolProvider {
    abstract readonly id: string;
    abstract readonly name: string;
    abstract readonly icon: string;
    abstract readonly description: string;
    abstract readonly instructions: string;
    readonly source: ProviderSource = 'builtin';
    readonly from = null;
    private list: Tool[] | null = null;

    /** Its tools, made once. */
    protected abstract makeTools(): Tool[];

    public tools(): Tool[] {
        this.list ??= this.makeTools();
        return this.list;
    }

    public status(): { status: ProviderStatus; error: string | null } {
        return { status: 'ready', error: null };
    }
}

/** A plugin's provider (docs/plugins.md): a built-in provider in all but where it comes from. */
export abstract class PluginProvider extends BuiltInProvider {
    override readonly source: ProviderSource = 'plugin';
}
