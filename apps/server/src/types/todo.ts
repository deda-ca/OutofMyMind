import z from 'zod';
import { TODO_DEFAULT_STAGES, TODO_DUE_WITHIN, TODO_ESTIMATE_MAX, TODO_PRIORITIES, TODO_SORTS, type TodoMasterPart, type TodoStage } from '@jarvis/shared';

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
/** The most stages, the longest stage name, the longest stage note, the highest limit. */
export const MAX_TODO_STAGES = 12;
export const TODO_STAGE_NAME_MAX = 40;
export const TODO_STAGE_NOTE_MAX = 300;
export const TODO_STAGE_LIMIT_MAX = 99;

export const TodoPrioritySchema = z.enum(TODO_PRIORITIES);
export const TodoSortSchema = z.enum(TODO_SORTS);
/** A `YYYY-MM-DD` day. */
export const TodoDaySchema = z.iso.date();
export const TodoDueSchema = z.object({ day: TodoDaySchema, within: z.enum(TODO_DUE_WITHIN) });
/** Its place in the master: by its list, always, or never. */
export const TodoMasterSchema = z.enum(['auto', 'show', 'hide']);

/** A stage's id: made once from its name, never changed. */
export const TodoStageIdSchema = z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'a stage id is lower-case letters, digits and dashes: "review"');
/** An estimate, in minutes. */
export const TodoEstimateSchema = z.number().int().min(1).max(TODO_ESTIMATE_MAX);

/** A stage (docs/todos.md, Stages): kept in the settings, `todo.stages`, in the board's order. */
export const TodoStageSchema = z
    .object({
        id: TodoStageIdSchema.meta({ description: 'Made once from its name, never changed: a to-do keeps it, so a rename touches nothing. A new stage: its name in lower case ("review").' }),
        name: z.string().trim().min(1).max(TODO_STAGE_NAME_MAX).meta({ description: 'Its name: "Doing", "Review".' }),
        icon: z.string().trim().max(16).default('').meta({ description: 'One emoji, or none.' }),
        limit: z.number().int().min(1).max(TODO_STAGE_LIMIT_MAX).optional().meta({ description: 'More than this in it turns its column amber: a warning, never refused. None: no limit.' })
    })
    .strict();

/** The stages, checked together: ids and names unique. */
export const TodoStagesSchema = z
    .array(TodoStageSchema)
    .max(MAX_TODO_STAGES)
    .superRefine((stages, ctx) => {
        const ids = new Set<string>();
        const names = new Set<string>();
        for (const [index, stage] of stages.entries()) {
            if (ids.has(stage.id)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: `Two stages have the id "${stage.id}"` });
            if (names.has(stage.name.toLowerCase())) ctx.addIssue({ code: 'custom', path: [index, 'name'], message: `Two stages are named "${stage.name}"` });
            ids.add(stage.id);
            names.add(stage.name.toLowerCase());
        }
    });

/** The to-do settings (`todo` in `SettingsSchema`): the stages. */
export const TodoSettingsSchema = z
    .object({
        stages: TodoStagesSchema.default(() => TODO_DEFAULT_STAGES.map((stage) => ({ ...stage }))).meta({
            description:
                'The stages of a to-do between open and done, in the Now board’s order (docs/todos.md, Stages). Removing one that holds to-dos puts them back in their lists, with no stage, when done on the board; here, they simply leave the board.'
        })
    })
    .strict();
