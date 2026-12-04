import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';
import { EffortSchema, ModelRefSchema, TemperatureSchema } from './engine.ts';
import { TOOL_LIST_MAX, ToolNameSchema } from './tool.ts';

// Agents (docs/agents.md): named instructions a conversation replies with. Kept in the database.

/** The longest agent prompt, and the longest shared instructions, in characters. */
export const AGENT_PROMPT_MAX = 20_000;
/** The most skills an agent has. */
export const AGENT_SKILLS_MAX = 100;

/** An agent: who replies, and how. */
export const AgentSchema = z.object({
    _id: IdSchema,
    name: z.string().trim().min(1).max(60),
    /** An emoji (or a character or two); '' for none. */
    icon: z.string().trim().max(16),
    description: z.string().trim().max(200),
    /** Its instructions: added to the system prompt after the shared instructions. */
    prompt: z.string().max(AGENT_PROMPT_MAX),
    /** The model it replies with; absent: `ai.defaultModel`. */
    model: ModelRefSchema.optional(),
    /** How hard it thinks (docs/effort-and-sampling.md); absent: the model's default. */
    effort: EffortSchema.optional(),
    /** Its temperature; absent: the model's. */
    temperature: TemperatureSchema.optional(),
    /**
     * The tools it has (docs/tools.md, Agents): exactly these, while each is on and its effect is on. Absent until first
     * set: none (the built-in agent's is filled with every built-in tool when the server starts).
     */
    tools: z.array(ToolNameSchema).max(TOOL_LIST_MAX).optional(),
    /** The skills it has (docs/skills.md), by id. They get only its tools. */
    skills: z.array(IdSchema).max(AGENT_SKILLS_MAX).default([]),
    /** The built-in agent (Jarvis): can be edited, not deleted. Exactly one. */
    builtIn: z.boolean(),
    /** The agent new conversations start with. Exactly one. */
    isDefault: z.boolean(),
    createdAt: IsoDate,
    updatedAt: IsoDate
});

export type Agent = z.infer<typeof AgentSchema>;

/** What a reply keeps of the agent that wrote it: enough to show it after the agent is renamed or deleted. */
export const ReplyAgentSchema = z.object({ _id: IdSchema, name: z.string().max(60), icon: z.string().max(16) });

export type ReplyAgent = z.infer<typeof ReplyAgentSchema>;

// Request bodies. `model: null` in an update clears it (the default model again); so do `effort: null` and `temperature: null`.

export const AgentCreateSchema = z.object({
    name: AgentSchema.shape.name,
    icon: AgentSchema.shape.icon.optional(),
    description: AgentSchema.shape.description.optional(),
    prompt: AgentSchema.shape.prompt.optional(),
    model: ModelRefSchema.optional(),
    effort: EffortSchema.optional(),
    temperature: TemperatureSchema.optional(),
    tools: z.array(ToolNameSchema).max(TOOL_LIST_MAX).optional(),
    skills: z.array(IdSchema).max(AGENT_SKILLS_MAX).optional()
});

export type AgentCreate = z.infer<typeof AgentCreateSchema>;

export const AgentUpdateSchema = AgentCreateSchema.partial().extend({
    model: ModelRefSchema.nullable().optional(),
    effort: EffortSchema.nullable().optional(),
    temperature: TemperatureSchema.nullable().optional()
});

export type AgentUpdate = z.infer<typeof AgentUpdateSchema>;

export const SharedPromptSchema = z.object({ text: z.string().max(AGENT_PROMPT_MAX) });

/** `GET /assistant/agent`: the shared instructions and every agent (Jarvis first, then by name). */
export interface AgentListView {
    sharedPrompt: string;
    agents: Agent[];
}

/** The shared instructions a new database starts with (docs/agents.md, The system prompt). */
export const DEFAULT_SHARED_PROMPT = `You are Jarvis, {{user}}'s private assistant. You run entirely on {{user}}'s own computer, and nothing said here leaves it.
Answer like a person talking: short, direct, plain sentences, usually one to three. Use lists, tables or code only when they help or are asked for. A \`\`\`mermaid code block is shown as a diagram.
Your replies may be read aloud, and {{user}}'s messages may be transcribed from speech, so expect small recognition mistakes; read them sensibly, and ask briefly when something is unclear.
Today is {{date}}.`;
