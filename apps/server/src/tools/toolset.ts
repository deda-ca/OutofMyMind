import { FORM_TITLE_MAX, FORM_SURFACE_BYTES_MAX, APPROVAL_SUMMARY_MAX, MEMORY_PROVIDER_ID, SKILL_PROVIDER_ID, TOOL_NAME_SEPARATOR, TOOL_RESULT_MAX, type Skill, type ToolAsk } from '../types/index.ts';
import { changesBy } from '../db/index.ts';
import { mcpText } from './mcp.ts';
import { jsonBytes, validateSurface, type SurfaceMessage } from '@jarvis/a2ui';
import type { ToolForm } from '@jarvis/plugin';
import type { Tool, ToolProvider } from './tool.ts';

/** A tool as the model is offered it (OpenAI's chat completions `tools`). */
export interface ChatTool {
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** What a call's record keeps of its provider. */
export interface ProviderInfo {
    id: string;
    name: string;
    icon: string;
}

/** A call's outcome, as the loop records it. */
export interface ToolRun {
    provider: ProviderInfo | null;
    tool: string;
    result: string;
    isError: boolean;
}

/** A tool offered in a reply, with its provider, and whether the owner set it to ask first (docs/tools.md, Asking before acting). */
export interface OfferedTool {
    provider: ToolProvider;
    tool: Tool;
    ask?: ToolAsk;
    /** Its description for this reply, when it changes with the data (`Tool.describe`); absent: the tool's own. */
    description?: string;
}

/** `skill__load`'s provider, as the transcript shows its calls. */
export const SKILL_PROVIDER: ProviderInfo = { id: SKILL_PROVIDER_ID, name: 'Skills', icon: '📘' };
/** The tool the model reads a skill with (docs/skills.md, How the model gets a skill). */
export const SKILL_LOAD_TOOL = `${SKILL_PROVIDER_ID}${TOOL_NAME_SEPARATOR}load`;

/** A tool's full name: `<provider>__<tool>`. */
export function toolName(provider: string, tool: string): string {
    return `${provider}${TOOL_NAME_SEPARATOR}${tool}`;
}

/** A tool name of the model's, split: the provider's id and the tool's name. */
export function splitToolName(name: string): { provider: string; tool: string } {
    const at = name.indexOf(TOOL_NAME_SEPARATOR);
    return at < 0 ? { provider: '', tool: name } : { provider: name.slice(0, at), tool: name.slice(at + TOOL_NAME_SEPARATOR.length) };
}

/** What a `Toolset` is made of. */
export interface ToolsetParts {
    /** The tools this reply may call: its agent's, as they are allowed now. */
    tools: OfferedTool[];
    /** The agent's skills. */
    skills?: Skill[];
    /** Every provider there is, to tell an unknown tool from one this agent may not use. */
    providers?: ToolProvider[];
    /** Fills placeholders (`{{user}}`) in a skill's text, as the system prompt's are. */
    fill?: (text: string) => string;
    /** The conversation the reply is in, given to every tool's run. */
    conversationId?: number;
    /** The agent replying, given to every tool's run. */
    agentId?: number;
    /** The model replying, given to every tool's run. */
    model?: string;
    /** Applied to every result: the Vault's secrets replaced by their names (docs/vault.md, Never to the model). */
    filter?: (text: string) => string;
    /** No one is there to answer (a scheduled task's reply): told to every tool's run. */
    unattended?: boolean;
    /** The message being answered is someone else's words (forwarded on a messenger, docs/messengers.md): read from outside from the start. */
    readOutside?: boolean;
}

/** What a call that asks says, as the loop shows it: what it will do, and the Always it offers (null: none). */
export interface CallApproval {
    summary: string;
    always: string | null;
    /** The form it asks with, in place of Allow and Deny (`ToolAskAnswer.form`): checked against the `code` profile. */
    form?: { title: string; surface: SurfaceMessage };
}

/** What a run is given besides its arguments, by the loop: where a form it shows goes, and the secrets its ask's form was given. */
export interface RunExtras {
    onForm?: (form: ToolForm) => void;
    secret?: Readonly<Record<string, string>>;
}

/**
 * The tools one reply may call (docs/tools.md, The loop) and the skills it has (docs/skills.md), as they are when the
 * reply starts. `run` never throws: an unknown tool, one this agent can't use, arguments that aren't a JSON object, and a
 * tool that fails are results the model is given, so it can explain or try again. Results are cut to `TOOL_RESULT_MAX`.
 */
/**
 * A tool's parameters as every engine takes them. zod writes a fixed-length list (`z.tuple`, Records' `sort: [field,
 * "asc"]`) as `prefixItems` with `items: false`, and llama.cpp refuses a `false` schema ("false schema is not
 * supported"), refusing the whole request with it. So `items: false` beside `prefixItems` becomes `maxItems`, which
 * says the same; anything else is left as it is. Pure: the tool's own schema isn't changed.
 */
export function engineSchema(schema: unknown): unknown {
    if (Array.isArray(schema)) return schema.map(engineSchema);
    if (!schema || typeof schema !== 'object') return schema;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema)) out[key] = engineSchema(value);
    if (out.items === false) {
        delete out.items;
        if (Array.isArray(out.prefixItems) && out.maxItems === undefined) out.maxItems = out.prefixItems.length;
    }
    return out;
}