export type TodoSettings = z.output<typeof TodoSettingsSchema>;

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
    headings: z.array(TodoHeadingSchema).max(MAX_TODO_HEADINGS),
    /** Its place in the right-hand panel (dragged), then by id. Version 2. */
    order: z.number().default(0)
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
    createdBy: TodoSourceSchema,
    // Version 2 (docs/todos.md, Stages and the Now board): each with a default, so a to-do written before reads as it is.
    /** A stage's id (`todo.stages` in the settings); null: in no stage, an open to-do in its list. */
    stage: TodoStageIdSchema.nullable().default(null),
    /** When it entered its stage: "Doing · 2 d". */
    stageAt: IsoDate.nullable().default(null),
    /** What it waits on, or where it got to: "on Service Canada". */
    stageNote: z.string().max(TODO_STAGE_NOTE_MAX).default(''),
    /** Its place in its stage's column. */
    stageOrder: z.number().default(0),
    /** How long it should take, in minutes. */
    estimate: TodoEstimateSchema.nullable().default(null),
    /** Its place among the to-dos its list's sort can't tell apart (dragged); null: by when it was made. */
    order: z.number().nullable().default(null)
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

/**
 * PUT /assistant/todo/item/:id: any of a to-do's fields; `listId` and `headingId` move it; `stage` puts it in a stage
 * (last in its column) or back in its list (null).
 */
export const TodoUpdateSchema = TodoCreateSchema.partial().extend({
    done: z.boolean().optional(),
    stage: TodoStageIdSchema.nullable().optional(),
    stageNote: z.string().max(TODO_STAGE_NOTE_MAX).optional(),
    estimate: TodoEstimateSchema.nullable().optional()
});
export type TodoUpdate = z.infer<typeof TodoUpdateSchema>;

/**
 * POST /assistant/todo/item/:id/move: dragged in a list (docs/todos.md, Dragging). `listId` and `headingId` say where
 * (another list: under no heading unless one is given); `index` its place among that heading's open to-dos, as shown.
 * No `index`: moved, its order kept.
 */
export const TodoMoveSchema = z.object({
    listId: IdSchema.optional(),
    headingId: IdSchema.nullable().optional(),
    index: z.number().int().min(0).max(MAX_TODOS).optional()
});
export type TodoMove = z.infer<typeof TodoMoveSchema>;

/**
 * POST /assistant/todo/item/:id/stage: moved on the board. `stage` (an id; null: back to its list), `index` its place
 * in the column (none: last, or where it is when it stays in its stage), `note` its stage note.
 */
export const TodoStageMoveSchema = z.object({
    stage: TodoStageIdSchema.nullable(),
    index: z.number().int().min(0).max(MAX_TODOS).optional(),
    note: z.string().max(TODO_STAGE_NOTE_MAX).optional()
});
export type TodoStageMove = z.infer<typeof TodoStageMoveSchema>;

/** POST /assistant/todo/list/:id/move: a list dragged in the panel, to its place among the others. */
export const TodoListMoveSchema = z.object({ index: z.number().int().min(0).max(MAX_TODO_LISTS) });

/**
 * PUT /assistant/todo/stages: the stages, in order. A stage without an id is new (its id made from its name). A stage
 * left out that holds open to-dos needs `confirm`: they go back to their lists, with no stage, in the same change.
 */
export const TodoStagesUpdateSchema = z.object({
    stages: z
        .array(
            z.object({
                id: TodoStageIdSchema.optional(),
                name: z.string().trim().min(1).max(TODO_STAGE_NAME_MAX),
                icon: z.string().trim().max(16).optional(),
                limit: z.number().int().min(1).max(TODO_STAGE_LIMIT_MAX).nullable().optional()
            })
        )
        .max(MAX_TODO_STAGES),
    confirm: z.boolean().optional()
});
export type TodoStagesUpdate = z.infer<typeof TodoStagesUpdateSchema>;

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

/** A column of the Now board: a stage, its open to-dos in order, and their estimates added up. */
export interface TodoColumn {
    stage: TodoStage;
    todos: TodoMasterItem[];
    /** The estimates of its to-dos, added up, in minutes (those with none count nothing). */
    minutes: number;
}

/** GET /assistant/todo/now: the Now board, a column per stage in order, and the lists, for the chips. */
export interface TodoBoardView {
    columns: TodoColumn[];
    lists: TodoListView[];
}

/** GET /assistant/todo/stages: the stages, and how many open to-dos each holds. */
export interface TodoStagesView {
    stages: (TodoStage & { count: number })[];
}
