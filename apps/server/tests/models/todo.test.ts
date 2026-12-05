import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../../src/db/index.ts';
import { TodoModel } from '../../src/models/todo.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// To-do lists (docs/todos.md): lists and headings, to-dos, their order, the master built from the lists, and a v1 file
// brought over. The clock is fixed at Wednesday 2 December 2026, 10:00.

const NOW = new Date(2026, 11, 2, 10, 0);
let dir: string;
let db: Database;
let model: TodoModel;
let changes: number;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-todo-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    changes = 0;
    model = new TodoModel({ logger: createLogger({ console: false }), db, now: () => NOW, onChange: () => changes++ });
    model.start();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const key = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? error.key : String(error);
    }
    return null;
};

const screen = { kind: 'screen' } as const;

describe('lists and headings', () => {
    it('makes lists with unique names, and headings when first used', async () => {
        const home = await model.createList({ name: 'Home', icon: '🏠' });
        expect(await key(model.createList({ name: 'home' }))).toBe('api.todo.listTaken');
        const first = await model.ensureHeading(home._id, 'Repairs');
        const again = await model.ensureHeading(home._id, 'repairs');
        expect(first.made).toBe(true);
        expect(again).toMatchObject({ made: false, headingId: first.headingId });
        expect((await model.lists()).lists).toMatchObject([{ name: 'Home', icon: '🏠', inMaster: true, sort: 'due', open: 0, overdue: 0, headings: [{ name: 'Repairs' }] }]);
        expect(changes).toBeGreaterThan(0);
    });

    it('renames, reorders and deletes headings; a deleted heading’s to-dos go to the top', async () => {
        const home = await model.createList({ name: 'Home' });
        const { headingId: repairs } = await model.ensureHeading(home._id, 'Repairs');
        const { headingId: errands } = await model.ensureHeading(home._id, 'Errands');
        const todo = await model.create({ listId: home._id, headingId: repairs, title: 'Fix the tap' }, screen);
        await model.updateList(home._id, { headings: [{ _id: errands, name: 'Errands' }, { _id: repairs, name: 'Fixes' }, { name: 'Garden' }] });
        expect((await model.list(home._id)).list.headings.map((heading) => heading.name)).toEqual(['Errands', 'Fixes', 'Garden']);
        expect(await key(model.updateList(home._id, { headings: [{ name: 'A' }, { name: 'a' }] }))).toBe('api.todo.headingTaken');
        await model.updateList(home._id, { headings: [{ _id: errands, name: 'Errands' }] });
        expect((await model.get(todo._id)).headingId).toBeNull();
    });

    it('deletes a list with its to-dos, and clears done ones', async () => {
        const home = await model.createList({ name: 'Home' });
        const work = await model.createList({ name: 'Work' });
        const a = await model.create({ listId: home._id, title: 'A' }, screen);
        await model.create({ listId: work._id, title: 'B' }, screen);
        await model.update(a._id, { done: true });
        expect(await model.clearDone(home._id)).toBe(1);
        await model.deleteList(work._id);
        expect(await db.assistant.todo.findAll()).toEqual([]);
    });
});

