import { MEMORY_KINDS, MEMORY_KIND_MODE, MEMORY_MAX, MEMORY_RULE_KINDS, type MemoryFacts } from '@jarvis/shared';
import { MemorySettingsSchema, readConfigFile, type MemorySettings } from '../config.ts';
import type { Database } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import type { Id, Memory, MemoryBudget, MemoryCreate, MemoryFields, MemoryListView, MemorySource, MemoryUpdate, MemoryVersion } from '../types/index.ts';

/** What the memory model receives. */
export interface MemoryContext {
    logger: Logger;
    db: Database;
    /** How the facts reach the model and how much room they have; read again with `reload()`. */
    settings: MemorySettings;
    /** The config file `reload()` reads `memory` from; null when the configuration was built in code. */
    file?: string | null;
    env?: NodeJS.ProcessEnv;
    /** Called after a memory is added, changed, deleted or restored (told to the open screens, which reload). */
    onChange?: () => void;
}

/** What a memory is, for the prompt's block. */
export type BlockMemory = Pick<Memory, '_id' | 'text' | 'kind' | 'topic' | 'mode' | 'agents' | 'until' | 'enabled' | 'deletedAt' | 'updatedAt'>;

/** The system prompt's block of memories (docs/memory.md, How the model gets memory), and what is not in it. */
export interface MemoryBlock {
    /** The block, with `{{user}}` unfilled; '' when there is nothing to say. */
    text: string;
    /** The memory tools that look things up are needed: some facts are not in the block. */
    recall: boolean;
    budget: MemoryBudget;
}

