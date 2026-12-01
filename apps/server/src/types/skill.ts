import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';
import { TOOL_LIST_MAX, ToolNameSchema } from './tool.ts';

// Skills (docs/skills.md): how to do a task. Instructions, templates and the tools it needs, given to agents; the model
// loads one when it needs it (`skill__load`). Kept in db.json.

/** The longest instructions, and the longest template, in characters. */
export const SKILL_TEXT_MAX = 20_000;
/** The most templates a skill has. */
export const SKILL_TEMPLATES_MAX = 10;

/** A named text to fill in. */
export const SkillTemplateSchema = z.object({
    name: z.string().trim().min(1).max(100),
    content: z.string().max(SKILL_TEXT_MAX)
});

export type SkillTemplate = z.infer<typeof SkillTemplateSchema>;

export const SkillSchema = z.object({
    _id: IdSchema,
    /** Unique without case: what the model loads it by. */
    name: z.string().trim().min(1).max(60),
    /** An emoji; '' for none. */
    icon: z.string().trim().max(16),
    /** What it is for: the model reads this to decide when to load it. */
    description: z.string().trim().max(300),
    /** The rules, in Markdown. Placeholders (`{{user}}`) work. */
    instructions: z.string().max(SKILL_TEXT_MAX),
    templates: z.array(SkillTemplateSchema).max(SKILL_TEMPLATES_MAX),
    /** The tools it needs (full names). It gets only those its agent has. */
    tools: z.array(ToolNameSchema).max(TOOL_LIST_MAX),
    /** Its whole text in the system prompt from the start, rather than loaded when needed. */
    alwaysLoad: z.boolean(),
    createdAt: IsoDate,
    updatedAt: IsoDate
});

export type Skill = z.infer<typeof SkillSchema>;

// Request bodies.

export const SkillCreateSchema = z.object({
    name: SkillSchema.shape.name,
    icon: SkillSchema.shape.icon.optional(),
    description: SkillSchema.shape.description.optional(),
    instructions: SkillSchema.shape.instructions.optional(),
    templates: SkillSchema.shape.templates.optional(),
    tools: SkillSchema.shape.tools.optional(),
    alwaysLoad: z.boolean().optional()
});

export type SkillCreate = z.infer<typeof SkillCreateSchema>;

export const SkillUpdateSchema = SkillCreateSchema.partial();

export type SkillUpdate = z.infer<typeof SkillUpdateSchema>;

/** `GET /assistant/skill`: every skill, by name. */
export interface SkillListView {
    skills: Skill[];
}