describe('to-dos', () => {
    it('adds one with its fields and who made it', async () => {
        const home = await model.createList({ name: 'Home' });
        const todo = await model.create(
            { listId: home._id, title: 'Call Orkin', notes: '877-819-5061', steps: [{ title: 'Find the contract', done: false }], priority: 'high', due: { day: '2026-12-06', within: 'week' } },
            { kind: 'conversation', id: 7 }
        );
        expect(todo).toMatchObject({ headingId: null, pinned: false, master: 'auto', done: false, doneAt: null, createdBy: { kind: 'conversation', id: 7 }, createdAt: NOW });
        expect(await key(model.create({ listId: home._id, headingId: 123, title: 'x' }, screen))).toBe('api.todo.headingNotFound');
        expect(await key(model.create({ listId: 999, title: 'x' }, screen))).toBe('api.todo.listNotFound');
    });

    it('ticks off and back, unpinning a done one; moves between lists', async () => {
        const home = await model.createList({ name: 'Home' });
        const work = await model.createList({ name: 'Work' });
        const { headingId } = await model.ensureHeading(home._id, 'Repairs');
        const todo = await model.create({ listId: home._id, headingId, title: 'Tap', pinned: true }, screen);
        expect(await model.update(todo._id, { done: true })).toMatchObject({ done: true, doneAt: NOW, pinned: false });
        expect(await model.update(todo._id, { done: false })).toMatchObject({ done: false, doneAt: null });
        expect(await model.update(todo._id, { listId: work._id })).toMatchObject({ listId: work._id, headingId: null });
        expect(await key(model.update(todo._id, { headingId }))).toBe('api.todo.headingNotFound');
    });

    it('orders a list by its sort, pinned first, done last', async () => {
        const home = await model.createList({ name: 'Home' });
        const soon = await model.create({ listId: home._id, title: 'Soon, low', priority: 'low', due: { day: '2026-12-03', within: 'day' } }, screen);
        const high = await model.create({ listId: home._id, title: 'High, later', priority: 'high', due: { day: '2026-12-20', within: 'day' } }, screen);
        const pinned = await model.create({ listId: home._id, title: 'Pinned', pinned: true }, screen);
        const done = await model.create({ listId: home._id, title: 'Done' }, screen);
        await model.update(done._id, { done: true });
        const ids = async () => (await model.list(home._id)).todos.map((todo) => todo._id);
        expect(await ids()).toEqual([pinned._id, soon._id, high._id, done._id]);
        await model.updateList(home._id, { sort: 'priority' });
        expect(await ids()).toEqual([pinned._id, high._id, soon._id, done._id]);
    });

    it('finds by title words, open ones first', async () => {
        const home = await model.createList({ name: 'Home' });
        const open = await model.create({ listId: home._id, title: 'Call Orkin to book an inspection' }, screen);
        const old = await model.create({ listId: home._id, title: 'Call Orkin' }, screen);
        await model.update(old._id, { done: true });
        expect((await model.find('orkin inspection')).map((todo) => todo._id)).toEqual([open._id]);
        expect((await model.find('orkin')).map((todo) => todo._id)).toEqual([open._id]);
        expect((await model.find('call orkin', { done: true })).map((todo) => todo._id)).toEqual([old._id]);
        expect((await model.findList('hom')).map((list) => list.name)).toEqual(['Home']);
    });
});

describe('the master', () => {
    it('is built from the lists in the master, in parts, and follows a tick anywhere', async () => {
        const home = await model.createList({ name: 'Home', icon: '🏠' });
        const work = await model.createList({ name: 'Work' });
        const { headingId } = await model.ensureHeading(home._id, 'Repairs');
        const tap = await model.create({ listId: home._id, headingId, title: 'Tap', due: { day: '2026-11-30', within: 'day' } }, screen);
        await model.create({ listId: home._id, title: 'Vacuum bag', priority: 'high' }, screen);
        const gst = await model.create({ listId: work._id, title: 'GST', due: { day: '2026-12-31', within: 'month' } }, screen);
        // Kept off the master without being ticked.
        await model.create({ listId: home._id, title: 'Closet', master: 'hide' }, screen);
        const parts = async () => Object.fromEntries((await model.master()).parts.map((part) => [part.part, part.todos.map((todo) => todo.title)]));
        expect(await parts()).toEqual({ pinned: [], overdue: ['Tap'], today: [], week: ['Vacuum bag'], month: ['GST'], later: [] });
        expect((await model.master()).parts[1]!.todos[0]).toMatchObject({ listName: 'Home', listIcon: '🏠', headingName: 'Repairs' });
        // A tick in the list is a tick in the master: it is the same to-do.
        await model.update(tap._id, { done: true });
        // Work left out; GST put back on by itself.
        await model.updateList(work._id, { inMaster: false });
        expect((await parts()).month).toEqual([]);
        await model.update(gst._id, { master: 'show' });
        expect((await parts()).month).toEqual(['GST']);
        expect((await parts()).overdue).toEqual([]);
    });
});