/** Today as a local `YYYY-MM-DD`. */
export function dayOf(now: Date): string {
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Whether a memory's `until` has passed. */
export function isExpired(memory: Pick<Memory, 'until'>, now: Date): boolean {
    return memory.until !== null && memory.until < dayOf(now);
}

/** A text for comparing: without case, punctuation or extra spaces. */
function normal(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/** Whether a memory applies to an agent (none given: to any). */
function appliesTo(memory: Pick<Memory, 'agents'>, agentId: Id | undefined): boolean {
    return agentId === undefined || memory.agents.length === 0 || memory.agents.includes(agentId);
}

/** A rule is an always-on instruction or preference. */
function isRule(memory: Pick<BlockMemory, 'kind' | 'mode'>): boolean {
    return memory.mode === 'always' && MEMORY_RULE_KINDS.includes(memory.kind);
}

/** The line a memory has in the block. */
function blockLine(memory: Pick<BlockMemory, 'kind' | 'topic' | 'text'>): string {
    const label = MEMORY_RULE_KINDS.includes(memory.kind) ? memory.kind : memory.topic;
    return `- ${label ? `[${label}] ` : ''}${memory.text}`;
}

/** Newest change first. */
const newest = (a: BlockMemory, b: BlockMemory) => b.updatedAt.getTime() - a.updatedAt.getTime() || b._id - a._id;
/** Kinds in their order (instructions first), then newest. */
const byKind = (a: BlockMemory, b: BlockMemory) => MEMORY_KINDS.indexOf(a.kind) - MEMORY_KINDS.indexOf(b.kind) || newest(a, b);

/**
 * The block of memories a reply as `agentId` reads (none: as if every memory applied to it, for the screen's budget). It is
 * filled in this order, within `budget` characters: the rules (instructions, then preferences), the memories that are always
 * on, then, when `facts` is `inject`, the rest, newest first. A rule or always-on memory that doesn't fit is `notSent`; a
 * fact that doesn't fit, or that isn't injected, is `leftOut` and its topic is named so the model can look it up.
 */
export function buildMemoryBlock(memories: readonly BlockMemory[], options: { agentId?: Id | undefined; facts: MemoryFacts; budget: number; now?: Date }): MemoryBlock {
    const now = options.now ?? new Date();
    const live = memories.filter((memory) => memory.deletedAt === null);
    const expired = live.filter((memory) => isExpired(memory, now)).map((memory) => memory._id);
    const active = live.filter((memory) => memory.enabled && !isExpired(memory, now) && appliesTo(memory, options.agentId));
    const rules = active.filter(isRule).sort(byKind);
    const always = active.filter((memory) => memory.mode === 'always' && !isRule(memory)).sort(byKind);
    const facts = active.filter((memory) => memory.mode === 'recall').sort(byKind);

    let used = 0;
    const ruleLines: string[] = [];
    const knownLines: string[] = [];
    const notSent: number[] = [];
    const leftOut: BlockMemory[] = [];
    const place = (memory: BlockMemory, into: string[]): boolean => {
        const line = blockLine(memory);
        if (used + line.length > options.budget) return false;
        used += line.length;
        into.push(line);
        return true;
    };
    for (const memory of rules) if (!place(memory, ruleLines)) notSent.push(memory._id);
    for (const memory of always) if (!place(memory, knownLines)) notSent.push(memory._id);
    for (const memory of facts) if (options.facts === 'recall' || !place(memory, knownLines)) leftOut.push(memory);

    const parts: string[] = [];
    if (ruleLines.length) parts.push(['Memory, what {{user}} has told you. Follow these rules in every reply:', ...ruleLines].join('\n'));
    if (knownLines.length) parts.push([`What you know about {{user}} (use it when it matters; don't mention it unless asked):`, ...knownLines].join('\n'));
    if (leftOut.length) {
        const topics = new Map<string, number>();
        for (const memory of leftOut) topics.set(memory.topic || 'other', (topics.get(memory.topic || 'other') ?? 0) + 1);
        const names = [...topics].map(([topic, count]) => `${topic} (${count})`).join(', ');
        parts.push(`More is remembered about: ${names}. Look it up with memory__recall before answering anything about them.`);
    }
    return {
        text: parts.join('\n\n'),
        recall: leftOut.length > 0,
        budget: { used, limit: options.budget, facts: options.facts, notSent, leftOut: leftOut.map((memory) => memory._id), expired }
    };
}

/** What a memory is as a history entry says it was. */
function fieldsOf(memory: MemoryFields): MemoryFields {
    const { text, kind, topic, mode, agents, until, enabled } = memory;
    return { text, kind, topic, mode, agents: [...agents], until, enabled };
}

/** Memories as written, for what a change has to compare. */
function sameFields(a: MemoryFields, b: MemoryFields): boolean {
    return JSON.stringify(fieldsOf(a)) === JSON.stringify(fieldsOf(b));
}

/**
 * Memory (docs/memory.md): what Jarvis is told to remember. Each is one sentence of a kind, with its history: every change
 * is kept, and a delete only hides the memory, so nothing is lost and any version can be restored. `block()` is what a
 * reply reads, `find()` what `memory__recall` looks up.
 */
export class MemoryModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly file: string | null;
    private readonly env: NodeJS.ProcessEnv;
    private readonly onChange: () => void;
    private settings: MemorySettings;

    constructor(ctx: MemoryContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.file = ctx.file ?? null;
        this.env = ctx.env ?? process.env;
        this.onChange = ctx.onChange ?? (() => {});
        this.settings = ctx.settings;
    }

    /** The settings now. */
    public get current(): MemorySettings {
        return { ...this.settings };
    }

    /** Reads the `memory` section of the config file again (the config editor's save). An invalid one leaves the settings as they were. */
    public reload(): void {
        if (!this.file) return;
        try {
            const parsed = MemorySettingsSchema.safeParse(readConfigFile(this.file, this.env).memory ?? {});
            if (parsed.success) this.settings = parsed.data;
            else this.logger.warn({ issues: parsed.error.issues.map((issue) => issue.message) }, 'The memory settings are not valid; the previous ones stay.');
        } catch (error) {
            this.logger.warn({ error: (error as Error).message }, 'The memory settings could not be read; the previous ones stay.');
        }
    }

    /** The memories, the deleted ones, and how full the prompt's block is. */
    public async list(now = new Date()): Promise<MemoryListView> {
        const all = await this.db.assistant.memory.findAll();
        const memories = all.filter((memory) => memory.deletedAt === null).sort(newest);
        const deleted = all.filter((memory) => memory.deletedAt !== null).sort((a, b) => (b.deletedAt?.getTime() ?? 0) - (a.deletedAt?.getTime() ?? 0));
        const { budget } = buildMemoryBlock(all, { facts: this.settings.facts, budget: this.settings.budget, now });
        return { memories, deleted, budget };
    }

    public async get(id: Id): Promise<Memory> {
        const memory = await this.db.assistant.memory.findOne(id);
        if (!memory) throw new AppError(StatusCode.NotFound, 'api.memory.notFound');
        return memory;
    }

    /** The block of memories a reply as this agent reads, and whether `memory__recall` is needed. */
    public async block(agentId: Id | undefined, now = new Date()): Promise<MemoryBlock> {
        return buildMemoryBlock(await this.db.assistant.memory.findAll(), { agentId, facts: this.settings.facts, budget: this.settings.budget, now });
    }

    /**
     * What `memory__recall` looks up: the memories that apply to the agent, matching every word of `query` in their text or
     * topic (any word, when none has all), and the topic when given; best first, then newest. At most `limit`.
     */
    public async find(options: { query?: string; topic?: string; agentId?: Id | undefined; limit?: number; now?: Date }): Promise<Memory[]> {
        const now = options.now ?? new Date();
        const words = normal(options.query ?? '')
            .split(' ')
            .filter((word) => word.length > 1);
        const topic = normal(options.topic ?? '');
        const live = (await this.db.assistant.memory.findAll()).filter(
            (memory) => memory.deletedAt === null && memory.enabled && !isExpired(memory, now) && appliesTo(memory, options.agentId) && (!topic || normal(memory.topic) === topic)
        );
        const scored = live.map((memory) => {
            const text = normal(`${memory.text} ${memory.topic}`);
            return { memory, hits: words.filter((word) => text.includes(word)).length };
        });
        const wanted = words.length ? scored.filter((item) => item.hits > 0) : scored;
        wanted.sort((a, b) => b.hits - a.hits || newest(a.memory, b.memory));
        return wanted.slice(0, options.limit ?? 20).map((item) => item.memory);
    }

    /**
     * Saves a memory. One that says the same as a memory of the same kind (without case or punctuation) is that memory
     * again: what is new about it is applied and `merged` is true, so Jarvis doesn't keep two.
     */
    public async create(input: MemoryCreate, source: MemorySource): Promise<{ _id: Id; merged: boolean }> {
        const all = await this.db.assistant.memory.findAll();
        const same = all.find((memory) => memory.deletedAt === null && memory.kind === input.kind && normal(memory.text) === normal(input.text));
        if (same) {
            // The wording it has stays: it says the same.
            const { text: _same, ...rest } = input;
            const next = this.merge(same, rest, all);
            if (input.agents) next.agents = await this.checkAgents(input.agents);
            await this.apply(same, next, 'changed', source);
            return { _id: same._id, merged: true };
        }
        if (all.filter((memory) => memory.deletedAt === null).length >= MEMORY_MAX) throw new AppError(StatusCode.BadRequest, 'api.memory.tooMany', { params: { max: MEMORY_MAX } });
        const fields: MemoryFields = {
            text: input.text,
            kind: input.kind,
            topic: this.topicOf(input.topic ?? '', all),
            mode: input.mode ?? MEMORY_KIND_MODE[input.kind],
            agents: await this.checkAgents(input.agents ?? []),
            until: input.until ?? null,
            enabled: input.enabled ?? true
        };
        const now = new Date();
        const memory: Memory = {
            _id: generateId(),
            ...fields,
            source,
            history: [this.version(fields, 'created', source, now, false)],
            deletedAt: null,
            createdAt: now,
            updatedAt: now
        };
        await this.db.assistant.memory.insertOne(memory);
        this.logger.info({ memoryId: memory._id, kind: memory.kind, by: source.by }, 'Memory saved.');
        this.onChange();
        return { _id: memory._id, merged: false };
    }

    /** Changes a memory; what it was stays in its history. A change that changes nothing isn't recorded. */
    public async update(id: Id, input: MemoryUpdate, source: MemorySource): Promise<void> {
        const memory = await this.live(id);
        const all = await this.db.assistant.memory.findAll();
        const next = this.merge(memory, input, all);
        if (input.agents) next.agents = await this.checkAgents(input.agents);
        await this.apply(memory, next, 'changed', source);
    }

    /** Deletes a memory: hidden and not sent, but kept with its history, and restorable. */
    public async delete(id: Id, source: MemorySource): Promise<void> {
        const memory = await this.live(id);
        const now = new Date();
        memory.deletedAt = now;
        memory.updatedAt = now;
        memory.history.push(this.version(memory, 'deleted', source, now, true));
        await this.db.assistant.memory.replaceOne(memory);
        this.logger.info({ memoryId: id, by: source.by }, 'Memory deleted.');
        this.onChange();
    }

    /**
     * Goes back to a version: its fields, and its deleted-or-not. `version` is an index into the history; absent: the last
     * version before the latest change (for a deleted memory, the last one before it was deleted). The change is a new entry.
     */
    public async restore(id: Id, version: number | undefined, source: MemorySource): Promise<void> {
        const memory = await this.get(id);
        const history = memory.history;
        let target: MemoryVersion | undefined;
        if (version !== undefined) target = history[version];
        else if (memory.deletedAt !== null) target = [...history].reverse().find((entry) => !entry.deleted);
        else target = history.length >= 2 ? history[history.length - 2] : undefined;
        if (!target) throw new AppError(StatusCode.NotFound, 'api.memory.versionNotFound');
        if (!target.deleted && memory.deletedAt !== null) {
            const live = (await this.db.assistant.memory.findAll()).filter((item) => item.deletedAt === null).length;
            if (live >= MEMORY_MAX) throw new AppError(StatusCode.BadRequest, 'api.memory.tooMany', { params: { max: MEMORY_MAX } });
        }
        const now = new Date();
        const fields = fieldsOf(target);
        // An agent deleted since is no longer one it applies to; if that leaves it for none, it stays off rather than widening.
        const known = new Set((await this.db.assistant.agent.findAll()).map((agent) => agent._id));
        fields.agents = fields.agents.filter((agent) => known.has(agent));
        if (target.agents.length > 0 && fields.agents.length === 0) fields.enabled = false;
        Object.assign(memory, fields, { deletedAt: target.deleted ? now : null, updatedAt: now });
        memory.history.push(this.version(fields, 'restored', source, now, target.deleted));
        await this.db.assistant.memory.replaceOne(memory);
        this.logger.info({ memoryId: id, version: version ?? 'previous', by: source.by }, 'Memory restored.');
        this.onChange();
    }

    // ------------------------------------------------------------------ internals

    /** A memory that isn't deleted; `api.memory.notFound` otherwise. */
    private async live(id: Id): Promise<Memory> {
        const memory = await this.get(id);
        if (memory.deletedAt !== null) throw new AppError(StatusCode.NotFound, 'api.memory.notFound');
        return memory;
    }

    /** `memory`'s fields with `input` applied. */
    private merge(memory: MemoryFields, input: MemoryUpdate, all: readonly Memory[]): MemoryFields {
        const next = fieldsOf(memory);
        if (input.text !== undefined) next.text = input.text;
        if (input.kind !== undefined) {
            // A new kind brings its own mode, unless the mode is said too.
            if (input.kind !== next.kind && input.mode === undefined) next.mode = MEMORY_KIND_MODE[input.kind];
            next.kind = input.kind;
        }
        if (input.topic !== undefined) next.topic = this.topicOf(input.topic, all);
        if (input.mode !== undefined) next.mode = input.mode;
        if (input.agents !== undefined) next.agents = [...new Set(input.agents)];
        if (input.until !== undefined) next.until = input.until;
        if (input.enabled !== undefined) next.enabled = input.enabled;
        return next;
    }

    /** Saves `next` over `memory`, with a history entry; nothing when it is the same. */
    private async apply(memory: Memory, next: MemoryFields, action: 'changed', source: MemorySource): Promise<void> {
        if (sameFields(memory, next)) {
            // Said again: the memory is the same, but it is the newest again.
            memory.updatedAt = new Date();
            await this.db.assistant.memory.replaceOne(memory);
            this.onChange();
            return;
        }
        const now = new Date();
        Object.assign(memory, next, { updatedAt: now });
        memory.history.push(this.version(next, action, source, now, false));
        await this.db.assistant.memory.replaceOne(memory);
        this.logger.info({ memoryId: memory._id, by: source.by }, 'Memory changed.');
        this.onChange();
    }

    private version(fields: MemoryFields, action: MemoryVersion['action'], source: MemorySource, at: Date, deleted: boolean): MemoryVersion {
        return { ...fieldsOf(fields), at, action, by: source.by, ...(source.conversationId !== undefined ? { conversationId: source.conversationId } : {}), deleted };
    }

    /** A topic spelled as an existing one is spelled that way ("justwash" → "JustWash"). */
    private topicOf(topic: string, all: readonly Memory[]): string {
        const wanted = topic.trim();
        if (!wanted) return '';
        return all.find((memory) => memory.topic.toLowerCase() === wanted.toLowerCase())?.topic ?? wanted;
    }

    /** The agents, each once; `api.memory.agentNotFound` for one that isn't there. */
    private async checkAgents(ids: readonly Id[]): Promise<Id[]> {
        if (ids.length === 0) return [];
        const known = new Set((await this.db.assistant.agent.findAll()).map((agent) => agent._id));
        const missing = ids.find((id) => !known.has(id));
        if (missing !== undefined) throw new AppError(StatusCode.BadRequest, 'api.memory.agentNotFound', { params: { id: missing } });
        return [...new Set(ids)];
    }
}