export class Toolset {
    readonly skills: Skill[];
    private readonly byName = new Map<string, OfferedTool>();
    private readonly providers: ToolProvider[];
    private readonly fill: (text: string) => string;
    private readonly conversationId: number | undefined;
    private readonly agentId: number | undefined;
    private readonly model: string | undefined;
    private readonly filter: (text: string) => string;
    private readonly unattended: boolean;
    /**
     * Whether this reply has read from outside (an MCP server, a tool that leaves the machine, or a result marked `outside`): it
     * can't save memories then (docs/memory.md, Safety), and each tool is told (`readOutside`), to decide what it means for it.
     */
    private tainted = false;
    /** The calls of each tool that failed in this reply, by full name: told to its next run (`attempt`). */
    private readonly failures = new Map<string, number>();

    constructor(parts: ToolsetParts) {
        this.skills = parts.skills ?? [];
        this.providers = parts.providers ?? [...new Set(parts.tools.map((item) => item.provider))];
        this.fill = parts.fill ?? ((text) => text);
        this.conversationId = parts.conversationId;
        this.agentId = parts.agentId;
        this.model = parts.model;
        this.filter = parts.filter ?? ((text) => text);
        this.unattended = parts.unattended ?? false;
        this.tainted = parts.readOutside ?? false;
        for (const item of parts.tools) this.byName.set(toolName(item.provider.id, item.tool.name), item);
    }

    /** Whether there is anything to offer. */
    get empty(): boolean {
        return this.byName.size === 0 && !this.loadsSkills;
    }

    /** The full names of the tools offered (without `skill__load`). */
    get names(): string[] {
        return [...this.byName.keys()];
    }

    /** The tools, as the model is offered them: the agent's, then `skill__load` when it has skills to load. */
    public chatTools(): ChatTool[] {
        const tools: ChatTool[] = [...this.byName.entries()].map(([name, { tool, description }]) => ({
            type: 'function',
            function: { name, description: description ?? tool.description, parameters: engineSchema(tool.parameters) as Record<string, unknown> }
        }));
        if (this.loadsSkills)
            tools.push({
                type: 'function',
                function: {
                    name: SKILL_LOAD_TOOL,
                    description: 'Reads one of your skills: its instructions (with any templates), and the tools you can’t use for it. Load a skill before a task it covers, then follow it.',
                    parameters: { type: 'object', properties: { name: { type: 'string', description: 'The skill’s name, as listed.' } }, required: ['name'] }
                }
            });
        return tools;
    }

    /** The provider a tool name belongs to, if it is a provider's. */
    public providerOf(name: string): ProviderInfo | null {
        if (name === SKILL_LOAD_TOOL) return SKILL_PROVIDER;
        const provider = this.byName.get(name)?.provider ?? this.providers.find((item) => item.id === splitToolName(name).provider);
        return provider ? { id: provider.id, name: provider.name, icon: provider.icon } : null;
    }

    /**
     * The system prompt's block about the tools and skills (docs/tools.md, Agents; docs/skills.md): one line, each offered
     * provider's instructions, then the skills to load, then the skills loaded always, whole. Empty when there is nothing.
     */
    public prompt(): string {
        const { tools, skills } = this.promptParts();
        return [tools, skills].filter(Boolean).join('\n\n');
    }

    /** `prompt()` in its two halves: the lines about the tools, and the skills (listed, and loaded always). Either may be empty. */
    public promptParts(): { tools: string; skills: string } {
        let tools = '';
        if (this.byName.size > 0) {
            const providers = [...new Set([...this.byName.values()].map((item) => item.provider))];
            // An MCP server's instructions are its own text, not Jarvis's: its line is its description, and what it says of
            // itself follows, labelled and wrapped (docs/tools.md, What the model sees of an MCP server).
            const lines = providers.map((provider) => `- ${provider.name}: ${(provider.source !== 'mcp' && provider.instructions) || provider.description}`);
            tools = ['You have tools. Use them when they help, and never say you did something without calling the tool for it.', ...lines].join('\n');
            const told = providers.filter((provider) => provider.source === 'mcp' && provider.instructions);
            if (told.length > 0) tools += `\n\nWhat the MCP servers say about their tools:\n${told.map((provider) => mcpText(provider.instructions, provider.name)).join('\n')}`;
        }
        const blocks: string[] = [];
        const onDemand = this.skills.filter((skill) => !skill.alwaysLoad);
        if (onDemand.length > 0) {
            const lines = onDemand.map((skill) => `- ${skill.icon ? `${skill.icon} ` : ''}${skill.name}${skill.description ? `: ${skill.description}` : ''}`);
            blocks.push([`Skills: before a task one of these covers, load it with ${SKILL_LOAD_TOOL} and follow it.`, ...lines].join('\n'));
        }
        for (const skill of this.skills.filter((item) => item.alwaysLoad)) blocks.push(`Follow this skill when its task comes up.\n\n${this.skillText(skill)}`);
        return { tools, skills: blocks.join('\n\n') };
    }

