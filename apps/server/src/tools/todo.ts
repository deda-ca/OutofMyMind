import z from 'zod';
import {
    TODO_DEFAULT_PRIORITY,
    TODO_PRIORITIES,
    TODO_SORTS,
    WhenError,
    daysBetween,
    describeDue,
    estimateText,
    localDay,
    parseDue,
    parseEstimate,
    type TodoMasterPart,
    type TodoStage
} from '@jarvis/shared';

import { AppError } from '../utility/index.ts';
import type { Id, Todo, TodoBoardView, TodoCreate, TodoList, TodoListDetail, TodoListUpdate, TodoListsView, TodoMasterView, TodoSource, TodoUpdate } from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** What the To-do tools need: the to-do model's methods. */
export interface TodoBackend {
    lists(): Promise<TodoListsView>;
    list(id: Id): Promise<TodoListDetail>;
    createList(input: { name: string; icon?: string }): Promise<TodoList>;
    updateList(id: Id, input: TodoListUpdate): Promise<TodoList>;
    deleteList(id: Id): Promise<TodoList>;
    clearDone(id: Id): Promise<number>;
    ensureHeading(listId: Id, name: string): Promise<{ list: TodoList; headingId: Id; made: boolean }>;
    create(input: TodoCreate, source: TodoSource): Promise<Todo>;
    update(id: Id, input: TodoUpdate, place?: { stageIndex?: number }): Promise<Todo>;
    delete(id: Id): Promise<Todo>;
    master(): Promise<TodoMasterView>;
    findList(query: string): Promise<TodoList[]>;
    find(query: string, options?: { listId?: Id; done?: boolean }): Promise<Todo[]>;
    /** The stages, in the board's order (docs/todos.md, Stages). */
    stages(): TodoStage[];
    findStage(query: string): TodoStage[];
    stageOf(todo: Pick<Todo, 'stage'>): TodoStage | null;
    board(): Promise<TodoBoardView>;
    today(): string;
}

const PART_NAMES: Record<TodoMasterPart, string> = {
    pinned: 'Pinned',
    overdue: 'Overdue',
    today: 'Today',
    week: 'This week',
    month: 'This month',
    later: 'Later'
};

const priority = z
    .enum(TODO_PRIORITIES)
    .optional()
    .describe(`How much it matters: ${TODO_PRIORITIES.join(', ')} (default ${TODO_DEFAULT_PRIORITY}). Only when the user says so.`);
const due = z
    .string()
    .max(40)
    .optional()
    .describe('When it is due, as the user said it: "friday", "tomorrow", "this week", "next week", "end of month", "Dec 24", "2026-12-24"; "none" clears it. Never work out a date yourself.');

/**
 * 📝 To-do (docs/todos.md, The tools): the to-do lists, their headings and to-dos, and the master to-do built from them,
 * read and changed from a conversation. The model passes what was said; the tool works out the day and says it back.
 */
export class TodoProvider extends BuiltInProvider {
    readonly id = 'todo';
    readonly name = 'To-do';
    readonly icon = '📝';
    readonly description = 'The to-do lists (Home, Work…), their headings and to-dos, and the master to-do built from them.';
    readonly instructions =
        'To-dos live in lists (Home, Work…) under headings; the master to-do is built from the lists (it has no to-dos of its own): "add to the master" means add to the list it belongs in. Add under an existing heading when one fits (todo__read shows them); a new heading only when none does. Titles short, a verb first. "Done with", "finished", "I did" is todo__done. Never work out a date: pass what {{user}} said as due, and confirm with the day the tool answers. When no list is said and none clearly fits, ask which. Stages (Doing, Next, Waiting…) are where a to-do is between open and done: "what am I working on", "what’s next" is todo__read list "now"; "start X" is todo__change stage "Doing"; "not now", "back to the list" is stage null; what it waits on is stageNote. An estimate is passed as said ("2 hours"), never worked out.';
    private readonly backend: () => TodoBackend;

