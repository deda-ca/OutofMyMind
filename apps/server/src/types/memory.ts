import z from 'zod';
import { MEMORY_AGENTS_MAX, MEMORY_BY, MEMORY_KINDS, MEMORY_MODES, MEMORY_TEXT_MAX, MEMORY_TOPIC_MAX, type MemoryAction, type MemoryBy, type MemoryFacts } from '@jarvis/shared';
import { IdSchema, IsoDate, type Id } from './common.ts';

// Memory (docs/memory.md): what Jarvis is told to remember. One short sentence each, of a kind, in the system prompt or looked
// up when it matters. Nothing is ever deleted: a delete sets `deletedAt`, and every change is a version of the record, kept
// by the database (`assistant.memory` keeps its history for ever) with who made it and why.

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

export const MemorySchema = z.object({
    _id: IdSchema,
    ...MemoryFieldsShape,
    /** Who first saved it. */
    source: MemorySourceSchema,
    /** When it was deleted; null: it is there. A deleted memory is hidden and not sent, and can be restored. */
    deletedAt: IsoDate.nullable(),
    createdAt: IsoDate,
    updatedAt: IsoDate
});

export type Memory = z.infer<typeof MemorySchema>;

/** The fields of a memory that change (what a history entry holds besides who and when). */
export type MemoryFields = { [K in keyof typeof MemoryFieldsShape]: z.infer<(typeof MemoryFieldsShape)[K]> };

/**
 * One entry of a memory's history: a version of its record, as that change made it, with who made the change, when and
 * why, read from the database's change records. Never trimmed.
 */
export interface MemoryVersion extends MemoryFields {
    /** The record's version in the database, from 1: what Restore names. */
    version: number;
    at: Date;
    action: MemoryAction;
    by: MemoryBy;
    conversationId?: Id;
    /** Whether the memory was deleted in this version. */
    deleted: boolean;
}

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

/** Body of `POST /assistant/memory/:id/restore`: the version to go back to (its `version`); absent: the one before the last change. */
export const MemoryRestoreSchema = z.object({ version: z.int().min(1).optional() });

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

/** `GET /assistant/memory/:id/history`: every version, oldest first. */
export interface MemoryHistoryView {
    versions: MemoryVersion[];
}

/** `GET /assistant/memory`: the memories (newest change first), the deleted ones, and the budget. */
export interface MemoryListView {
    memories: Memory[];
    deleted: Memory[];
    budget: MemoryBudget;
}
