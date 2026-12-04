import { TODO_DEFAULT_PRIORITY, TODO_MASTER_PARTS, compareMaster, compareTodos, isOverdue, localDay, masterPart } from '@jarvis/shared';

import type { Database } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { parseV1Todo } from '../utility/todo-import.ts';
import {
    MAX_TODOS,
    MAX_TODO_HEADINGS,
    MAX_TODO_LISTS,
    TODO_TITLE_MAX,
    type Id,
    type Todo,
    type TodoCreate,
    type TodoImport,
    type TodoList,
    type TodoListCreate,
    type TodoListDetail,
    type TodoListUpdate,
    type TodoListView,
    type TodoListsView,
    type TodoMasterItem,
    type TodoMasterView,
    type TodoSource,
    type TodoUpdate
} from '../types/index.ts';

/** What the to-do model receives. `now` is for tests. */
export interface TodoContext {
    logger: Logger;
    db: Database;
    /** Called when anything changes: the open screens are told. */
    onChange?: () => void;
    now?: () => Date;
}

/**
 * To-do lists (docs/todos.md): lists with headings, their to-dos, and the master to-do, built from them each time it is
 * asked for, so it can't go out of step. The order of a list and of the master comes from `@jarvis/shared`, the same
 * rules the screen uses. Kept in the database.
 */
