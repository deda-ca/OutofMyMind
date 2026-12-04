import type { Database } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import type { Id, Skill, SkillCreate, SkillListView, SkillUpdate } from '../types/index.ts';

/** What the skill model receives. */
export interface SkillContext {
    logger: Logger;
    db: Database;
    /** Called after a skill is added, changed or deleted (told to the open screens, which reload). */
    onChange?: () => void;
}

/**
 * Skills (docs/skills.md): how to do a task. Instructions (templates in them) and the tools it needs. Agents list the skills they
 * have; the tool model puts an agent's skills in its replies' toolset.
 */
export class SkillModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly onChange: () => void;

    constructor(ctx: SkillContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.onChange = ctx.onChange ?? (() => {});
    }

    /** Every skill, by name. */
    public async list(): Promise<SkillListView> {
        const skills = await this.db.assistant.skill.findAll();
        skills.sort((a, b) => a.name.localeCompare(b.name));
        return { skills };
    }

    /** Every skill, in no order (for the toolsets). */
    public async all(): Promise<Skill[]> {
        return this.db.assistant.skill.findAll();
    }

    public async get(id: Id): Promise<Skill> {
        const skill = await this.db.assistant.skill.findOne(id);
        if (!skill) throw new AppError(StatusCode.NotFound, 'api.skill.notFound');
        return skill;
    }

    public async create(input: SkillCreate): Promise<Id> {
        await this.checkNameFree(input.name);
        const now = new Date();
        const _id = generateId();
        await this.db.assistant.skill.insertOne({
            _id,
            name: input.name,
            icon: input.icon ?? '',
            description: input.description ?? '',
            instructions: input.instructions ?? '',
            tools: [...new Set(input.tools ?? [])],
            alwaysLoad: input.alwaysLoad ?? false,
            createdAt: now,
            updatedAt: now
        });
        this.logger.info({ skillId: _id, name: input.name }, 'Skill added.');
        this.onChange();
        return _id;
    }

    public async update(id: Id, input: SkillUpdate): Promise<void> {
        await this.get(id);
        if (input.name !== undefined) await this.checkNameFree(input.name, id);
        await this.db.assistant.skill.update(id, { ...input, ...(input.tools ? { tools: [...new Set(input.tools)] } : {}), updatedAt: new Date() });
        this.onChange();
    }

    /** Deletes a skill, and takes it off the agents that have it. */
    public async delete(id: Id): Promise<void> {
        const skill = await this.get(id);
        await this.db.assistant.skill.deleteOne(id);
        this.logger.info({ skillId: id, name: skill.name }, 'Skill deleted.');
        this.onChange();
    }

    private async checkNameFree(name: string, exceptId?: Id): Promise<void> {
        const taken = (await this.db.assistant.skill.findAll()).some((skill) => skill._id !== exceptId && skill.name.toLowerCase() === name.trim().toLowerCase());
        if (taken) throw new AppError(StatusCode.Conflict, 'api.skill.nameTaken', { params: { name } });
    }
}
