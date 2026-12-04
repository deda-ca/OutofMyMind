import type { Database } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { DEFAULT_SHARED_PROMPT, type Agent, type AgentCreate, type AgentListView, type AgentUpdate, type Id } from '../types/index.ts';

/** What the agent model receives. */
export interface AgentContext {
    logger: Logger;
    db: Database;
    /** The user's first name, for `{{user}}`. */
    userName: string;
    /** The tools the built-in agent starts with: every built-in tool (docs/agents.md, Tools and skills). */
    builtInTools?: () => string[];
}

/** What fills the placeholders of a system prompt. */
export interface PromptValues {
    user: string;
    agent: string;
    now: Date;
}

/**
 * Fills `{{user}}`, `{{agent}}`, `{{date}}` (`Monday, 30 November 2026`) and `{{time}}` (`14:30`) in a prompt. Any other
 * `{{…}}` is left as written.
 */
export function fillPrompt(text: string, values: PromptValues): string {
    const fills: Record<string, string> = {
        user: values.user,
        agent: values.agent,
        date: values.now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
        time: values.now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    };
    return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => fills[name] ?? whole);
}

/**
 * The agents (docs/agents.md): named instructions a conversation replies with, and the instructions they all share.
 * There is always a built-in agent (Jarvis), which can't be deleted, and always exactly one default agent.
 */