    /** `backend` is a getter: the to-do model is made after the tools. */
    constructor(backend: () => TodoBackend) {
        super();
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'read',
                effect: 'read',
                description: READ_DESCRIPTION,
                describe: async () => `${READ_DESCRIPTION} ${this.stagesLine()}`,
                args: z.object({
                    list: z.string().max(80).optional().describe('A list name, "master", or "now" (the Now board).'),
                    heading: z.string().max(80).optional().describe('Only this heading of the list.'),
                    stage: z.string().max(40).optional().describe('With list "now": only this stage’s column ("next").'),
                    done: z.boolean().optional().describe('Also the done ones (the most recent).'),
                    search: z.string().max(200).optional().describe('Words in the title, across every list.')
                }),
                run: async (args) => {
                    if (args.search) return this.searchText(args.search, args.done);
                    if (!args.list) return args.stage ? this.boardText(args.stage) : this.overview();
                    if (/^(the )?master( to-?do( list)?)?$/i.test(args.list.trim())) return this.masterText();
                    if (/^(the )?(now|board|now board)$/i.test(args.list.trim())) return this.boardText(args.stage);
                    return this.listText(await this.oneList(args.list), args.heading, args.done ?? false);
                }
            }),
            defineTool({
                name: 'add',
                effect: 'write',
                description: 'Adds a to-do to a list, under a heading (made if the list has none by that name). Answers with where it went and its due day: tell the user that, briefly.',
                args: z.object({
                    list: z.string().max(80).describe('The list: "Home", "Work".'),
                    heading: z.string().max(80).optional().describe('The heading in the list: "Repairs". None: at the top of the list.'),
                    title: z.string().max(200).describe('Short, a verb first: "Call Orkin to book an inspection".'),
                    notes: z.string().max(4000).optional().describe('Anything else: a phone number, a detail.'),
                    steps: z.array(z.string().max(200)).max(50).optional().describe('Sub-tasks, in order.'),
                    priority,
                    due,
                    pinned: z.boolean().optional().describe('Pin it to the top.')
                }),
                run: async (args, context) => {
                    const list = await this.oneList(args.list);
                    const heading = args.heading ? await this.backend().ensureHeading(list._id, args.heading).catch(failure) : null;
                    const todo = await this.backend()
                        .create(
                            {
                                listId: list._id,
                                headingId: heading?.headingId ?? null,
                                title: args.title.trim(),
                                ...(args.notes ? { notes: args.notes } : {}),
                                ...(args.steps?.length ? { steps: args.steps.map((title) => ({ title: title.trim(), done: false })) } : {}),
                                ...(args.priority ? { priority: args.priority } : {}),
                                ...(args.due !== undefined ? { due: dueOf(args.due) } : {}),
                                ...(args.pinned ? { pinned: true } : {})
                            },
                            { kind: 'conversation', ...(context.conversationId !== undefined ? { id: context.conversationId } : {}) }
                        )
                        .catch(failure);
                    const where = heading ? `${list.name} › ${args.heading!.trim()}${heading.made ? ' (a new heading)' : ''}` : list.name;
                    return `Added to ${where}: ${this.line(todo)}.`;
                }
            }),
            defineTool({
                name: 'change',
                effect: 'write',
                description: CHANGE_DESCRIPTION,
                describe: async () => `${CHANGE_DESCRIPTION} ${this.stagesLine()}`,
                args: z.object({
                    todo: z.string().max(200).describe('Its id or words of its title ("orkin").'),
                    title: z.string().max(200).optional(),
                    notes: z.string().max(4000).optional().describe('Replaces the notes.'),
                    addNote: z.string().max(1000).optional().describe('Adds a line to the notes.'),
                    addSteps: z.array(z.string().max(200)).max(50).optional().describe('New steps, at the end.'),
                    tickSteps: z.array(z.string().max(200)).max(50).optional().describe('Steps done: their numbers ("1") or words.'),
                    untickSteps: z.array(z.string().max(200)).max(50).optional().describe('Steps not done after all.'),
                    removeSteps: z.array(z.string().max(200)).max(50).optional().describe('Steps to remove.'),
                    priority,
                    due,
                    pinned: z.boolean().optional().describe('true pins it to the top, false unpins it.'),
                    master: z
                        .enum(['auto', 'show', 'hide'])
                        .optional()
                        .describe('Its place in the master: hide takes it off without ticking it; show puts it on even if its list is left out; auto follows its list.'),
                    list: z.string().max(80).optional().describe('Move it to this list.'),
                    heading: z.string().max(80).optional().describe('Move it under this heading (of its list, or the list it moves to); "none": to the top.'),
                    stage: z
                        .string()
                        .max(40)
                        .nullable()
                        .optional()
                        .describe('Put it in this stage, by name ("Doing"): it goes last in its column, unless position says. null (or "none"): back to its list, out of every stage.'),
                    stageNote: z.string().max(300).optional().describe('What it waits on, or where it got to: "on Service Canada". Shown on its card.'),
                    estimate: z.string().max(40).optional().describe('How long it should take, as the user said it: "2 hours", "30 min", "half a day"; "none" clears it. Never work it out.'),
                    position: z.number().int().min(1).max(5000).optional().describe('Its place in its stage’s column, 1 first ("make it first": 1); in the stage given, or the one it is in.')
                }),
                run: async (args) => {
                    const todo = await this.oneTodo(args.todo);
                    const change: TodoUpdate = {};
                    if (args.stage !== undefined) change.stage = args.stage === null || /^(none|no stage|backlog|the list|list|back)$/i.test(args.stage.trim()) ? null : this.oneStage(args.stage).id;
                    if (args.stageNote !== undefined) change.stageNote = args.stageNote.trim();
                    if (args.estimate !== undefined) change.estimate = estimateOf(args.estimate);
                    if (args.position !== undefined && change.stage === null) throw new ToolFailure('Not done: a position is a place in a stage’s column, and stage null takes it out of every stage.');
                    if (args.position !== undefined && change.stage === undefined && !this.backend().stageOf(todo))
                        throw new ToolFailure(`Not done: "${todo.title}" is in no stage, so it has no place in a column. Say which stage too.`);
                    if (args.stageNote !== undefined && change.stage === undefined && !this.backend().stageOf(todo))
                        throw new ToolFailure(`Not done: "${todo.title}" is in no stage; a stage note goes with a stage. Say which stage too.`);
                    if (args.title !== undefined) change.title = args.title.trim();
                    if (args.notes !== undefined) change.notes = args.notes;
                    if (args.addNote) change.notes = [change.notes ?? todo.notes, args.addNote.trim()].filter(Boolean).join('\n');
                    if (args.priority) change.priority = args.priority;
                    if (args.due !== undefined) change.due = dueOf(args.due);
                    if (args.pinned !== undefined) change.pinned = args.pinned;
                    if (args.master) change.master = args.master;
                    if (args.addSteps || args.tickSteps || args.untickSteps || args.removeSteps) change.steps = stepsOf(todo.steps, args);
                    let listId = todo.listId;
                    if (args.list) {
                        listId = (await this.oneList(args.list))._id;
                        change.listId = listId;
                    }
                    if (args.heading !== undefined) {
                        change.headingId = /^(none|no heading|top)$/i.test(args.heading.trim()) ? null : (await this.backend().ensureHeading(listId, args.heading).catch(failure)).headingId;
                    }
                    const changed = await this.backend()
                        .update(todo._id, change, args.position !== undefined ? { stageIndex: args.position - 1 } : {})
                        .catch(failure);
                    return `Changed: ${await this.placed(changed)}.`;
                }
            }),
            defineTool({
                name: 'done',
                effect: 'write',
                description: 'Ticks to-dos off (or back on, with undo), found by their ids or titles, in whatever list they are; the master follows. Answers with what was ticked.',
                args: z.object({
                    todos: z.array(z.string().max(200)).min(1).max(50).describe('Their ids or words of their titles: ["orkin", "vacuum bag"].'),
                    undo: z.boolean().optional().describe('Not done after all: open them again.'),
                    note: z.string().max(1000).optional().describe('A line added to the notes: "paid by card".')
                }),
                run: async ({ todos, undo, note }) => {
                    const lines: string[] = [];
                    const problems: string[] = [];
                    for (const query of todos) {
                        try {
                            const todo = await this.oneTodo(query, { done: undo === true });
                            const changed = await this.backend()
                                .update(todo._id, { done: !undo, ...(note ? { notes: [todo.notes, note.trim()].filter(Boolean).join('\n') } : {}) })
                                .catch(failure);
                            lines.push(`${undo ? 'Opened again' : 'Done'}: "${changed.title}" in ${await this.listName(changed.listId)}`);
                        } catch (error) {
                            if (!(error instanceof ToolFailure)) throw error;
                            problems.push(error.message);
                        }
                    }
                    const text = [...lines, ...problems].join('\n');
                    return lines.length ? text : { text, isError: true };
                }
            }),
            defineTool({
                name: 'delete',
                effect: 'destructive',
                description: 'Deletes a to-do (for mistakes: finishing one is todo__done), or with clearDone, every done to-do of a list.',
                args: z.object({
                    todo: z.string().max(200).optional().describe('Its id or words of its title.'),
                    clearDone: z.string().max(80).optional().describe('A list name: delete its done to-dos.')
                }),
                run: async ({ todo: query, clearDone }) => {
                    if (clearDone) {
                        const list = await this.oneList(clearDone);
                        const count = await this.backend().clearDone(list._id);
                        return `Cleared ${count} done to-do${count === 1 ? '' : 's'} from ${list.name}.`;
                    }
                    if (!query) throw new ToolFailure('Not done: say which to-do (todo), or which list to clear (clearDone).');
                    const todo = await this.oneTodo(query);
                    await this.backend().delete(todo._id).catch(failure);
                    return `Deleted "${todo.title}" from ${await this.listName(todo.listId)}.`;
                }
            }),
            defineTool({
                name: 'organize',
                effect: 'write',
                description:
                    'Shapes the lists: make, rename or delete a list; add, rename, move or delete a heading; a list’s icon and order (by due day or priority). Deleting a list deletes its to-dos: say how many and get a yes first (confirm).',
                args: z.object({
                    action: z.enum(['createList', 'renameList', 'deleteList', 'addHeading', 'renameHeading', 'moveHeading', 'deleteHeading', 'setIcon', 'setSort']),
                    list: z.string().max(80).describe('The list (for createList: its name).'),
                    name: z.string().max(80).optional().describe('The new name (renameList, renameHeading).'),
                    heading: z.string().max(80).optional().describe('The heading (addHeading: its name).'),
                    direction: z.enum(['up', 'down', 'top', 'bottom']).optional().describe('moveHeading.'),
                    icon: z.string().max(16).optional().describe('One emoji (createList, setIcon).'),
                    sort: z.enum(TODO_SORTS).optional().describe('setSort: due (by due day, then priority) or priority (then due day). Pinned are always first.'),
                    confirm: z.boolean().optional().describe('deleteList: the user said yes.')
                }),
                run: async (args) => this.organize(args)
            }),
            defineTool({
                name: 'master',
                effect: 'write',
                description: 'Sets which lists feed the master to-do: only (exactly these), include, exclude. Answers with what it now holds.',
                args: z.object({
                    only: z.array(z.string().max(80)).max(50).optional().describe('Exactly these lists; the others are left out.'),
                    include: z.array(z.string().max(80)).max(50).optional(),
                    exclude: z.array(z.string().max(80)).max(50).optional()
                }),
                run: async ({ only, include, exclude }) => {
                    const lists = (await this.backend().lists()).lists;
                    const want = new Map(lists.map((list) => [list._id, list.inMaster]));
                    if (only) {
                        const ids = new Set(await Promise.all(only.map(async (name) => (await this.oneList(name))._id)));
                        for (const list of lists) want.set(list._id, ids.has(list._id));
                    }
                    for (const name of include ?? []) want.set((await this.oneList(name))._id, true);
                    for (const name of exclude ?? []) want.set((await this.oneList(name))._id, false);
                    for (const list of lists) if (want.get(list._id) !== list.inMaster) await this.backend().updateList(list._id, { inMaster: want.get(list._id)! });
                    const inMaster = lists.filter((list) => want.get(list._id)).map((list) => list.name);
                    const left = lists.filter((list) => !want.get(list._id)).map((list) => list.name);
                    return `The master now shows ${inMaster.length ? inMaster.join(', ') : 'no lists'}${left.length ? `; left out: ${left.join(', ')}` : ''}.`;
                }
            })
        ];
    }

    // ------------------------------------------------------------------ what the model is told

    /** Every list, its counts and headings. */
    private async overview(): Promise<string> {
        const lists = (await this.backend().lists()).lists;
        if (!lists.length) return 'There are no to-do lists yet: make one with todo__organize (createList).';
        return lists
            .map((list) => {
                const counts = `${list.open} open${list.overdue ? `, ${list.overdue} overdue` : ''}${list.inMaster ? '' : ', left out of the master'}`;
                const headings = list.headings.length ? `; headings: ${list.headings.map((heading) => heading.name).join(', ')}` : '';
                return `${list.icon ? `${list.icon} ` : ''}${list.name} [id ${list._id}]: ${counts}${headings}`;
            })
            .join('\n');
    }

    /** "The stages now: Doing, Next, Waiting." for the tools' descriptions, so a stage just added is known. */
    private stagesLine(): string {
        const stages = this.backend().stages();
        return stages.length ? `The stages now: ${stages.map((stage) => stage.name).join(', ')}.` : 'There are no stages now.';
    }

    /** The Now board, a column at a time, each to-do short: or one column (`stage`). */
    private async boardText(stageQuery?: string): Promise<string> {
        const board = await this.backend().board();
        const wanted = stageQuery ? this.oneStage(stageQuery).id : null;
        const columns = board.columns.filter((column) => wanted === null || column.stage.id === wanted);
        if (!columns.length) return 'There are no stages: the owner sets them on the Now board’s ⚙.';
        if (wanted === null && columns.every((column) => !column.todos.length)) return `The Now board is empty: no open to-do is in a stage. ${this.stagesLine()}`;
        const today = this.backend().today();
        return columns
            .map((column) => {
                const count = column.stage.limit ? `${column.todos.length} of ${column.stage.limit}${column.todos.length > column.stage.limit ? ', over its limit' : ''}` : `${column.todos.length}`;
                const head = `${column.stage.name} (${count}${column.minutes ? `, ~${estimateText(column.minutes)}` : ''}):`;
                if (!column.todos.length) return `${head} nothing.`;
                const lines = column.todos.map((todo, at) => {
                    const parts = [`${at + 1}. "${todo.title}" [id ${todo._id}]`, `${todo.listName}${todo.headingName ? ` › ${todo.headingName}` : ''}`];
                    if (todo.stageAt) parts.push(sinceText(localDay(todo.stageAt), today));
                    if (todo.stageNote) parts.push(todo.stageNote);
                    if (todo.estimate) parts.push(`~${estimateText(todo.estimate)}`);
                    if (todo.due) parts.push(`due ${describeDue(todo.due)}`);
                    if (todo.priority !== TODO_DEFAULT_PRIORITY) parts.push(`${todo.priority} priority`);
                    return parts.join(' · ');
                });
                return `${head}\n${lines.join('\n')}`;
            })
            .join('\n\n');
    }

    private async masterText(): Promise<string> {
        const master = await this.backend().master();
        const parts = master.parts.filter((part) => part.todos.length);
        if (!parts.length) return 'The master to-do is empty: nothing open in the lists it shows.';
        return parts
            .map((part) => `${PART_NAMES[part.part]}:\n${part.todos.map((todo) => `- ${this.line(todo, `${todo.listName}${todo.headingName ? ` › ${todo.headingName}` : ''}`)}`).join('\n')}`)
            .join('\n\n');
    }

    private async listText(list: TodoList, headingName: string | undefined, withDone: boolean): Promise<string> {
        const { todos } = await this.backend().list(list._id);
        let headings: { _id: Id | null; name: string }[] = [{ _id: null, name: '' }, ...list.headings];
        if (headingName) {
            const wanted = list.headings.filter((heading) => heading.name.toLowerCase().includes(headingName.trim().toLowerCase()));
            if (!wanted.length) throw new ToolFailure(`${list.name} has no heading "${headingName}". Its headings: ${list.headings.map((heading) => heading.name).join(', ') || 'none'}.`);
            headings = wanted;
        }
        const blocks: string[] = [];
        for (const heading of headings) {
            const under = todos.filter((todo) => todo.headingId === heading._id);
            const open = under.filter((todo) => !todo.done);
            const done = withDone ? under.filter((todo) => todo.done).slice(0, 20) : [];
            if (!heading.name && !open.length && !done.length) continue;
            const lines = [...open.map((todo) => `- ${this.line(todo)}`), ...done.map((todo) => `- (done ${todo.doneAt?.toISOString().slice(0, 10)}) ${todo.title} [id ${todo._id}]`)];
            blocks.push(`${heading.name ? `## ${heading.name}` : '(no heading)'}\n${lines.join('\n') || '(nothing open)'}`);
        }
        return `${list.icon ? `${list.icon} ` : ''}${list.name}, by ${list.sort === 'priority' ? 'priority' : 'due day'}:\n\n${blocks.join('\n\n') || 'Nothing in it yet.'}`;
    }

    private async searchText(search: string, done?: boolean): Promise<string> {
        const found = await this.backend().find(search, done === undefined ? {} : { done });
        if (!found.length) return `No to-do matches "${search}".`;
        const lines = await Promise.all(found.slice(0, 50).map(async (todo) => `- ${todo.done ? '(done) ' : ''}${this.line(todo, await this.listName(todo.listId))}`));
        return lines.join('\n');
    }

    /** `"Call Orkin" [id 42] · due this week (by Sunday 6 December) · high priority · pinned · steps 1/3 · notes: …` (and where). */
    private line(todo: Todo, where?: string): string {
        const parts = [`"${todo.title}" [id ${todo._id}]`];
        if (where) parts.push(`in ${where}`);
        if (todo.due) parts.push(`due ${describeDue(todo.due)}`);
        if (todo.priority !== TODO_DEFAULT_PRIORITY) parts.push(`${todo.priority} priority`);
        if (todo.pinned) parts.push('pinned');
        const stage = this.backend().stageOf(todo);
        if (stage && !todo.done)
            parts.push(`stage ${stage.name}${todo.stageAt ? ` (${sinceText(localDay(todo.stageAt), this.backend().today())})` : ''}${todo.stageNote ? `: ${todo.stageNote}` : ''}`);
        if (todo.estimate) parts.push(`about ${estimateText(todo.estimate)}`);
        if (todo.master !== 'auto') parts.push(todo.master === 'hide' ? 'kept off the master' : 'always on the master');
        if (todo.steps.length)
            parts.push(
                `steps ${todo.steps.filter((step) => step.done).length}/${todo.steps.length}: ${todo.steps.map((step, at) => `${at + 1}. ${step.done ? '[x]' : '[ ]'} ${step.title}`).join('; ')}`
            );
        if (todo.notes) parts.push(`notes: ${todo.notes.length > 300 ? `${todo.notes.slice(0, 300)}…` : todo.notes}`);
        return parts.join(' · ');
    }

    /** A to-do with where it is: `"Title" [id 42] in Home › Repairs · …`. */
    private async placed(todo: Todo): Promise<string> {
        const { list } = await this.backend().list(todo.listId);
        const heading = list.headings.find((item) => item._id === todo.headingId);
        return this.line(todo, `${list.name}${heading ? ` › ${heading.name}` : ''}`);
    }

    private async listName(id: Id): Promise<string> {
        return (await this.backend().list(id)).list.name;
    }

    // ------------------------------------------------------------------ organizing

    private async organize(args: { action: string; list: string; name?: string; heading?: string; direction?: string; icon?: string; sort?: 'due' | 'priority'; confirm?: boolean }): Promise<string> {
        if (args.action === 'createList') {
            const list = await this.backend()
                .createList({ name: args.list.trim(), ...(args.icon ? { icon: args.icon } : {}) })
                .catch(failure);
            return `Made the list "${list.name}".`;
        }
        const list = await this.oneList(args.list);
        const need = (value: string | undefined, what: string): string => {
            if (!value?.trim()) throw new ToolFailure(`Not done: ${args.action} needs ${what}.`);
            return value.trim();
        };
        const findHeading = (query: string) => {
            const text = query.toLowerCase();
            const found = list.headings.filter((heading) => heading.name.toLowerCase() === text);
            const loose = found.length ? found : list.headings.filter((heading) => heading.name.toLowerCase().includes(text));
            if (loose.length !== 1)
                throw new ToolFailure(
                    `${loose.length ? 'Several headings match' : 'No heading matches'} "${query}" in ${list.name}. Its headings: ${list.headings.map((heading) => heading.name).join(', ') || 'none'}.`
                );
            return loose[0]!;
        };
        switch (args.action) {
            case 'renameList': {
                const changed = await this.backend()
                    .updateList(list._id, { name: need(args.name, 'the new name (name)') })
                    .catch(failure);
                return `Renamed "${list.name}" to "${changed.name}".`;
            }
            case 'deleteList': {
                if (!args.confirm)
                    return `"${list.name}" has ${(await this.backend().lists()).lists.find((item) => item._id === list._id)?.open ?? 0} open to-dos. Deleting it deletes them all: ask the user, then call again with confirm true.`;
                await this.backend().deleteList(list._id);
                return `Deleted the list "${list.name}" and its to-dos.`;
            }
            case 'addHeading': {
                const made = await this.backend().ensureHeading(list._id, need(args.heading, 'the heading’s name (heading)')).catch(failure);
                return made.made ? `Added the heading "${args.heading!.trim()}" to ${list.name}.` : `${list.name} already has that heading.`;
            }
            case 'renameHeading': {
                const heading = findHeading(need(args.heading, 'the heading (heading)'));
                const name = need(args.name, 'the new name (name)');
                await this.backend()
                    .updateList(list._id, { headings: list.headings.map((item) => (item._id === heading._id ? { _id: item._id, name } : item)) })
                    .catch(failure);
                return `Renamed the heading "${heading.name}" to "${name}" in ${list.name}.`;
            }
            case 'moveHeading': {
                const heading = findHeading(need(args.heading, 'the heading (heading)'));
                const rest = list.headings.filter((item) => item._id !== heading._id);
                const at = list.headings.indexOf(heading);
                const to = args.direction === 'top' ? 0 : args.direction === 'bottom' ? rest.length : args.direction === 'up' ? Math.max(0, at - 1) : Math.min(rest.length, at + 1);
                rest.splice(to, 0, heading);
                await this.backend().updateList(list._id, { headings: rest }).catch(failure);
                return `Headings of ${list.name} now: ${rest.map((item) => item.name).join(', ')}.`;
            }
            case 'deleteHeading': {
                const heading = findHeading(need(args.heading, 'the heading (heading)'));
                await this.backend()
                    .updateList(list._id, { headings: list.headings.filter((item) => item._id !== heading._id) })
                    .catch(failure);
                return `Deleted the heading "${heading.name}" from ${list.name}; its to-dos are now at the top of the list.`;
            }
            case 'setIcon':
                await this.backend()
                    .updateList(list._id, { icon: args.icon?.trim() ?? '' })
                    .catch(failure);
                return `${list.name}'s icon is now ${args.icon?.trim() || 'none'}.`;
            case 'setSort':
                await this.backend()
                    .updateList(list._id, { sort: args.sort ?? 'due' })
                    .catch(failure);
                return `${list.name} is now ordered by ${args.sort === 'priority' ? 'priority' : 'due day'} (pinned first).`;
        }
        throw new ToolFailure(`Not done: unknown action "${args.action}".`);
    }

    // ------------------------------------------------------------------ finding

    /** The one list a name means; a failure the model can act on otherwise. */
    private async oneList(query: string): Promise<TodoList> {
        const found = await this.backend().findList(query);
        if (found.length === 1) return found[0]!;
        const names = (await this.backend().lists()).lists.map((list) => list.name);
        if (found.length > 1) throw new ToolFailure(`Several lists match "${query}": ${found.map((list) => list.name).join(', ')}. Ask the user which.`);
        throw new ToolFailure(`There is no list "${query}". The lists: ${names.join(', ') || 'none yet'}. Ask the user which, or make it (todo__organize createList) if they asked for a new list.`);
    }

    /** The one stage a name means; a failure the model can act on otherwise. */
    private oneStage(query: string): TodoStage {
        const found = this.backend().findStage(query);
        if (found.length === 1) return found[0]!;
        const names = this.backend()
            .stages()
            .map((stage) => stage.name);
        if (found.length > 1) throw new ToolFailure(`Several stages match "${query}": ${found.map((stage) => stage.name).join(', ')}. Ask the user which.`);
        throw new ToolFailure(`There is no stage "${query}". The stages: ${names.join(', ') || 'none'}. The owner adds stages on the Now board’s ⚙ (or with the settings: todo.stages).`);
    }

    /** The one to-do a query means (open ones first, or done ones for `done: true`). */
    private async oneTodo(query: string, options: { done?: boolean } = {}): Promise<Todo> {
        let found = await this.backend().find(query, options.done === undefined ? {} : { done: options.done });
        if (!found.length && options.done !== undefined) found = await this.backend().find(query);
        if (found.length === 1) return found[0]!;
        if (!found.length) throw new ToolFailure(`No to-do matches "${query}": todo__read with search finds them.`);
        const lines = await Promise.all(found.slice(0, 10).map(async (todo) => `"${todo.title}" [id ${todo._id}] in ${await this.listName(todo.listId)}`));
        throw new ToolFailure(`Several to-dos match "${query}": ${lines.join('; ')}. Ask the user which, or use the id.`);
    }
}

