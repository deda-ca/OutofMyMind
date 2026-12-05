import z from 'zod';

import { IdSchema } from './common.ts';

// Undo and the History screen (docs/undo.md): every change by you or Jarvis, named, and taken back whole. Plain
// interfaces of the same shapes are in `apps/api`.

/** The apps the History screen filters by: each collection belongs to one. */
export const CHANGE_APPS = [
    'todo',
    'schedule',
    'memory',
    'agent',
    'skill',
    'person',
    'engine',
    'tool',
    'script',
    'conversation',
    'transcript',
    'reading',
    'settings',
    'record',
    'view',
    'workspace'
] as const;
export type ChangeApp = (typeof CHANGE_APPS)[number];

/** What happened to a record: from its versions, and the field that changed when it has a verb of its own. */
export const CHANGE_VERBS = ['added', 'deleted', 'changed', 'restored', 'ticked', 'unticked', 'turnedOn', 'turnedOff', 'pinned', 'unpinned', 'purged', 'renamed', 'moved', 'reordered'] as const;
export type ChangeVerb = (typeof CHANGE_VERBS)[number];

/** A record's noun: an i18n leaf, `undo.noun.<noun>` (one) and `undo.nouns.<noun>` (many), in the client's catalog. */
export const CHANGE_NOUNS = [
    'todo',
    'todoList',
    'schedule',
    'memory',
    'agent',
    'skill',
    'person',
    'voiceClip',
    'preset',
    'tool',
    'script',
    'rule',
    'folder',
    'conversation',
    'message',
    'transcript',
    'reading',
    'setting',
    'engine',
    'plugin',
    'record',
    'collection',
    'view',
    'file'
] as const;
export type ChangeNoun = (typeof CHANGE_NOUNS)[number];

/** Who made a change, as the screens say it. */
export const CHANGE_BY = ['owner', 'jarvis', 'system'] as const;
export type ChangeByName = (typeof CHANGE_BY)[number];

/**
 * What a change did, as words are made from it: its first record (a parent before its children), the verb, the fields
 * that changed, and how many more of each noun. `undo`: the change is an undo (or a redo) of the one described.
 */
export interface ChangeLine {
    verb: ChangeVerb;
    noun: ChangeNoun;
    /**
     * The noun as data, not an i18n key: a `user.*` collection's own words (`["meal", "meals"]`, docs/records.md, Naming
     * for Undo), put in the sentence as written. `noun` is then `record`, the screens' fallback.
     */
    nounText?: [string, string];
    title: string;
    /** The fields that changed, for `changed`. */
    fields: string[];
    more: { noun: ChangeNoun; nounText?: [string, string]; count: number }[];
    /** Where a record `moved` went, by name: a to-do's stage ("Doing"), or its list and heading ("Home › Repairs"). */
    to?: string;
    undo?: 'undid' | 'redid';
}

/** A change, as the History screen lists it and the tools say it. */
export interface ChangeSummary {
    id: number;
    at: Date;
    by: ChangeByName;
    conversationId?: number;
    /** Made by a view's button (docs/a2ui.md, Its buttons): the view, by its name now (or its last), so History says "(Meals)". */
    via?: { view: number; name: string };
    line: ChangeLine;
    /** How many records it wrote (or forgot, for a purge). */
    records: number;
    app: ChangeApp | null;
    /** It is an undo of this change. */
    undoes?: number;
    /** The undo that took it back, still in effect. */
    undoneBy?: { id: number; at: Date; by: ChangeByName };
    /** Undo (or, for an undo, Redo) is offered: by you or Jarvis, not a purge, not undone already. */
    undoable: boolean;
    purge: boolean;
    /** Listed for one record (`collection` and `id`): the version of it this change wrote, which Restore goes back to. */
    version?: number;
    /** A change to the workspace's files seen outside Jarvis (your editor, a script, a copy): "outside Jarvis". */
    outside?: true;
    /** A delete that moved the file to the trash (docs/workspace.md, Trash): "(in the trash)". */
    trashed?: true;
}

/** One record of a change, before and after, for the History screen's detail (secret fields masked). */
export interface ChangeRecordView {
    collection: string;
    id: number;
    noun: ChangeNoun;
    app: ChangeApp | null;
    title: string;
    verb: ChangeVerb;
    /** The version it wrote; the one before is less one. */
    version: number;
    fields: string[];
    /** `null`: there was none (added), or it was deleted. */
    before: unknown;
    after: unknown;
}

export interface ChangeDetail extends ChangeSummary {
    items: ChangeRecordView[];
    /** More records than the detail shows. */
    truncated: boolean;
}

export interface ChangeListView {
    changes: ChangeSummary[];
    /** The cursor of the next page; `null` at the end. */
    next: number | null;
}

/** `GET /system/change`: a page of changes, newest first. */
export const ChangeListQuerySchema = z.object({
    /** One record's changes (with `id`), or one collection's. */
    collection: z.string().max(80).optional(),
    id: z.coerce.number().pipe(IdSchema).optional(),
    app: z.enum(CHANGE_APPS).optional(),
    /** Who, comma separated: `owner,jarvis`. None: everyone. */
    by: z
        .string()
        .max(40)
        .optional()
        .transform((text) => (text ? text.split(',').filter((item): item is ChangeByName => (CHANGE_BY as readonly string[]).includes(item)) : undefined)),
    since: z.iso.datetime().optional(),
    until: z.iso.datetime().optional(),
    /** The page before this change (the last one of the page before). */
    before: z.coerce.number().pipe(IdSchema).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50)
});
export interface ChangeListQuery {
    collection?: string | undefined;
    id?: number | undefined;
    app?: ChangeApp | undefined;
    by?: ChangeByName[] | undefined;
    since?: string | undefined;
    until?: string | undefined;
    before?: number | undefined;
    limit: number;
}

/** `POST /system/change/revert`: a record put back to one of its versions. */
export const ChangeRevertSchema = z
    .object({
        collection: z.string().min(1).max(80),
        id: IdSchema,
        version: z.int().positive()
    })
    .strict();
export type ChangeRevert = z.output<typeof ChangeRevertSchema>;