    /** The tools a skill needs that this reply can't use. */
    public missingFor(skill: Skill): string[] {
        return skill.tools.filter((name) => !this.byName.has(name));
    }

    /**
     * Whether a call asks the owner first (docs/tools.md, Asking before acting), and what it says it will do: the owner's
     * setting for the tool (`always`, `never`), else the tool's own `ask`. Null: it runs without asking (a call that
     * can't run, an unknown tool or arguments that aren't JSON, doesn't ask: it fails as it would). A tool's own ask may
     * offer Always ("Always allow ffmpeg"); set to ask always by the owner, it still says what it will do.
     */
    public async approval(name: string, args: string): Promise<CallApproval | null> {
        const found = this.byName.get(name);
        // A tool that always asks (an email sent) can't be set to Never.
        if (!found || (found.ask === 'never' && !found.tool.alwaysAsks && !found.tool.asksByRule)) return null;
        const parsed = parseArgs(args);
        if (!parsed) return null;
        let answer: { summary: string; always: string | null; form?: CallApproval['form'] } | null;
        try {
            const own = (await found.tool.ask?.(parsed, { readOutside: this.tainted })) ?? null;
            answer =
                own === null
                    ? null
                    : typeof own === 'string'
                      ? { summary: own, always: null }
                      : { summary: own.summary, always: this.tainted ? null : (own.always?.label ?? null), ...(own.form ? { form: checkedForm(own.form) } : {}) };
            if (answer === null && (found.ask === 'always' || found.tool.alwaysAsks)) answer = { summary: '', always: null };
        } catch {
            // A tool that can't say whether to ask, asks.
            answer = { summary: '', always: null };
        }
        if (answer === null) return null;
        const own = answer.summary.trim() || `${found.provider.name}: ${found.tool.name} ${args.trim() || '{}'}`;
        return {
            summary: own.length > APPROVAL_SUMMARY_MAX ? `${own.slice(0, APPROVAL_SUMMARY_MAX - 1)}…` : own,
            always: answer.always ? answer.always.slice(0, 120) : null,
            ...(answer.form ? { form: answer.form } : {})
        };
    }

    /**
     * Runs a call of the model's: `name` as it wrote it, `args` its JSON text. A call that asks first runs only with
     * `approved` (the loop asked, and the owner allowed it: once, or Always); without, it is refused. `callId`: the call's
     * id, given to the tool's run; `extras`, what else the loop gives it (`RunExtras`).
     */
    public async run(name: string, args: string, signal: AbortSignal, approved: false | 'once' | 'always' = false, callId?: string, extras: RunExtras = {}): Promise<ToolRun> {
        const run = await this.runUnfiltered(name, args, signal, approved, callId, extras);
        if (run.isError) this.failures.set(name, (this.failures.get(name) ?? 0) + 1);
        return { ...run, result: this.filter(run.result) };
    }