export class AgentModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly userName: string;
    private readonly builtInTools: () => string[];

    constructor(ctx: AgentContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.userName = ctx.userName;
        this.builtInTools = ctx.builtInTools ?? (() => []);
    }

    /**
     * Seeds Jarvis and the shared instructions in a database that has none, and makes sure one agent is the default. The
     * built-in agent gets every built-in tool when it has never had a tool list (a new database, or one from before tools).
     */
    public async start(): Promise<void> {
        const agents = await this.db.assistant.agent.findAll();
        if (!agents.some((agent) => agent.builtIn)) {
            const now = new Date();
            await this.db.assistant.agent.insertOne({
                _id: generateId(),
                name: 'Jarvis',
                icon: '🤖',
                description: 'Your general assistant.',
                prompt: '',
                tools: this.builtInTools(),
                skills: [],
                builtIn: true,
                isDefault: !agents.some((agent) => agent.isDefault),
                createdAt: now,
                updatedAt: now
            });
            this.logger.info('Added the built-in agent, Jarvis.');
        }
        const all = await this.db.assistant.agent.findAll();
        const jarvis = all.find((agent) => agent.builtIn)!;
        if (jarvis.tools === undefined) {
            await this.db.assistant.agent.update(jarvis._id, { tools: this.builtInTools() });
            this.logger.info({ agentId: jarvis._id }, 'Gave the built-in agent the built-in tools.');
        }
        if (all.filter((agent) => agent.isDefault).length !== 1) await this.db.assistant.agent.setDefault((all.find((agent) => agent.isDefault) ?? all.find((agent) => agent.builtIn)!)._id);
        if ((await this.db.assistant.sharedPrompt.get()) === null) await this.db.assistant.sharedPrompt.set(DEFAULT_SHARED_PROMPT);
        this.logger.debug('Agent model started.');
    }

    public stop(): void {}

    /** The shared instructions, and every agent: the built-in one first, then by name. */
    public async list(): Promise<AgentListView> {
        const agents = await this.db.assistant.agent.findAll();
        agents.sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
        return { sharedPrompt: (await this.db.assistant.sharedPrompt.get()) ?? '', agents };
    }

    public async get(id: Id): Promise<Agent> {
        const agent = await this.db.assistant.agent.findOne(id);
        if (!agent) throw new AppError(StatusCode.NotFound, 'api.agent.notFound');
        return agent;
    }

    public async create(input: AgentCreate): Promise<Id> {
        await this.checkNameFree(input.name);
        const now = new Date();
        const _id = generateId();
        await this.db.assistant.agent.insertOne({
            _id,
            name: input.name,
            icon: input.icon ?? '',
            description: input.description ?? '',
            prompt: input.prompt ?? '',
            ...(input.model ? { model: input.model } : {}),
            ...(input.effort ? { effort: input.effort } : {}),
            ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
            tools: [...new Set(input.tools ?? [])],
            skills: await this.checkSkills(input.skills ?? []),
            builtIn: false,
            isDefault: false,
            createdAt: now,
            updatedAt: now
        });
        this.logger.info({ agentId: _id, name: input.name }, 'Agent added.');
        return _id;
    }

    public async update(id: Id, input: AgentUpdate): Promise<void> {
        await this.get(id);
        if (input.name !== undefined) await this.checkNameFree(input.name, id);
        await this.db.assistant.agent.update(id, {
            ...input,
            ...(input.tools ? { tools: [...new Set(input.tools)] } : {}),
            ...(input.skills ? { skills: await this.checkSkills(input.skills) } : {}),
            updatedAt: new Date()
        });
    }

    /** Deletes an agent. Not the built-in one, nor the default (make another the default first). */
    public async delete(id: Id): Promise<void> {
        const agent = await this.get(id);
        if (agent.builtIn) throw new AppError(StatusCode.Conflict, 'api.agent.builtIn', { params: { name: agent.name } });
        if (agent.isDefault) throw new AppError(StatusCode.Conflict, 'api.agent.isDefault', { params: { name: agent.name } });
        await this.db.assistant.agent.deleteOne(id);
        this.logger.info({ agentId: id, name: agent.name }, 'Agent deleted.');
    }

    /** Makes an agent the one new conversations start with. */
    public async setDefault(id: Id): Promise<void> {
        if (!(await this.db.assistant.agent.setDefault(id))) throw new AppError(StatusCode.NotFound, 'api.agent.notFound');
    }

    public async setSharedPrompt(text: string): Promise<void> {
        await this.db.assistant.sharedPrompt.set(text);
    }

    /** The agent a reply uses: this one, or the default when it is absent or was deleted. */
    public async resolve(id?: Id): Promise<Agent> {
        const agents = await this.db.assistant.agent.findAll();
        const agent = (id !== undefined ? agents.find((item) => item._id === id) : undefined) ?? agents.find((item) => item.isDefault) ?? agents.find((item) => item.builtIn);
        if (!agent) throw new AppError(StatusCode.ServerError, 'api.agent.notFound');
        return agent;
    }

    /**
     * The system message for a reply as this agent: the shared instructions, then its prompt, then `extra` (its tools and
     * skills, docs/tools.md), placeholders filled. Empty: none.
     */
    public async systemPrompt(agent: Agent, now = new Date(), extra = ''): Promise<string> {
        const parts = [(await this.db.assistant.sharedPrompt.get()) ?? '', agent.prompt, extra].map((part) => part.trim()).filter(Boolean);
        return this.fill(agent, parts.join('\n\n'), now);
    }

    /** Fills the placeholders in a text for a reply as this agent (a skill's, docs/skills.md). */
    public fill(agent: Agent, text: string, now = new Date()): string {
        return fillPrompt(text, { user: this.userName, agent: agent.name, now });
    }

    /** The skills an agent is given, each once; `api.agent.skillNotFound` for one that isn't there. */
    private async checkSkills(ids: readonly Id[]): Promise<Id[]> {
        const known = new Set((await this.db.assistant.skill.findAll()).map((skill) => skill._id));
        const missing = ids.find((id) => !known.has(id));
        if (missing !== undefined) throw new AppError(StatusCode.BadRequest, 'api.agent.skillNotFound', { params: { id: missing } });
        return [...new Set(ids)];
    }

    private async checkNameFree(name: string, exceptId?: Id): Promise<void> {
        const taken = (await this.db.assistant.agent.findAll()).some((agent) => agent._id !== exceptId && agent.name.toLowerCase() === name.trim().toLowerCase());
        if (taken) throw new AppError(StatusCode.Conflict, 'api.agent.nameTaken', { params: { name } });
    }
}