describe('import', () => {
    it('brings a v1 file over as a new list, with its stamps', async () => {
        await model.createList({ name: 'JustWash' });
        const detail = await model.importList({
            markdown: [
                '# To Do - JustWash',
                '## Server',
                '- [ ] Single constructor · added 2026-11-13 09:55 · [P2]',
                '  - { Config, log }',
                '- [x] Old · added 2026-11-01 09:00 · done 2026-11-02 10:00'
            ].join('\n')
        });
        expect(detail.list).toMatchObject({ name: 'JustWash (2)', headings: [{ name: 'Server' }], open: 1 });
        expect(detail.todos.map((todo) => [todo.title, todo.notes, todo.done, todo.createdBy.kind])).toEqual([
            ['Single constructor', '{ Config, log }', false, 'import'],
            ['Old', '', true, 'import']
        ]);
        expect(detail.todos[0]!.createdAt).toEqual(new Date(2026, 10, 13, 9, 55));
        expect(detail.todos[1]!.doneAt).toEqual(new Date(2026, 10, 2, 10, 0));
        expect(await key(model.importList({ markdown: 'nothing here' }))).toBe('api.todo.importEmpty');
    });
});

describe('stages and the Now board (docs/todos.md, Stages and the Now board)', () => {
    it('starts with Doing, Next and Waiting; a to-do moves in, last in its column, and back out', async () => {
        expect(model.stages().map((stage) => stage.name)).toEqual(['Doing', 'Next', 'Waiting']);
        const home = await model.createList({ name: 'Home' });
        const gate = await model.create({ listId: home._id, title: 'Fix the gate' }, screen);
        const bags = await model.create({ listId: home._id, title: 'Order vacuum bags' }, screen);
        await model.update(gate._id, { estimate: 180 });
        expect(await model.moveStage(gate._id, { stage: 'next' })).toMatchObject({ stage: 'next', stageAt: NOW, stageNote: '' });
        await model.moveStage(bags._id, { stage: 'next', note: 'the blue ones' });
        const board = await model.board();
        expect(board.columns.map((column) => [column.stage.id, column.todos.map((todo) => todo.title), column.minutes])).toEqual([
            ['doing', [], 0],
            ['next', ['Fix the gate', 'Order vacuum bags'], 180],
            ['waiting', [], 0]
        ]);
        expect(board.columns[1]!.todos[1]).toMatchObject({ stageNote: 'the blue ones', listName: 'Home', headingName: null });
        // First in the column, then back to the list: the four stage fields cleared.
        await model.moveStage(bags._id, { stage: 'next', index: 0 });
        expect((await model.board()).columns[1]!.todos.map((todo) => todo.title)).toEqual(['Order vacuum bags', 'Fix the gate']);
        expect(await model.moveStage(bags._id, { stage: null })).toMatchObject({ stage: null, stageAt: null, stageNote: '', stageOrder: 0 });
        expect(await key(model.moveStage(gate._id, { stage: 'nope' }))).toBe('api.todo.stageNotFound');
    });

    it('keeps the stage of a to-do ticked off, and leaves it off the board; a done one can’t go in a stage', async () => {
        const home = await model.createList({ name: 'Home' });
        const todo = await model.create({ listId: home._id, title: 'Passport renewal' }, screen);
        await model.update(todo._id, { stage: 'waiting', stageNote: 'on Service Canada' });
        expect(await model.update(todo._id, { done: true })).toMatchObject({ stage: 'waiting', stageNote: 'on Service Canada' });
        expect((await model.board()).columns[2]!.todos).toEqual([]);
        expect(await key(model.moveStage(todo._id, { stage: 'doing' }))).toBe('api.todo.stageDone');
    });

    it('edits the stages: a rename keeps the id, a new one gets an id from its name, a removed one asks first and puts its to-dos back', async () => {
        const home = await model.createList({ name: 'Home' });
        const todo = await model.create({ listId: home._id, title: 'Passport renewal' }, screen);
        await model.moveStage(todo._id, { stage: 'waiting' });
        const stages = await model.setStages({ stages: [{ id: 'doing', name: 'Working on', limit: 3 }, { name: 'Review' }, { id: 'next', name: 'Next' }, { id: 'waiting', name: 'Waiting' }] });
        expect(stages).toEqual([
            { id: 'doing', name: 'Working on', icon: '', limit: 3 },
            { id: 'review', name: 'Review', icon: '' },
            { id: 'next', name: 'Next', icon: '' },
            { id: 'waiting', name: 'Waiting', icon: '' }
        ]);
        expect(await key(model.setStages({ stages: [{ name: 'A' }, { name: 'a' }] }))).toBe('api.todo.stageTaken');
        const without = { stages: stages.filter((stage) => stage.id !== 'waiting').map((stage) => ({ id: stage.id, name: stage.name })) };
        expect(await key(model.setStages(without))).toBe('api.todo.stageInUse');
        expect((await model.get(todo._id)).stage).toBe('waiting');
        await model.setStages({ ...without, confirm: true });
        expect(model.stages().map((stage) => stage.id)).toEqual(['doing', 'review', 'next']);
        expect(await model.get(todo._id)).toMatchObject({ stage: null, stageAt: null });
        expect((await model.stagesView()).stages.map((stage) => stage.count)).toEqual([0, 0, 0]);
    });

    it('finds a stage by its name as lists are found, and treats a stage removed elsewhere as none', () => {
        expect(model.findStage('doing').map((stage) => stage.id)).toEqual(['doing']);
        expect(model.findStage('wait').map((stage) => stage.id)).toEqual(['waiting']);
        expect(model.findStage('n').map((stage) => stage.id)).toEqual(['next']);
        model.applySettings({ stages: [{ id: 'doing', name: 'Doing', icon: '' }] });
        expect(model.stageOf({ stage: 'waiting' })).toBeNull();
        expect(model.stageOf({ stage: 'doing' })).toMatchObject({ name: 'Doing' });
    });
});

