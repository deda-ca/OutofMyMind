import z from 'zod';
import { TODO_DUE_WITHIN, TODO_PRIORITIES, TODO_SORTS, type TodoMasterPart } from '@jarvis/shared';

import { IdSchema, IsoDate } from './common.ts';

// To-do lists (docs/todos.md): lists (Home, Work) with headings, and their to-dos. The master to-do is built from them
// each time, never stored. Kept in the database.

export const TODO_LIST_NAME_MAX = 60;
export const TODO_HEADING_NAME_MAX = 80;
export const TODO_TITLE_MAX = 200;
export const TODO_NOTES_MAX = 4000;
export const TODO_STEPS_MAX = 50;
/** The most lists, headings in a list, and to-dos in all. */
export const MAX_TODO_LISTS = 50;
export const MAX_TODO_HEADINGS = 50;
export const MAX_TODOS = 5000;
/** The most text an import reads. */
export const TODO_IMPORT_MAX = 500_000;

export const TodoPrioritySchema = z.enum(TODO_PRIORITIES);
export const TodoSortSchema = z.enum(TODO_SORTS);
/** A `YYYY-MM-DD` day. */
export const TodoDaySchema = z.iso.date();
export const TodoDueSchema = z.object({ day: TodoDaySchema, within: z.enum(TODO_DUE_WITHIN) });
/** Its place in the master: by its list, always, or never. */
export const TodoMasterSchema = z.enum(['auto', 'show', 'hide']);

export const TodoHeadingSchema = z.object({
    _id: IdSchema,
    name: z.string().trim().min(1).max(TODO_HEADING_NAME_MAX)
});
export type TodoHeading = z.infer<typeof TodoHeadingSchema>;

export const TodoListSchema = z.object({
    _id: IdSchema,
    createdAt: IsoDate,
    updatedAt: IsoDate,
    name: z.string().trim().min(1).max(TODO_LIST_NAME_MAX),
    /** One emoji, or empty. */
    icon: z.string().max(16),
    /** Its to-dos go into the master. */
    inMaster: z.boolean(),
    sort: TodoSortSchema,
    /** In order. */
    headings: z.array(TodoHeadingSchema).max(MAX_TODO_HEADINGS)
});
export type TodoList = z.infer<typeof TodoListSchema>;

export const TodoStepSchema = z.object({ title: z.string().trim().min(1).max(TODO_TITLE_MAX), done: z.boolean() });
export type TodoStep = z.infer<typeof TodoStepSchema>;

/** Who made a to-do: on the screen, in a conversation, or brought over from v1. */
export const TodoSourceSchema = z.object({ kind: z.enum(['screen', 'conversation', 'import']), id: IdSchema.optional() });
export type TodoSource = z.infer<typeof TodoSourceSchema>;

export const TodoSchema = z.object({
    _id: IdSchema,
    createdAt: IsoDate,
    updatedAt: IsoDate,
    listId: IdSchema,
    /** null: at the top of the list, under no heading. */
    headingId: IdSchema.nullable(),
    title: z.string().trim().min(1).max(TODO_TITLE_MAX),
    notes: z.string().max(TODO_NOTES_MAX),
    steps: z.array(TodoStepSchema).max(TODO_STEPS_MAX),
    priority: TodoPrioritySchema,
    due: TodoDueSchema.nullable(),
    pinned: z.boolean(),
    master: TodoMasterSchema,
    done: z.boolean(),
    doneAt: IsoDate.nullable(),
    createdBy: TodoSourceSchema
});
export type Todo = z.infer<typeof TodoSchema>;

/** POST /assistant/todo/list. */
export const TodoListCreateSchema = z.object({
    name: z.string().trim().min(1).max(TODO_LIST_NAME_MAX),
    icon: z.string().trim().max(16).optional()
});
export type TodoListCreate = z.infer<typeof TodoListCreateSchema>;

/**
 * PUT /assistant/todo/list/:id. `headings` is the whole list of headings, in order: one with an `_id` is kept (and
 * renamed), one without is new, one left out is deleted (its to-dos move to the top of the list).
 */
export const TodoListUpdateSchema = z.object({
    name: z.string().trim().min(1).max(TODO_LIST_NAME_MAX).optional(),
    icon: z.string().trim().max(16).optional(),
    inMaster: z.boolean().optional(),
    sort: TodoSortSchema.optional(),
    headings: z
        .array(z.object({ _id: IdSchema.optional(), name: z.string().trim().min(1).max(TODO_HEADING_NAME_MAX) }))
        .max(MAX_TODO_HEADINGS)
        .optional()
});
export type TodoListUpdate = z.infer<typeof TodoListUpdateSchema>;

/** POST /assistant/todo/list/import: a v1 to-do file (Markdown) becomes a new list. */
export const TodoImportSchema = z.object({
    name: z.string().trim().max(TODO_LIST_NAME_MAX).optional(),
    markdown: z.string().min(1).max(TODO_IMPORT_MAX)
});
export type TodoImport = z.infer<typeof TodoImportSchema>;

/** POST /assistant/todo/item: a new to-do. The screen picks the due day, so nothing is parsed. */
export const TodoCreateSchema = z.object({
    listId: IdSchema,
    headingId: IdSchema.nullable().optional(),
    title: z.string().trim().min(1).max(TODO_TITLE_MAX),
    notes: z.string().max(TODO_NOTES_MAX).optional(),
    steps: z.array(TodoStepSchema).max(TODO_STEPS_MAX).optional(),
    priority: TodoPrioritySchema.optional(),
    due: TodoDueSchema.nullable().optional(),
    pinned: z.boolean().optional(),
    master: TodoMasterSchema.optional()
});
export type TodoCreate = z.infer<typeof TodoCreateSchema>;

/** PUT /assistant/todo/item/:id: any of a to-do's fields; `listId` and `headingId` move it. */
export const TodoUpdateSchema = TodoCreateSchema.partial().extend({ done: z.boolean().optional() });
export type TodoUpdate = z.infer<typeof TodoUpdateSchema>;

/** A list on the screen: with how many to-dos are open, and how many of them are overdue. */
export interface TodoListView extends TodoList {
    open: number;
    overdue: number;
}

export interface TodoListsView {
    lists: TodoListView[];
}

/** GET /assistant/todo/list/:id: the list and its to-dos, open and done. */
export interface TodoListDetail {
    list: TodoListView;
    todos: Todo[];
}

/** A to-do in the master: with the names of its list and heading. */
export interface TodoMasterItem extends Todo {
    listName: string;
    listIcon: string;
    headingName: string | null;
}

/** GET /assistant/todo/master: its parts in order (empty ones too), and the lists, for the chips. */
export interface TodoMasterView {
    parts: { part: TodoMasterPart; todos: TodoMasterItem[] }[];
    lists: TodoListView[];
}