export class TodoModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly onChange: () => void;
    private readonly now: () => Date;

    constructor(ctx: TodoContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.onChange = ctx.onChange ?? (() => undefined);
        this.now = ctx.now ?? (() => new Date());
    }

    public start(): void {
        this.logger.debug('Todo model started.');
    }

    public stop(): void {}

    /** Today, as the lists see it: a local `YYYY-MM-DD`. */
    public today(): string {
        return localDay(this.now());
    }

    // ------------------------------------------------------------------ lists

    /** Every list, in order, with its counts. */
    public async lists(): Promise<TodoListsView> {
        const [lists, todos] = await Promise.all([this.db.assistant.todoList.findAll(), this.db.assistant.todo.findAll()]);
        return { lists: lists.map((list) => this.listView(list, todos)) };
    }

    /** One list and its to-dos: open ones in the list's order, then done ones, the most recent first. */
    public async list(id: Id): Promise<TodoListDetail> {
        const list = await this.requireList(id);
        const todos = (await this.db.assistant.todo.findAll()).filter((todo) => todo.listId === id);
        return { list: this.listView(list, todos), todos: this.ordered(todos, list) };
    }

    public async createList(input: TodoListCreate): Promise<TodoList> {
        const lists = await this.db.assistant.todoList.findAll();
        if (lists.length >= MAX_TODO_LISTS) throw new AppError(StatusCode.BadRequest, 'api.todo.tooMany', { params: { max: MAX_TODO_LISTS } });
        this.checkListName(lists, input.name);
        const now = this.now();
        const list: TodoList = { _id: generateId(), createdAt: now, updatedAt: now, name: input.name, icon: input.icon ?? '', inMaster: true, sort: 'due', headings: [] };
        await this.db.assistant.todoList.insertOne(list);
        this.logger.info({ listId: list._id }, 'To-do list made.');
        this.onChange();
        return list;
    }

    /** Its name, icon, place in the master, order, and headings (the whole list of them: see `TodoListUpdateSchema`). */
    public async updateList(id: Id, input: TodoListUpdate): Promise<TodoList> {
        const list = await this.requireList(id);
        const next: TodoList = { ...list, updatedAt: this.now() };
        if (input.name !== undefined && input.name !== list.name) {
            this.checkListName(await this.db.assistant.todoList.findAll(), input.name, id);
            next.name = input.name;
        }
        if (input.icon !== undefined) next.icon = input.icon;
        if (input.inMaster !== undefined) next.inMaster = input.inMaster;
        if (input.sort !== undefined) next.sort = input.sort;
        if (input.headings !== undefined) {
            const seen = new Set<string>();
            const known = new Set(list.headings.map((heading) => heading._id));
            next.headings = input.headings.map((heading) => {
                const key = heading.name.toLowerCase();
                if (seen.has(key)) throw new AppError(StatusCode.Conflict, 'api.todo.headingTaken', { params: { name: heading.name } });
                seen.add(key);
                if (heading._id !== undefined && !known.has(heading._id)) throw new AppError(StatusCode.NotFound, 'api.todo.headingNotFound');
                return { _id: heading._id ?? generateId(), name: heading.name };
            });
        }
        await this.db.assistant.todoList.replaceOne(next);
        this.onChange();
        return next;
    }

    /** Deletes a list and its to-dos. */
    public async deleteList(id: Id): Promise<TodoList> {
        const list = await this.requireList(id);
        await this.db.assistant.todoList.deleteOne(id);
        this.logger.info({ listId: id }, 'To-do list deleted.');
        this.onChange();
        return list;
    }

    /** Deletes a list's done to-dos; how many. */
    public async clearDone(id: Id): Promise<number> {
        await this.requireList(id);
        const done = (await this.db.assistant.todo.findAll()).filter((todo) => todo.listId === id && todo.done);
        const count = await this.db.assistant.todo.deleteMany(done.map((todo) => todo._id));
        if (count) this.onChange();
        return count;
    }

    /** A heading of a list, by name (any case); made at the end of the list when it has none (v1's rule). */
    public async ensureHeading(listId: Id, name: string): Promise<{ list: TodoList; headingId: Id; made: boolean }> {
        const list = await this.requireList(listId);
        const found = list.headings.find((heading) => heading.name.toLowerCase() === name.trim().toLowerCase());
        if (found) return { list, headingId: found._id, made: false };
        if (list.headings.length >= MAX_TODO_HEADINGS) throw new AppError(StatusCode.BadRequest, 'api.todo.tooMany', { params: { max: MAX_TODO_HEADINGS } });
        const updated = await this.updateList(listId, { headings: [...list.headings, { name: name.trim() }] });
        return { list: updated, headingId: updated.headings.at(-1)!._id, made: true };
    }

    /** A v1 to-do file (Markdown) becomes a new list, with its headings, stamps, steps and done to-dos. */
    public async importList(input: TodoImport): Promise<TodoListDetail> {
        const parsed = parseV1Todo(input.markdown, TODO_TITLE_MAX);
        if (parsed.todos.length === 0 && parsed.headings.length === 0) throw new AppError(StatusCode.BadRequest, 'api.todo.importEmpty');
        const lists = await this.db.assistant.todoList.findAll();
        if (lists.length >= MAX_TODO_LISTS) throw new AppError(StatusCode.BadRequest, 'api.todo.tooMany', { params: { max: MAX_TODO_LISTS } });
        const all = await this.db.assistant.todo.findAll();
        if (all.length + parsed.todos.length > MAX_TODOS) throw new AppError(StatusCode.BadRequest, 'api.todo.tooMany', { params: { max: MAX_TODOS } });
        const now = this.now();
        // Heading names made unique, and at most the cap: what is past it goes under the last.
        const names: string[] = [];
        const headingOf = parsed.headings.map((name) => {
            let unique = name.slice(0, 80);
            for (let n = 2; names.some((taken) => taken.toLowerCase() === unique.toLowerCase()); n++) unique = `${name.slice(0, 74)} (${n})`;
            if (names.length < MAX_TODO_HEADINGS) names.push(unique);
            return Math.min(names.length - 1, MAX_TODO_HEADINGS - 1);
        });
        const list: TodoList = {
            _id: generateId(),
            createdAt: now,
            updatedAt: now,
            name: this.freeName(lists, (input.name || parsed.name || 'Imported').slice(0, 60)),
            icon: '',
            inMaster: true,
            sort: 'due',
            headings: names.map((name) => ({ _id: generateId(), name }))
        };
        const todos: Todo[] = parsed.todos.map((item) => {
            const createdAt = item.createdAt ?? now;
            return {
                _id: generateId(),
                createdAt,
                updatedAt: item.doneAt ?? createdAt,
                listId: list._id,
                headingId: item.heading === null ? null : list.headings[headingOf[item.heading]!]!._id,
                title: item.title,
                notes: item.notes.slice(0, 4000),
                steps: item.steps,
                priority: item.priority,
                due: item.due ? { day: item.due, within: 'day' } : null,
                pinned: false,
                master: 'auto',
                done: item.done,
                doneAt: item.done ? (item.doneAt ?? createdAt) : null,
                createdBy: { kind: 'import' }
            };
        });
        await this.db.assistant.todoList.insertOne(list, todos);
        this.logger.info({ listId: list._id, todos: todos.length }, 'To-do list imported.');
        this.onChange();
        return { list: this.listView(list, todos), todos: this.ordered(todos, list) };
    }

    // ------------------------------------------------------------------ to-dos

    public async get(id: Id): Promise<Todo> {
        const todo = await this.db.assistant.todo.findOne(id);
        if (!todo) throw new AppError(StatusCode.NotFound, 'api.todo.notFound');
        return todo;
    }

    public async create(input: TodoCreate, source: TodoSource): Promise<Todo> {
        const list = await this.requireList(input.listId);
        const headingId = input.headingId ?? null;
        this.checkHeading(list, headingId);
        if ((await this.db.assistant.todo.findAll()).length >= MAX_TODOS) throw new AppError(StatusCode.BadRequest, 'api.todo.tooMany', { params: { max: MAX_TODOS } });
        const now = this.now();
        const todo: Todo = {
            _id: generateId(),
            createdAt: now,
            updatedAt: now,
            listId: list._id,
            headingId,
            title: input.title,
            notes: input.notes ?? '',
            steps: input.steps ?? [],
            priority: input.priority ?? TODO_DEFAULT_PRIORITY,
            due: input.due ?? null,
            pinned: input.pinned ?? false,
            master: input.master ?? 'auto',
            done: false,
            doneAt: null,
            createdBy: source
        };
        await this.db.assistant.todo.insertOne(todo);
        this.logger.info({ todoId: todo._id, listId: list._id }, 'To-do added.');
        this.onChange();
        return todo;
    }

    /** Any of its fields; a new `listId` or `headingId` moves it (to the top of a new list unless a heading is given). */
    public async update(id: Id, input: TodoUpdate): Promise<Todo> {
        return (await this.updateMany([id], input))[0]!;
    }

    /** The same change to several, in one write ("done with the bag and the tree"). */
    public async updateMany(ids: Id[], input: TodoUpdate): Promise<Todo[]> {
        const now = this.now();
        const changed: Todo[] = [];
        for (const id of ids) {
            const todo = await this.get(id);
            const next: Todo = { ...todo, updatedAt: now };
            if (input.listId !== undefined && input.listId !== todo.listId) {
                await this.requireList(input.listId);
                next.listId = input.listId;
                next.headingId = null;
            }
            if (input.headingId !== undefined) next.headingId = input.headingId;
            if (input.listId !== undefined || input.headingId !== undefined) this.checkHeading(await this.requireList(next.listId), next.headingId);
            if (input.title !== undefined) next.title = input.title;
            if (input.notes !== undefined) next.notes = input.notes;
            if (input.steps !== undefined) next.steps = input.steps;
            if (input.priority !== undefined) next.priority = input.priority;
            if (input.due !== undefined) next.due = input.due;
            if (input.pinned !== undefined) next.pinned = input.pinned;
            if (input.master !== undefined) next.master = input.master;
            if (input.done !== undefined && input.done !== todo.done) {
                next.done = input.done;
                next.doneAt = input.done ? now : null;
                // Done is done: it leaves the top.
                if (input.done) next.pinned = false;
            }
            changed.push(next);
        }
        await this.db.assistant.todo.replaceMany(changed);
        this.onChange();
        return changed;
    }

    public async delete(id: Id): Promise<Todo> {
        const todo = await this.get(id);
        await this.db.assistant.todo.deleteMany([id]);
        this.onChange();
        return todo;
    }

    // ------------------------------------------------------------------ the master

    /** The master to-do (docs/todos.md, The master to-do): built from the lists now, in its parts. */
    public async master(): Promise<TodoMasterView> {
        const [lists, todos] = await Promise.all([this.db.assistant.todoList.findAll(), this.db.assistant.todo.findAll()]);
        const today = this.today();
        const byId = new Map(lists.map((list) => [list._id, list]));
        const parts = new Map(TODO_MASTER_PARTS.map((part) => [part, [] as TodoMasterItem[]]));
        for (const todo of todos) {
            const list = byId.get(todo.listId);
            if (!list || todo.done || todo.master === 'hide' || (!list.inMaster && todo.master !== 'show')) continue;
            const heading = list.headings.find((item) => item._id === todo.headingId);
            parts.get(masterPart(todo, today))!.push({ ...todo, listName: list.name, listIcon: list.icon, headingName: heading?.name ?? null });
        }
        return {
            parts: TODO_MASTER_PARTS.map((part) => ({ part, todos: parts.get(part)!.sort(compareMaster) })),
            lists: lists.map((list) => this.listView(list, todos))
        };
    }

    // ------------------------------------------------------------------ finding, for the tools

    /** A list by name (any case: exact, then the start of a name, then a part of one) or id. */
    public async findList(query: string): Promise<TodoList[]> {
        const lists = await this.db.assistant.todoList.findAll();
        const text = query.trim().toLowerCase();
        if (!text) return [];
        const exact = lists.filter((list) => String(list._id) === text || list.name.toLowerCase() === text);
        if (exact.length) return exact;
        const start = lists.filter((list) => list.name.toLowerCase().startsWith(text));
        return start.length ? start : lists.filter((list) => list.name.toLowerCase().includes(text));
    }

    /** To-dos by id or title (exact, then every word in it), open ones first; `listId` narrows it. */
    public async find(query: string, options: { listId?: Id; done?: boolean } = {}): Promise<Todo[]> {
        let todos = (await this.db.assistant.todo.findAll()).filter((todo) => options.listId === undefined || todo.listId === options.listId);
        if (options.done !== undefined) todos = todos.filter((todo) => todo.done === options.done);
        const text = query.trim().toLowerCase();
        if (!text) return [];
        const byId = todos.filter((todo) => String(todo._id) === text);
        if (byId.length) return byId;
        const exact = todos.filter((todo) => todo.title.toLowerCase() === text);
        const words = text
            .replace(/\b(the|my|a|an|to-?do|one|task|item)\b/g, ' ')
            .split(/\s+/)
            .filter(Boolean);
        const found = exact.length ? exact : todos.filter((todo) => todo.title.toLowerCase().includes(text) || (words.length > 0 && words.every((word) => todo.title.toLowerCase().includes(word))));
        // An open one is meant before a done one with the same words.
        const open = found.filter((todo) => !todo.done);
        return open.length ? open : found;
    }

    // ------------------------------------------------------------------ parts

    /** Open to-dos in the list's order, then done ones, the most recent first. */
    private ordered(todos: Todo[], list: TodoList): Todo[] {
        const open = todos.filter((todo) => !todo.done).sort((a, b) => compareTodos(a, b, list.sort));
        const done = todos.filter((todo) => todo.done).sort((a, b) => (b.doneAt?.getTime() ?? 0) - (a.doneAt?.getTime() ?? 0) || b._id - a._id);
        return [...open, ...done];
    }

    private listView(list: TodoList, todos: Todo[]): TodoListView {
        const today = this.today();
        const open = todos.filter((todo) => todo.listId === list._id && !todo.done);
        return { ...list, open: open.length, overdue: open.filter((todo) => isOverdue(todo.due, today)).length };
    }

    private async requireList(id: Id): Promise<TodoList> {
        const list = await this.db.assistant.todoList.findOne(id);
        if (!list) throw new AppError(StatusCode.NotFound, 'api.todo.listNotFound');
        return list;
    }

    private checkHeading(list: TodoList, headingId: Id | null): void {
        if (headingId !== null && !list.headings.some((heading) => heading._id === headingId)) throw new AppError(StatusCode.NotFound, 'api.todo.headingNotFound');
    }

    private checkListName(lists: TodoList[], name: string, exceptId?: Id): void {
        if (lists.some((list) => list._id !== exceptId && list.name.toLowerCase() === name.toLowerCase())) throw new AppError(StatusCode.Conflict, 'api.todo.listTaken', { params: { name } });
    }

    /** `name`, or `name (2)`… when it is taken. */
    private freeName(lists: TodoList[], name: string): string {
        let free = name;
        for (let n = 2; lists.some((list) => list.name.toLowerCase() === free.toLowerCase()); n++) free = `${name.slice(0, 54)} (${n})`;
        return free;
    }
}