const READ_DESCRIPTION =
    'Reads the to-dos. No arguments: every list with its headings and counts. list "master": the master to-do, in its parts (pinned, overdue, today, this week, this month, later). list "now": the Now board, the to-dos in a stage, a column per stage in order (stage: one column). A list name: its to-dos by heading. search: matching to-dos in every list.';
const CHANGE_DESCRIPTION =
    'Changes a to-do, found by its id or title: its title, notes, steps, priority, due, pin, its place in the master, its stage (and its place in the stage, its stage note), its estimate, or moves it (list, heading). Answers with what it is now.';

/** "since today", "for 12 days": how long since a day. */
function sinceText(day: string, today: string): string {
    const days = Math.max(0, daysBetween(day, today));
    return days === 0 ? 'since today' : `for ${days} day${days === 1 ? '' : 's'}`;
}

/** An estimate as said → minutes (null: none); a failure the model can act on otherwise. */
function estimateOf(text: string): number | null {
    try {
        return parseEstimate(text);
    } catch (error) {
        if (error instanceof RangeError) throw new ToolFailure(`Not done: ${error.message}`);
        throw error;
    }
}

/** What was said about the due day → the day; a failure the model can act on otherwise. */
function dueOf(text: string): TodoCreate['due'] {
    try {
        return parseDue(text);
    } catch (error) {
        if (error instanceof WhenError) throw new ToolFailure(`Not done: ${error.message}`);
        throw error;
    }
}