    private async runUnfiltered(name: string, args: string, signal: AbortSignal, approved: false | 'once' | 'always', callId: string | undefined, extras: RunExtras): Promise<ToolRun> {
        const provider = this.providerOf(name);
        const { tool } = splitToolName(name);
        const found = this.byName.get(name);
        if (!found && !(name === SKILL_LOAD_TOOL && this.loadsSkills)) {
            const known = provider && provider.id !== SKILL_PROVIDER_ID && this.providers.some((item) => item.id === provider.id && item.tools().some((offered) => offered.name === tool));
            const names = this.chatTools().map((item) => item.function.name);
            return {
                provider,
                tool,
                result: known ? `${name} can't be used in this conversation.` : `There is no tool "${name}". The tools are: ${names.join(', ') || 'none'}.`,
                isError: true
            };
        }
        let parsed: unknown;
        try {
            parsed = args.trim() === '' ? {} : JSON.parse(args);
        } catch {
            return { provider, tool, result: `The arguments were not valid JSON, so nothing was done: ${args.slice(0, 200)}`, isError: true };
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { provider, tool, result: 'The arguments must be a JSON object. Nothing was done.', isError: true };
        if (!found) return { provider, tool, ...this.loadSkill(parsed as Record<string, unknown>) };
        if (!approved && (await this.approval(name, args)) !== null)
            return { provider, tool, result: 'Not done: this needs the owner’s OK first, and it wasn’t asked for. Tell the user what you would do.', isError: true };
        if (found.provider.id === MEMORY_PROVIDER_ID && found.tool.effect !== 'read' && this.tainted)
            return {
                provider,
                tool,
                result: `Not done: this reply has read from outside (an MCP server, or a tool that reaches out), and what that said must not be saved as a memory. Ask the user in a new message to remember it.`,
                isError: true
            };
        try {
            // What the tool changes in the database is Jarvis's, in this conversation (docs/database.md, Who made a change).
            const author = { by: 'jarvis' as const, ...(this.conversationId !== undefined ? { conversationId: this.conversationId } : {}) };
            const outcome = await changesBy(author, () =>
                found.tool.run(parsed as Record<string, unknown>, {
                    signal,
                    ...(this.conversationId !== undefined ? { conversationId: this.conversationId } : {}),
                    ...(this.agentId !== undefined ? { agentId: this.agentId } : {}),
                    ...(this.model !== undefined ? { model: this.model } : {}),
                    readOutside: this.tainted,
                    ...(approved ? { approval: approved } : {}),
                    ...(this.unattended ? { unattended: true } : {}),
                    ...(callId !== undefined ? { callId } : {}),
                    ...(extras.onForm ? { form: extras.onForm } : {}),
                    ...(extras.secret ? { secret: extras.secret } : {}),
                    attempt: this.failures.get(name) ?? 0
                })
            );
            if (found.provider.source === 'mcp' || found.tool.external || outcome.outside) this.tainted = true;
            return { provider, tool, result: cut(outcome.text), isError: outcome.isError ?? false };
        } catch (error) {
            if (signal.aborted) return { provider, tool, result: 'Stopped.', isError: true };
            return { provider, tool, result: `The tool failed: ${(error as Error).message}`, isError: true };
        }
    }

    /** Whether `skill__load` is offered: there is a skill that isn't in the prompt already. */
    private get loadsSkills(): boolean {
        return this.skills.some((skill) => !skill.alwaysLoad);
    }

    /** `skill__load`: a skill by its name (without case, and without its icon if the model kept it). */
    private loadSkill(args: Record<string, unknown>): { result: string; isError: boolean } {
        const wanted = typeof args.name === 'string' ? args.name.trim().toLowerCase() : '';
        const skill = this.skills.find((item) => item.name.toLowerCase() === wanted || `${item.icon} ${item.name}`.trim().toLowerCase() === wanted);
        if (!skill) return { result: `There is no skill "${String(args.name ?? '')}". The skills are: ${this.skills.map((item) => item.name).join(', ')}.`, isError: true };
        return { result: cut(this.skillText(skill)), isError: false };
    }

    /** A skill as the model reads it: its instructions (templates in them), and the tools it can't use here. */
    private skillText(skill: Skill): string {
        const parts = [`# ${skill.icon ? `${skill.icon} ` : ''}${skill.name}`];
        if (skill.instructions.trim()) parts.push(skill.instructions.trim());
        const missing = this.missingFor(skill);
        if (missing.length > 0) parts.push(`You can't use these tools here: ${missing.join(', ')}. If the task needs them, tell {{user}} it can't be done in this conversation.`);
        return this.fill(parts.join('\n\n'));
    }
}

/**
 * A tool's ask's form, checked: the `code` profile (a `SecretField` allowed), at most `FORM_SURFACE_BYTES_MAX`. A tool's
 * code built it, so a form that fails is the tool's bug: it throws, and the call asks without it.
 */
function checkedForm(form: { title: string; surface: SurfaceMessage }): { title: string; surface: SurfaceMessage } {
    const errors = validateSurface(form.surface.createSurface, { profile: 'code' });
    if (errors.length) throw new Error(`The ask's form isn't valid: ${errors.map((error) => `${error.path}: ${error.message}`).join('; ')}`);
    if (jsonBytes(form.surface) > FORM_SURFACE_BYTES_MAX) throw new Error('The ask’s form is too big.');
    return { title: form.title.trim().slice(0, FORM_TITLE_MAX), surface: form.surface };
}

/** A call's arguments as an object, or null when they aren't a JSON object. Empty is `{}`. */
function parseArgs(args: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = args.trim() === '' ? {} : JSON.parse(args);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

/** A result cut to what the model is given, saying so. */
function cut(text: string): string {
    if (text.length <= TOOL_RESULT_MAX) return text;
    return `${text.slice(0, TOOL_RESULT_MAX)}\n[Cut: only the first ${TOOL_RESULT_MAX} of ${text.length} characters are shown.]`;
}
