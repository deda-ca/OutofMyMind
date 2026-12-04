import z from 'zod';
import { MEMORY_ACTIONS, MEMORY_AGENTS_MAX, MEMORY_BY, MEMORY_KINDS, MEMORY_MODES, MEMORY_TEXT_MAX, MEMORY_TOPIC_MAX, type MemoryFacts } from '@jarvis/shared';
import { IdSchema, IsoDate } from './common.ts';

// Memory (docs/memory.md): what Jarvis is told to remember. One short sentence each, of a kind, in the system prompt or looked
// up when it matters. Nothing is ever deleted: a delete sets `deletedAt`, and every change is kept in the memory's history.
// Kept in the database.

/** A day, `YYYY-MM-DD` (local). */
export const DaySchema = z.iso.date();

/** What a memory holds that can change: the fields a history entry keeps whole. */
const MemoryFieldsShape = {
    /** One self-contained sentence. */
    text: z.string().trim().min(1).max(MEMORY_TEXT_MAX),
    kind: z.enum(MEMORY_KINDS),
    /** Free text, one word or two ("JustWash", "family"); '' for none. */
    topic: z.string().trim().max(MEMORY_TOPIC_MAX),
    mode: z.enum(MEMORY_MODES),
    /** The agents it applies to, by id; empty: every agent. */
    agents: z.array(IdSchema).max(MEMORY_AGENTS_MAX),
    /** The last day it holds; after it the memory is expired (kept, not sent). Null: no end. */
    until: DaySchema.nullable(),
    enabled: z.boolean()
};

/** Who made a change, and in which conversation (when Jarvis did, in one). */
export const MemorySourceSchema = z.object({ by: z.enum(MEMORY_BY), conversationId: IdSchema.optional() });
export type MemorySource = z.infer<typeof MemorySourceSchema>;

/** One entry of a memory's history: the memory as it was made by that change. Appended, never trimmed. */
export const MemoryVersionSchema = z.object({
    ...MemoryFieldsShape,
    at: IsoDate,
    action: z.enum(MEMORY_ACTIONS),
    by: z.enum(MEMORY_BY),
    conversationId: IdSchema.optional(),
    /** Whether the memory was deleted by this change. */
    deleted: z.boolean()
});
export type MemoryVersion = z.infer<typeof MemoryVersionSchema>;

export const MemorySchema = z.object({
    _id: IdSchema,
    ...MemoryFieldsShape,
    /** Who first saved it. */
    source: MemorySourceSchema,
    /** Every change, oldest first. The last is how the memory is now. */
    history: z.array(MemoryVersionSchema),
    /** When it was deleted; null: it is there. A deleted memory is hidden and not sent, and can be restored. */
    deletedAt: IsoDate.nullable(),
    createdAt: IsoDate,
    updatedAt: IsoDate
});

export type Memory = z.infer<typeof MemorySchema>;

/** The fields of a memory that change (what a history entry holds besides who and when). */
export type MemoryFields = { [K in keyof typeof MemoryFieldsShape]: z.infer<(typeof MemoryFieldsShape)[K]> };

// Request bodies.

export const MemoryCreateSchema = z.object({
    text: MemoryFieldsShape.text,
    kind: MemoryFieldsShape.kind,
    topic: MemoryFieldsShape.topic.optional(),
    mode: MemoryFieldsShape.mode.optional(),
    agents: MemoryFieldsShape.agents.optional(),
    until: MemoryFieldsShape.until.optional(),
    enabled: MemoryFieldsShape.enabled.optional()
});

export type MemoryCreate = z.infer<typeof MemoryCreateSchema>;

export const MemoryUpdateSchema = MemoryCreateSchema.partial();

export type MemoryUpdate = z.infer<typeof MemoryUpdateSchema>;

/** Body of `POST /assistant/memory/:id/restore`: the history entry to go back to (its index); absent: the one before the last. */
export const MemoryRestoreSchema = z.object({ version: z.int().min(0).optional() });

export type MemoryRestore = z.infer<typeof MemoryRestoreSchema>;

/** How full the prompt's block is, and what doesn't go in it. */
export interface MemoryBudget {
    /** Characters in the block. */
    used: number;
    limit: number;
    facts: MemoryFacts;
    /** Rules and always-on memories that don't fit: never sent. */
    notSent: number[];
    /** Facts left out of the block (looked up instead). */
    leftOut: number[];
    /** Memories whose `until` has passed. */
    expired: number[];
}

/** `GET /assistant/memory`: the memories (newest change first), the deleted ones, and the budget. */
export interface MemoryListView {
    memories: Memory[];
    deleted: Memory[];
    budget: MemoryBudget;
}