/** The steps after `addSteps`, `tickSteps`, `untickSteps` and `removeSteps`. A step is named by its number or its words. */
function stepsOf(steps: Todo['steps'], args: { addSteps?: string[]; tickSteps?: string[]; untickSteps?: string[]; removeSteps?: string[] }): Todo['steps'] {
    const out = steps.map((step) => ({ ...step }));
    const at = (query: string): number => {
        const number = /^\d+$/.test(query.trim()) ? Number(query) - 1 : -1;
        if (number >= 0 && number < out.length) return number;
        const text = query.trim().toLowerCase();
        const found = out.findIndex((step) => step.title.toLowerCase().includes(text));
        if (found < 0) throw new ToolFailure(`No step matches "${query}". The steps: ${out.map((step, i) => `${i + 1}. ${step.title}`).join('; ') || 'none'}.`);
        return found;
    };
    for (const query of args.tickSteps ?? []) out[at(query)]!.done = true;
    for (const query of args.untickSteps ?? []) out[at(query)]!.done = false;
    const removed = new Set((args.removeSteps ?? []).map(at));
    const kept = out.filter((_, i) => !removed.has(i));
    kept.push(...(args.addSteps ?? []).map((title) => ({ title: title.trim(), done: false })).filter((step) => step.title));
    if (kept.length > 50) throw new ToolFailure('Not done: a to-do has at most 50 steps.');
    return kept;
}

/** The model's errors in words; anything else is a real failure. */
function failure(error: unknown): never {
    if (error instanceof AppError) {
        const words: Record<string, string> = {
            'api.todo.notFound': 'That to-do no longer exists.',
            'api.todo.listNotFound': 'That list no longer exists.',
            'api.todo.headingNotFound': 'That heading isn’t in the list.',
            'api.todo.listTaken': 'There is a list by that name already.',
            'api.todo.headingTaken': 'The list has a heading by that name already.',
            'api.todo.tooMany': `There are too many already (at most ${(error.params as { max?: number } | undefined)?.max ?? 'the limit'}).`,
            'api.todo.stageNotFound': 'That stage no longer exists.',
            'api.todo.stageDone': 'That to-do is done: a stage is for an open one. Open it again first (todo__done with undo) if the user means it.',
            'api.todo.notInStage': 'That to-do is in no stage, so it has no place in a column.'
        };
        if (words[error.key]) throw new ToolFailure(`Not done: ${words[error.key]}`);
    }
    throw error;
}