describe('dragging (docs/todos.md, Dragging)', () => {
    it('moves a to-do to its place in a heading: the drag breaks the sort’s ties, in place of the oldest first', async () => {
        const home = await model.createList({ name: 'Home' });
        const a = await model.create({ listId: home._id, title: 'A' }, screen);
        await model.create({ listId: home._id, title: 'B' }, screen);
        const c = await model.create({ listId: home._id, title: 'C' }, screen);
        const titles = async () => (await model.list(home._id)).todos.map((todo) => todo.title);
        expect(await titles()).toEqual(['A', 'B', 'C']);
        await model.move(c._id, { index: 0 });
        expect(await titles()).toEqual(['C', 'A', 'B']);
        await model.move(a._id, { index: 2 });
        expect(await titles()).toEqual(['C', 'B', 'A']);
        // The master uses the same order last.
        expect((await model.master()).parts.find((part) => part.part === 'later')!.todos.map((todo) => todo.title)).toEqual(['C', 'B', 'A']);
    });

    it('by priority, a drop among another priority takes theirs; by due date, the due day never changes', async () => {
        const home = await model.createList({ name: 'Home' });
        await model.updateList(home._id, { sort: 'priority' });
        await model.create({ listId: home._id, title: 'High', priority: 'high' }, screen);
        const low = await model.create({ listId: home._id, title: 'Low', priority: 'low' }, screen);
        expect(await model.move(low._id, { index: 0 })).toMatchObject({ priority: 'high' });
        expect((await model.list(home._id)).todos.map((todo) => todo.title)).toEqual(['Low', 'High']);
        await model.updateList(home._id, { sort: 'due' });
        const friday = await model.create({ listId: home._id, title: 'Friday', due: { day: '2026-12-04', within: 'day' } }, screen);
        expect(await model.move(friday._id, { index: 2 })).toMatchObject({ due: { day: '2026-12-04', within: 'day' }, priority: 'normal' });
        expect((await model.list(home._id)).todos[0]!.title).toBe('Friday');
    });

    it('moves to another heading and list, and orders the lists in the panel', async () => {
        const home = await model.createList({ name: 'Home' });
        const work = await model.createList({ name: 'Work' });
        const admin = await model.ensureHeading(work._id, 'Admin');
        const todo = await model.create({ listId: home._id, title: 'GST registration' }, screen);
        expect(await model.move(todo._id, { listId: work._id, headingId: admin.headingId, index: 0 })).toMatchObject({ listId: work._id, headingId: admin.headingId });
        expect(await model.move(todo._id, { headingId: null })).toMatchObject({ listId: work._id, headingId: null });
        expect(await key(model.move(todo._id, { headingId: 999 }))).toBe('api.todo.headingNotFound');
        const garden = await model.createList({ name: 'Garden' });
        await model.moveList(garden._id, 0);
        expect((await model.lists()).lists.map((list) => list.name)).toEqual(['Garden', 'Home', 'Work']);
        await model.moveList(home._id, 2);
        expect((await model.lists()).lists.map((list) => list.name)).toEqual(['Garden', 'Work', 'Home']);
        expect((await model.master()).lists.map((list) => list.name)).toEqual(['Garden', 'Work', 'Home']);
    });
});
