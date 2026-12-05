import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COLLECTIONS } from '../../src/db/collections.ts';
import { Database, KEPT_COLLECTIONS, changesBy, namingOf, type ChangeAuthor } from '../../src/db/index.ts';
import { ChangeModel } from '../../src/models/change.ts';
import { SettingsModel } from '../../src/models/settings.ts';
import { TodoModel } from '../../src/models/todo.ts';
import type { ChangeSummary, Conversation, ConversationMessage, Id } from '../../src/types/index.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// Undo (docs/undo.md): a change named from its records, undone and redone whole, refused over a later change, "undo"
// with nothing named by the rules (the server's and conversation records passed over, the conversation's first), a
// record put back to a version; and the models that hold state following a change they didn't make (an undo through
// the database, not the model).

const NOW = new Date(2026, 11, 5, 15, 0);
const logger = createLogger({ console: false });
const owner: ChangeAuthor = { by: 'owner' };
const jarvis = (conversationId?: Id): ChangeAuthor => ({ by: 'jarvis', ...(conversationId !== undefined ? { conversationId } : {}) });

let dir: string;
let db: Database;
let todos: TodoModel;
let model: ChangeModel;
let told: { id: Id; collections: string[]; followed: boolean }[];

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-change-'));
    db = new Database(path.join(dir, 'db.ledger'), logger);
    await db.connect();
    told = [];
    todos = new TodoModel({ logger, db, now: () => NOW });
    model = new ChangeModel({ logger, db, onChange: (change) => told.push(change) });
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs `work` as `author`, and gives back the change it made that can be undone (the last, if several). */
async function as<T>(author: ChangeAuthor, work: () => Promise<T>): Promise<{ result: T; change: Id }> {
    const made: number[] = [];
    const result = await changesBy(author, work, made);
    return { result, change: made.at(-1)! };
}

const key = async (promise: Promise<unknown>): Promise<string | null> => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? error.key : String(error);
    }
    return null;
};

const screen = { kind: 'screen' } as const;

/** A list with to-dos, as the owner. */
async function groceries(...titles: string[]): Promise<{ list: Id; items: Id[] }> {
    const { result: list } = await as(owner, () => todos.createList({ name: 'Groceries' }));
    const items: Id[] = [];
    for (const title of titles) items.push((await as(owner, () => todos.create({ listId: list._id, title }, screen))).result._id);
    return { list: list._id, items };
}

describe('naming', () => {
    it('names every collection that keeps its history', () => {
        for (const declaration of COLLECTIONS) if (KEPT_COLLECTIONS.has(declaration.name)) expect(namingOf(declaration.name), declaration.name).toBeDefined();
    });

    it('a to-do ticked, unticked, renamed, added', async () => {
        const { items } = await groceries('Buy milk');
        const ticked = await as(owner, () => todos.update(items[0]!, { done: true }));
        expect((await model.summary((await db.change.findOne(ticked.change))!)).line).toEqual({ verb: 'ticked', noun: 'todo', title: 'Buy milk', fields: ['doneAt', 'done'].sort(), more: [] });
        const unticked = await as(owner, () => todos.update(items[0]!, { done: false }));
        expect((await model.describe((await db.change.findOne(unticked.change))!)).verb).toBe('unticked');
        const renamed = await as(jarvis(7), () => todos.update(items[0]!, { title: 'Buy oat milk' }));
        const summary = await model.summary((await db.change.findOne(renamed.change))!);
        expect(summary).toMatchObject({ by: 'jarvis', conversationId: 7, app: 'todo', undoable: true, line: { verb: 'changed', title: 'Buy oat milk', fields: ['title'] } });
        expect(model.sentence(summary)).toMatch(/^Jarvis changed the to-do "Buy oat milk" \(title\), .* \(change \d+\)$/);
        const list = (await model.list({ limit: 50, by: ['owner'] })).changes.at(-1)!;
        expect(list.line).toMatchObject({ verb: 'added', noun: 'todoList', title: 'Groceries' });
    });

    it('a list deleted with its to-dos reads as the list, and 2 more', async () => {
        const { list } = await groceries('Milk', 'Eggs');
        const deleted = await as(jarvis(), () => todos.deleteList(list));
        const detail = await model.get(deleted.change);
        expect(detail.line).toEqual({ verb: 'deleted', noun: 'todoList', title: 'Groceries', fields: [], more: [{ noun: 'todo', count: 2 }] });
        expect(detail.items.map((item) => [item.noun, item.verb, item.title])).toEqual([
            ['todoList', 'deleted', 'Groceries'],
            ['todo', 'deleted', 'Milk'],
            ['todo', 'deleted', 'Eggs']
        ]);
        expect(detail.items[1]!.after).toBeNull();
        expect(detail.items[1]!.before).toMatchObject({ title: 'Milk' });
        expect(model.sentence(detail)).toContain('Jarvis deleted the to-do list "Groceries" and 2 to-dos');
    });

    it('a setting, and a purge with nothing of what it held', async () => {
        const settings = new SettingsModel({ db, logger, mode: 'test', env: {} });
        await settings.load();
        const set = await as(owner, () => settings.setSection('memory', { budget: 2000 }));
        expect((await model.describe((await db.change.findOne(set.change))!)).valueOf()).toMatchObject({ verb: 'added', noun: 'setting', title: 'memory' });
        const purge = await model.describe({
            id: 1,
            at: NOW,
            records: [],
            purged: [
                { collection: 'assistant.todo', id: 1 },
                { collection: 'assistant.todo', id: 2 }
            ]
        });
        expect(purge).toEqual({ verb: 'purged', noun: 'todo', title: '', fields: [], more: [{ noun: 'todo', count: 1 }] });
    });
});

