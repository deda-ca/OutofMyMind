import { ORDER_STEP, TODO_DEFAULT_PRIORITY, TODO_MASTER_PARTS, compareCards, compareMaster, compareTodos, isOverdue, localDay, masterPart, orderAt, placeDrop, type TodoStage } from '@jarvis/shared';

import type { Database, JsonObject } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { parseV1Todo } from '../utility/todo-import.ts';
import {
    MAX_TODOS,
    MAX_TODO_HEADINGS,
    MAX_TODO_LISTS,
    TODO_TITLE_MAX,
    TodoSettingsSchema,
    type Id,
    type Todo,
    type TodoBoardView,
    type TodoMove,
    type TodoSettings,
    type TodoStageMove,
    type TodoStagesUpdate,
    type TodoStagesView,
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
    /**
     * Writes the `todo` settings section (the stages) and the to-dos of the stages removed, in one change: the settings
     * model checks it and tells its listeners (this model's `applySettings`). None (tests): kept here, and the to-dos written.
     */
    saveSettings?: (section: JsonObject, todos: Todo[]) => Promise<void>;
}

/** The fields of a to-do in no stage. */
const NO_STAGE = { stage: null, stageAt: null, stageNote: '', stageOrder: 0 } as const;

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
    private readonly saveSettings: ((section: JsonObject, todos: Todo[]) => Promise<void>) | null;
    private settings: TodoSettings = TodoSettingsSchema.parse({});

    constructor(ctx: TodoContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.onChange = ctx.onChange ?? (() => undefined);
        this.now = ctx.now ?? (() => new Date());
        this.saveSettings = ctx.saveSettings ?? null;
    }

    /** The `todo` settings, at load and after each change (a stage renamed or added): the open screens are told. */
    public applySettings(settings: { stages: readonly TodoStage[] }): void {
        const changed = JSON.stringify(settings.stages) !== JSON.stringify(this.settings.stages);
        this.settings = { stages: settings.stages.map((stage) => ({ ...stage })) };
        if (changed) this.onChange();
    }

    /** The stages, in the board's order. */
    public stages(): TodoStage[] {
        return this.settings.stages.map((stage) => ({ ...stage }));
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
        return { lists: sortLists(lists).map((list) => this.listView(list, todos)) };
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
        const order = lists.length ? Math.max(...lists.map((item) => item.order)) + ORDER_STEP : 0;
        const list: TodoList = { _id: generateId(), createdAt: now, updatedAt: now, name: input.name, icon: input.icon ?? '', inMaster: true, sort: 'due', headings: [], order };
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
            headings: names.map((name) => ({ _id: generateId(), name })),
            order: lists.length ? Math.max(...lists.map((item) => item.order)) + ORDER_STEP : 0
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
                createdBy: { kind: 'import' },
                ...NO_STAGE,
                estimate: null,
                order: null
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
            createdBy: source,
            ...NO_STAGE,
            estimate: null,
            order: null
        };
        await this.db.assistant.todo.insertOne(todo);
        this.logger.info({ todoId: todo._id, listId: list._id }, 'To-do added.');
        this.onChange();
        return todo;
    }

    /**
     * Any of its fields; a new `listId` or `headingId` moves it (to the top of a new list unless a heading is given).
     * `stageIndex`: its place in its stage's column (the one `stage` puts it in, or the one it is in), as shown without it.
     */
    public async update(id: Id, input: TodoUpdate, place: { stageIndex?: number } = {}): Promise<Todo> {
        return (await this.updateMany([id], input, place))[0]!;
    }

    /** The same change to several, in one write ("done with the bag and the tree"). */
    public async updateMany(ids: Id[], input: TodoUpdate, place: { stageIndex?: number } = {}): Promise<Todo[]> {
        const now = this.now();
        const changed: Todo[] = [];
        const staging = input.stage !== undefined || place.stageIndex !== undefined;
        const all = staging ? await this.db.assistant.todo.findAll() : [];
        // A column numbered again, when a drop in it found no room: written with the change.
        const renumbered: Todo[] = [];
        for (const id of ids) {
            const todo = await this.get(id);
            let next: Todo = { ...todo, updatedAt: now };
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
            if (input.estimate !== undefined) next.estimate = input.estimate;
            if (staging) {
                const others = [...all.filter((item) => !ids.includes(item._id)), ...changed];
                const stage = input.stage !== undefined ? input.stage : (this.stageOf(next)?.id ?? null);
                if (stage === null && place.stageIndex !== undefined) throw new AppError(StatusCode.BadRequest, 'api.todo.notInStage');
                next = this.staged(next, stage, others, place.stageIndex);
                if (stage !== null && place.stageIndex !== undefined) {
                    const column = this.column(others, stage);
                    const again = orderAt(
                        column.map((item) => item.stageOrder),
                        place.stageIndex
                    ).others;
                    if (again) column.forEach((item, i) => renumbered.push({ ...item, stageOrder: again[i]! }));
                }
            }
            if (input.stageNote !== undefined && next.stage !== null) next.stageNote = input.stageNote;
            if (input.done !== undefined && input.done !== todo.done) {
                next.done = input.done;
                next.doneAt = input.done ? now : null;
                // Done is done: it leaves the top.
                if (input.done) next.pinned = false;
            }
            changed.push(next);
        }
        await this.db.assistant.todo.replaceMany([...changed, ...renumbered.filter((item) => !ids.includes(item._id))]);
        this.onChange();
        return changed;
    }

    public async delete(id: Id): Promise<Todo> {
        const todo = await this.get(id);
        await this.db.assistant.todo.deleteMany([id]);
        this.onChange();
        return todo;
    }

    // ------------------------------------------------------------------ moving and ordering (docs/todos.md, Dragging)

    /**
     * Dragged in a list: to another heading or list (under no heading unless one is given), and, with `index`, to its
     * place among that heading's open to-dos as shown without it. The list's sort still rules (`placeDrop`): by priority
     * the drop may give it the priority of those it lands among; by due date its due day never changes. One change: it
     * first (so History reads as it), then any others numbered again.
     */
    public async move(id: Id, input: TodoMove): Promise<Todo> {
        const todo = await this.get(id);
        const listId = input.listId ?? todo.listId;
        const list = await this.requireList(listId);
        const headingId = input.headingId !== undefined ? input.headingId : listId !== todo.listId ? null : todo.headingId;
        this.checkHeading(list, headingId);
        const next: Todo = { ...todo, listId, headingId, updatedAt: this.now() };
        const written: Todo[] = [next];
        if (input.index !== undefined && !todo.done) {
            const others = (await this.db.assistant.todo.findAll())
                .filter((item) => item._id !== id && !item.done && item.listId === listId && item.headingId === headingId)
                .sort((a, b) => compareTodos(a, b, list.sort));
            const drop = placeDrop(next, others, input.index, list.sort);
            next.priority = drop.priority;
            if (drop.order !== null) next.order = drop.order;
            for (const other of others) if (drop.others.has(other._id)) written.push({ ...other, order: drop.others.get(other._id)! });
        }
        await this.db.assistant.todo.replaceMany(written);
        this.onChange();
        return next;
    }

    /**
     * Moved on the board (or by voice): into a stage (`stageAt` now, last in its column, or at `index` among the others
     * there as shown without it), within its stage (its place), or back to its list (`stage` null: the stage fields
     * cleared). `404 api.todo.stageNotFound`; `400 api.todo.stageDone` for a to-do that is done.
     */
    public async moveStage(id: Id, input: TodoStageMove): Promise<Todo> {
        return this.update(
            id,
            { stage: input.stage, ...(input.note !== undefined ? { stageNote: input.note } : {}) },
            input.index !== undefined && input.stage !== null ? { stageIndex: input.index } : {}
        );
    }

    /** A list dragged in the panel, to its place among the others. One change: it, then any numbered again. */
    public async moveList(id: Id, index: number): Promise<TodoList> {
        const list = await this.requireList(id);
        const others = sortLists(await this.db.assistant.todoList.findAll()).filter((item) => item._id !== id);
        const { moved, others: again } = orderAt(
            others.map((item) => item.order),
            index
        );
        const orders = [{ id, order: moved }, ...(again ? others.map((item, i) => ({ id: item._id, order: again[i]! })) : [])];
        await this.db.assistant.todoList.setOrder(orders, this.now());
        this.onChange();
        return { ...list, order: moved };
    }

    // ------------------------------------------------------------------ stages and the Now board (docs/todos.md)

    /** The Now board: a column per stage, in order, each with its open to-dos (of every list) and their estimates added up. */
    public async board(): Promise<TodoBoardView> {
        const [lists, todos] = await Promise.all([this.db.assistant.todoList.findAll(), this.db.assistant.todo.findAll()]);
        const byId = new Map(lists.map((list) => [list._id, list]));
        const columns = this.settings.stages.map((stage) => {
            const items = this.column(todos, stage.id)
                .filter((todo) => byId.has(todo.listId))
                .map((todo) => this.masterItem(todo, byId.get(todo.listId)!));
            return { stage: { ...stage }, todos: items, minutes: items.reduce((sum, todo) => sum + (todo.estimate ?? 0), 0) };
        });
        return { columns, lists: sortLists(lists).map((list) => this.listView(list, todos)) };
    }

    /** The stages, each with how many open to-dos it holds. */
    public async stagesView(): Promise<TodoStagesView> {
        const todos = await this.db.assistant.todo.findAll();
        return { stages: this.settings.stages.map((stage) => ({ ...stage, count: this.column(todos, stage.id).length })) };
    }

    /**
     * The stages, set whole, in order (the board's ⚙): one without an id is new, its id made from its name. A stage left
     * out that holds open to-dos is refused (`409 api.todo.stageInUse`, its name and count) unless `confirm`: then they go
     * back to their lists, in the same change as the stages. `409 api.todo.stageTaken` for two of the same name.
     */
    public async setStages(input: TodoStagesUpdate): Promise<TodoStage[]> {
        const known = new Set(this.settings.stages.map((stage) => stage.id));
        const taken = new Set(input.stages.flatMap((stage) => (stage.id ? [stage.id] : [])));
        const names = new Set<string>();
        const stages: TodoStage[] = input.stages.map((stage) => {
            if (stage.id && !known.has(stage.id)) throw new AppError(StatusCode.NotFound, 'api.todo.stageNotFound');
            if (names.has(stage.name.toLowerCase())) throw new AppError(StatusCode.Conflict, 'api.todo.stageTaken', { params: { name: stage.name } });
            names.add(stage.name.toLowerCase());
            const current = stage.id ? this.settings.stages.find((item) => item.id === stage.id) : undefined;
            const id = stage.id ?? freeStageId(stage.name, new Set([...taken, ...known]));
            taken.add(id);
            const limit = stage.limit === undefined ? current?.limit : (stage.limit ?? undefined);
            return { id, name: stage.name, icon: stage.icon ?? current?.icon ?? '', ...(limit !== undefined ? { limit } : {}) };
        });
        const kept = new Set(stages.map((stage) => stage.id));
        const todos = await this.db.assistant.todo.findAll();
        const gone = todos.filter((todo) => !todo.done && todo.stage !== null && known.has(todo.stage) && !kept.has(todo.stage));
        if (gone.length && !input.confirm) {
            const stage = this.settings.stages.find((item) => item.id === gone[0]!.stage)!;
            throw new AppError(StatusCode.Conflict, 'api.todo.stageInUse', { params: { name: stage.name, count: gone.filter((todo) => todo.stage === stage.id).length } });
        }
        const now = this.now();
        const back = gone.map((todo) => ({ ...todo, ...NO_STAGE, updatedAt: now }));
        const section = { stages } as unknown as JsonObject;
        if (this.saveSettings) await this.saveSettings(section, back);
        else {
            await this.db.assistant.todo.setStages(section, back);
            this.applySettings({ stages });
        }
        this.logger.info({ stages: stages.map((stage) => stage.id), back: back.length }, 'To-do stages set.');
        this.onChange();
        return this.stages();
    }

    /** A stage by name (any case: exact, then the start of a name, then a part of one) or id. */
    public findStage(query: string): TodoStage[] {
        const text = query.trim().toLowerCase();
        if (!text) return [];
        const stages = this.stages();
        const exact = stages.filter((stage) => stage.id === text || stage.name.toLowerCase() === text);
        if (exact.length) return exact;
        const start = stages.filter((stage) => stage.name.toLowerCase().startsWith(text));
        return start.length ? start : stages.filter((stage) => stage.name.toLowerCase().includes(text));
    }

    /** The stage a to-do is in now: null when none, or when its stage was removed elsewhere (it is then off the board). */
    public stageOf(todo: Pick<Todo, 'stage'>): TodoStage | null {
        if (todo.stage === null) return null;
        return this.settings.stages.find((stage) => stage.id === todo.stage) ?? null;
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
            parts.get(masterPart(todo, today))!.push(this.masterItem(todo, list));
        }
        return {
            parts: TODO_MASTER_PARTS.map((part) => ({ part, todos: parts.get(part)!.sort(compareMaster) })),
            lists: sortLists(lists).map((list) => this.listView(list, todos))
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

    /** A to-do with its list's and heading's names. */
    private masterItem(todo: Todo, list: TodoList): TodoMasterItem {
        const heading = list.headings.find((item) => item._id === todo.headingId);
        return { ...todo, listName: list.name, listIcon: list.icon, headingName: heading?.name ?? null };
    }

    /** A stage's open to-dos, in its column's order. */
    private column(todos: Todo[], stage: string): Todo[] {
        return todos.filter((todo) => !todo.done && todo.stage === stage).sort(compareCards);
    }

    /**
     * A to-do put in a stage (`stage`, an id) or back in its list (null), among `others` (every other to-do). Into a new
     * stage: `stageAt` now, its note cleared, last in the column, or at `index` there. Within its stage: its place only.
     */
    private staged(todo: Todo, stage: string | null, others: Todo[], index?: number): Todo {
        if (stage === null) return { ...todo, ...NO_STAGE };
        if (!this.settings.stages.some((item) => item.id === stage)) throw new AppError(StatusCode.NotFound, 'api.todo.stageNotFound');
        if (todo.done) throw new AppError(StatusCode.BadRequest, 'api.todo.stageDone');
        const entering = this.stageOf(todo)?.id !== stage;
        const column = this.column(others, stage);
        const next: Todo = entering ? { ...todo, stage, stageAt: this.now(), stageNote: '' } : { ...todo };
        if (index !== undefined)
            next.stageOrder = orderAt(
                column.map((item) => item.stageOrder),
                index
            ).moved;
        else if (entering) next.stageOrder = column.length ? column.at(-1)!.stageOrder + ORDER_STEP : 0;
        return next;
    }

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

/** The lists in the panel's order: by `order`, then the oldest first. */
function sortLists(lists: TodoList[]): TodoList[] {
    return [...lists].sort((a, b) => a.order - b.order || a._id - b._id);
}

/** An id for a new stage, from its name: "Review" → `review`, `review-2` when taken. */
function freeStageId(name: string, taken: ReadonlySet<string>): string {
    const slug = name
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 30);
    const base = slug || 'stage';
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    return id;
}
