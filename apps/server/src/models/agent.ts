import type { JsonDB } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { DEFAULT_SHARED_PROMPT, type Agent, type AgentCreate, type AgentListView, type AgentUpdate, type Id } from '../types/index.ts';

/** What the agent model receives. */
export interface AgentContext {
    logger: Logger;
    db: JsonDB;
    /** The user's first name, for `{{user}}`. */
    userName: string;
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
    private readonly db: JsonDB;
    private readonly userName: string;

    constructor(ctx: AgentContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.userName = ctx.userName;
    }

    /** Seeds Jarvis and the shared instructions in a database that has none, and makes sure one agent is the default. */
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
                builtIn: true,
                isDefault: !agents.some((agent) => agent.isDefault),
                createdAt: now,
                updatedAt: now
            });
            this.logger.info('Added the built-in agent, Jarvis.');
        }
        const all = await this.db.assistant.agent.findAll();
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
        await this.db.assistant.agent.update(id, { ...input, updatedAt: new Date() });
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

    /** The system message for a reply as this agent: the shared instructions, then its prompt, placeholders filled. Empty: none. */
    public async systemPrompt(agent: Agent, now = new Date()): Promise<string> {
        const parts = [(await this.db.assistant.sharedPrompt.get()) ?? '', agent.prompt].map((part) => part.trim()).filter(Boolean);
        return fillPrompt(parts.join('\n\n'), { user: this.userName, agent: agent.name, now });
    }

    private async checkNameFree(name: string, exceptId?: Id): Promise<void> {
        const taken = (await this.db.assistant.agent.findAll()).some((agent) => agent._id !== exceptId && agent.name.toLowerCase() === name.trim().toLowerCase());
        if (taken) throw new AppError(StatusCode.Conflict, 'api.agent.nameTaken', { params: { name } });
    }
}