describe('undo and redo', () => {
    it('undoes a change whole, and redoes it: each is a change, and the History says so', async () => {
        const { list } = await groceries('Milk', 'Eggs');
        const deleted = await as(jarvis(3), () => todos.deleteList(list));
        const undo = await as(owner, () => model.undo(deleted.change));
        expect(undo.result).toMatchObject({ by: 'owner', undoes: deleted.change, undoable: true, line: { undo: 'undid', verb: 'deleted', title: 'Groceries' } });
        expect((await todos.lists()).lists.map((item) => item.name)).toEqual(['Groceries']);
        expect((await db.assistant.todo.findAll()).map((todo) => todo.title).sort()).toEqual(['Eggs', 'Milk']);
        const original = await model.summary((await db.change.findOne(deleted.change))!);
        expect(original).toMatchObject({ undoable: false, undoneBy: { id: undo.result.id, by: 'owner' } });
        expect(await key(model.undo(deleted.change))).toBe('api.change.undone');

        const redo = await as(owner, () => model.undo(undo.result.id));
        expect(redo.result.line).toMatchObject({ undo: 'redid', verb: 'deleted', title: 'Groceries' });
        expect((await todos.lists()).lists).toEqual([]);
        expect((await model.summary((await db.change.findOne(deleted.change))!)).undoneBy).toBeUndefined();
        expect((await model.summary((await db.change.findOne(undo.result.id))!)).undoneBy?.id).toBe(redo.result.id);
    });

    it('is refused when a record changed since, naming the later change; undoing both works, the later first', async () => {
        const { items } = await groceries('Buy milk');
        const ticked = await as(jarvis(), () => todos.update(items[0]!, { done: true }));
        const renamed = await as(owner, () => todos.update(items[0]!, { title: 'Buy oat milk' }));
        let refusal: AppError | null = null;
        try {
            await model.undo(ticked.change);
        } catch (error) {
            refusal = error as AppError;
        }
        expect(refusal).toMatchObject({ key: 'api.change.changedSince', statusCode: 409, params: { title: 'Buy oat milk' } });
        expect((refusal!.data as { later: ChangeSummary }).later).toMatchObject({ id: renamed.change, by: 'owner', undoable: true });
        await as(owner, () => model.undo(renamed.change));
        await as(owner, () => model.undo(ticked.change));
        expect(await todos.get(items[0]!)).toMatchObject({ title: 'Buy milk', done: false });
    });

    it('refuses the server’s changes and what keeps no history; 404 for no such change', async () => {
        await changesBy({ by: 'system' }, () => todos.createList({ name: 'Server' }));
        expect(await key(model.undo((await db.change.list({ limit: 1 }))[0]!.id))).toBe('api.change.notUndoable');
        await as(owner, () => db.assistant.lastConversation.set(5));
        expect(await key(model.undo((await db.change.list({ limit: 1 }))[0]!.id))).toBe('api.change.notUndoable');
        expect(await key(model.undo(42))).toBe('api.change.notFound');
    });

    it('"undo" means the latest by you or Jarvis, passing over the server’s and the messages; twice goes two back', async () => {
        const { items } = await groceries('Milk', 'Eggs');
        await as(owner, () => todos.update(items[0]!, { done: true }));
        await as(jarvis(9), () => todos.update(items[1]!, { done: true }));
        await changesBy({ by: 'system' }, () => todos.createList({ name: 'By the server' }));
        await as(owner, () => db.assistant.conversation.insertOne(conversation(100)));
        await as(owner, () => db.assistant.conversation.appendMessages(100, [message(102, 'user', 'undo that')]));

        const first = await as(owner, () => model.undoLatest());
        expect(first.result.line).toMatchObject({ undo: 'undid', verb: 'ticked', title: 'Eggs' });
        const second = await as(owner, () => model.undoLatest());
        expect(second.result.line).toMatchObject({ undo: 'undid', verb: 'ticked', title: 'Milk' });
        expect((await todos.lists()).lists.map((list) => list.name).sort()).toEqual(['By the server', 'Groceries']);
        // The conversation's change is still undone by name.
        const messages = (await model.list({ collection: 'assistant.message', limit: 5 })).changes[0]!;
        expect(messages.undoable).toBe(true);
    });

    it('in a conversation, "undo that" is its own latest change, then the latest anywhere', async () => {
        const { list, items } = await groceries('Milk', 'Eggs');
        await as(jarvis(7), () => todos.update(items[0]!, { done: true }));
        await as(owner, () => todos.updateList(list, { name: 'Shop' }));
        const inConversation = await as(jarvis(7), () => model.undoLatest({ conversationId: 7 }));
        expect(inConversation.result.line).toMatchObject({ undo: 'undid', verb: 'ticked', title: 'Milk' });
        const elsewhere = await as(jarvis(8), () => model.undoLatest({ conversationId: 8 }));
        expect(elsewhere.result.line).toMatchObject({ undo: 'undid', noun: 'todoList', title: 'Shop' });
        // With a record (the screen's selection): the latest change to it.
        await as(owner, () => todos.update(items[1]!, { title: 'Brown eggs' }));
        await as(owner, () => todos.update(items[0]!, { title: 'Oat milk' }));
        const selected = await as(owner, () => model.undoLatest({ record: { collection: 'assistant.todo', id: items[1]! } }));
        expect(selected.result.line).toMatchObject({ verb: 'changed', title: 'Brown eggs' });
    });

    it('"redo" redoes the latest undo, in this conversation first; 404 when there is none', async () => {
        expect(await key(model.redoLatest())).toBe('api.change.nothingToRedo');
        expect(await key(model.undoLatest())).toBe('api.change.nothingToUndo');
        const { items } = await groceries('Milk');
        await as(owner, () => todos.update(items[0]!, { done: true }));
        await as(jarvis(4), () => model.undoLatest({ conversationId: 4 }));
        expect((await todos.get(items[0]!)).done).toBe(false);
        const redo = await as(jarvis(4), () => model.redoLatest(4));
        expect(redo.result.line).toMatchObject({ undo: 'redid', verb: 'ticked' });
        expect((await todos.get(items[0]!)).done).toBe(true);
    });

    it('puts a record back to a version, as a change that is undone like any', async () => {
        const { items } = await groceries('Milk');
        await as(owner, () => todos.update(items[0]!, { title: 'Oat milk' }));
        await as(owner, () => todos.update(items[0]!, { title: 'Soy milk' }));
        const reverted = await as(owner, () => model.revert('assistant.todo', items[0]!, 1));
        expect(reverted.result.line).toMatchObject({ verb: 'changed', title: 'Milk', fields: ['title'] });
        expect((await todos.get(items[0]!)).title).toBe('Milk');
        expect(await key(model.revert('assistant.todo', items[0]!, 1))).toBe('api.change.alreadyThat');
        expect(await key(model.revert('assistant.todo', items[0]!, 99))).toBe('api.change.notFound');
        expect(await key(model.revert('auth.session', 1, 1))).toBe('api.change.notFound');
        await as(owner, () => model.undo(reverted.change));
        expect((await todos.get(items[0]!)).title).toBe('Soy milk');
    });

    it('lists a page at a time, by who and by app, with the cursor of the next', async () => {
        const { items } = await groceries('A', 'B', 'C');
        await changesBy({ by: 'system' }, () => db.assistant.lastConversation.set(1));
        await as(jarvis(), () => todos.update(items[0]!, { done: true }));
        const first = await model.list({ limit: 2, by: ['owner', 'jarvis'] });
        expect(first.changes.map((change) => change.line.title)).toEqual(['A', 'C']);
        const second = await model.list({ limit: 10, by: ['owner', 'jarvis'], before: first.next! });
        expect(second.changes.map((change) => change.line.title)).toEqual(['B', 'A', 'Groceries']);
        expect(second.next).toBeNull();
        expect((await model.list({ limit: 10, app: 'todo', by: ['jarvis'] })).changes).toHaveLength(1);
        expect((await model.list({ limit: 10, app: 'memory' })).changes).toHaveLength(0);
        expect((await model.list({ limit: 10, collection: 'assistant.todo', id: items[0]! })).changes.map((change) => change.line.verb)).toEqual(['ticked', 'added']);
    });

    it('tells the screens of each change, and of an undo as one no model made', async () => {
        const { items } = await groceries('Milk');
        const ticked = await as(owner, () => todos.update(items[0]!, { done: true }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(told.at(-1)).toEqual({ id: ticked.change, collections: ['assistant.todo'], followed: false });
        const undo = await as(owner, () => model.undo(ticked.change));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(told.at(-1)).toEqual({ id: undo.result.id, collections: ['assistant.todo'], followed: true });
    });
});

describe('the database follows an undo it didn’t make', () => {
    it('the conversations’ summaries: a message undone, a conversation deleted and brought back', async () => {
        await as(owner, () => db.assistant.conversation.insertOne(conversation(100)));
        const appended = await as(owner, () => db.assistant.conversation.appendMessages(100, [message(102, 'assistant', 'Sure')]));
        expect((await db.assistant.conversation.findAllSummaries())[0]).toMatchObject({ messageCount: 2 });
        await db.change.undo(appended.change);
        expect((await db.assistant.conversation.findAllSummaries())[0]).toMatchObject({ messageCount: 1, preview: 'Hello there' });
        const deleted = await as(owner, () => db.assistant.conversation.deleteOne(100));
        expect(await db.assistant.conversation.findAllSummaries()).toEqual([]);
        await db.change.undo(deleted.change);
        expect((await db.assistant.conversation.findAllSummaries())[0]).toMatchObject({ _id: 100, messageCount: 1, preview: 'Hello there' });
    });

    it('the texts’ summaries: a text deleted and brought back', async () => {
        await as(owner, () => db.app.reading.insertOne({ _id: 300, title: 'A text', text: 'First line.', createdAt: NOW, updatedAt: NOW }));
        const deleted = await as(owner, () => db.app.reading.deleteOne(300));
        expect(await db.app.reading.findAllSummaries()).toEqual([]);
        await db.change.undo(deleted.change);
        expect((await db.app.reading.findAllSummaries()).map((summary) => summary._id)).toEqual([300]);
    });

    it('the settings model reads them again and tells the parts that changed', async () => {
        const settings = new SettingsModel({ db, logger, mode: 'test', env: {} });
        const heard: unknown[] = [];
        settings.onChange('memory', (value) => void heard.push(value));
        await settings.load();
        const budget = settings.current.memory;
        const set = await as(owner, () => settings.setSection('memory', { ...settings.section('memory'), budget: 1234 }));
        expect(settings.current.memory).toMatchObject({ budget: 1234 });
        heard.length = 0;
        await db.change.undo(set.change);
        expect(settings.current.memory).toEqual(budget);
        expect(heard).toEqual([budget]);
        expect(settings.section('memory')).toBeUndefined();
    });
});

/** A conversation with its first message from the user. */
function conversation(id: Id): Conversation {
    return { _id: id, title: '', pinned: false, createdAt: NOW, updatedAt: NOW, messages: [message(id + 1, 'user', 'Hello there')] };
}

function message(id: Id, role: 'user' | 'assistant', text: string): ConversationMessage {
    return { _id: id, role, text, createdAt: NOW };
}
