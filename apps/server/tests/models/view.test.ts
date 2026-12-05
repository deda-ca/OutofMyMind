import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { A2uiComponent, AgentFunctionResponseMessage, CallAgentFunctionMessage, UpdateDataModelMessage } from '@jarvis/a2ui';

import { Database, changesBy } from '../../src/db/index.ts';
import { ChangeModel } from '../../src/models/change.ts';
import { RecordModel } from '../../src/models/record.ts';
import { ViewModel } from '../../src/models/view.ts';
import type { Id, RecordFieldInput, RecordRow, ViewCreate } from '../../src/types/index.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// Saved views on the server (docs/a2ui.md, Saved views; Order of work, step 6): checked whole on every write, opened
// with their sources (relative dates on a fixed clock, in the machine's time zone), their buttons checked against the
// view as stored and written as the owner with the view in the meta, their problems after a collection changed,
// History's words, undo, and the change events the open view follows.

beforeAll(() => vi.stubEnv('TZ', 'America/Toronto'));
afterAll(() => vi.unstubAllEnvs());

/** Saturday 5 December 2026, 17:04 in Toronto. */
const NOW = new Date('2026-12-05T22:04:00.000Z');
const logger = createLogger({ console: false });

let dir: string;
let db: Database;
let record: RecordModel;
let views: ViewModel;
let changes: ChangeModel;
let told: { id: Id; collections: string[]; followed: boolean }[];

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-view-'));
    db = new Database(path.join(dir, 'db.ledger'), logger);
    await db.connect();
    told = [];
    record = new RecordModel({ logger, db, now: () => NOW, views: (collection) => views.usedBy(collection) });
    views = new ViewModel({ logger, db, record });
    changes = new ChangeModel({ logger, db, onChange: (change) => told.push(change) });
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const MEAL: RecordFieldInput[] = [
    { name: 'at', kind: 'datetime', required: true, default: 'now' },
    { name: 'meal', kind: 'choice', options: ['Morning', 'Lunch', 'Afternoon', 'Evening'] },
    { name: 'food', kind: 'text', required: true },
    { name: 'amount', kind: 'text' },
    { name: 'calories', kind: 'number', unit: 'kcal' },
    { name: 'notes', kind: 'text' }
];

/** The Meals view of docs/a2ui.md, as `view__create` would save it. */
function mealsView(): ViewCreate {
    const components: A2uiComponent[] = [
        { id: 'root', component: 'Column', children: ['today', 'add_card', 'meal_table'] },
        { id: 'today', component: 'Stat', label: 'Today', value: { '@path': '/today' }, unit: 'kcal' },
        { id: 'add_card', component: 'Card', child: 'add_row' },
        { id: 'add_row', component: 'Row', align: 'end', children: ['food', 'calories', 'meal', 'add'] },
        { id: 'food', component: 'TextField', label: 'Food or drink', value: { '@path': '/draft/food' }, weight: 3 },
        { id: 'calories', component: 'TextField', label: 'kcal', variant: 'number', value: { '@path': '/draft/calories' }, weight: 1 },
        {
            id: 'meal',
            component: 'ChoicePicker',
            label: 'Meal',
            displayStyle: 'chips',
            options: [
                { label: 'Lunch', value: 'Lunch' },
                { label: 'Evening', value: 'Evening' }
            ],
            value: { '@path': '/draft/meal' }
        },
        {
            id: 'add',
            component: 'Button',
            variant: 'primary',
            child: 'add_label',
            action: {
                functionCall: {
                    '@call': 'addRecord',
                    args: {
                        collection: 'user.meal',
                        record: { food: { '@path': '/draft/food' }, calories: { '@path': '/draft/calories' }, meal: { '@path': '/draft/meal' } },
                        clear: '/draft'
                    }
                }
            }
        },
        { id: 'add_label', component: 'Text', text: 'Add' },
        {
            id: 'meal_table',
            component: 'Table',
            rows: { '@path': '/meals' },
            groupBy: { field: 'at', by: 'day' },
            columns: [
                { field: 'at', label: 'Time', format: 'time' },
                { field: 'food', label: 'Food or drink' },
                { field: 'calories', label: 'kcal', format: 'number', total: 'sum' }
            ],
            rowActions: [{ icon: 'delete', label: 'Delete', action: { functionCall: { '@call': 'deleteRecord', args: { collection: 'user.meal', id: { '@path': '_id' } } } } }]
        }
    ];
    return {
        name: 'Meals',
        icon: '🍽️',
        description: 'What was eaten, by day, with each day’s calories; a form to add one.',
        collections: ['user.meal'],
        sources: {
            meals: { collection: 'user.meal', where: { at: { after: '-30d' } }, sort: ['at', 'desc'], limit: 1000 },
            today: { collection: 'user.meal', where: { at: { on: 'today' } }, sum: 'calories' }
        },
        dataModel: { draft: { food: '', calories: null, meal: [] } },
        components
    };
}

/** The meal collection, a weight one beside it, and four meals: two today, one yesterday, one 40 days ago. */
async function setUp(): Promise<{ id: Id; meals: RecordRow[] }> {
    await record.createCollection({ name: 'meal', description: 'What was eaten.', fields: MEAL, noun: ['meal', 'meals'], title: 'food' });
    await record.createCollection({ name: 'weight', description: 'A weighing.', fields: [{ name: 'weight', kind: 'number', required: true }] });
    const meals = await record.add('meal', [
        { at: '2026-12-05T12:22', food: 'Turkey sandwich', calories: 385, meal: 'Lunch' },
        { at: '2026-12-05T12:23', food: 'Coffee', calories: 23, meal: 'Lunch' },
        { at: '2026-12-04T19:00', food: 'Pasta', calories: 600, meal: 'Evening' },
        { at: '2026-10-26T19:00', food: 'Soup', calories: 200, meal: 'Evening' }
    ]);
    const id = await changesBy({ by: 'jarvis', conversationId: 7 }, () => views.create(mealsView()));
    return { id, meals };
}

/** A view's button, as the renderer sends it. */
function call(id: Id, name: string, args: Record<string, unknown>, surfaceId = `view_${id}`): CallAgentFunctionMessage {
    return { version: '1.0', callAgentFunction: { surfaceId, functionCallId: 'c1', callFunction: { '@call': name, catalogId: 'jarvis:catalog/1', args } } };
}

/** Clicks a view's button as the owner; its answer, and the change it made, if any. */
async function click(id: Id, name: string, args: Record<string, unknown>, surfaceId?: string) {
    const made: number[] = [];
    const answer = await changesBy({ by: 'owner' }, () => views.call(id, call(id, name, args, surfaceId)), made);
    const response = (answer.messages[0] as AgentFunctionResponseMessage).agentFunctionResponse;
    const updates = answer.messages.slice(1).map((message) => (message as UpdateDataModelMessage).updateDataModel);
    return { response, updates, made };
}

const refusal = async (promise: Promise<unknown>): Promise<{ key: string; issues: string[] }> => {
    try {
        await promise;
    } catch (error) {
        if (error instanceof AppError) return { key: error.key, issues: (error.issues ?? []).map((item) => item.message) };
        throw error;
    }
    throw new Error('Not refused.');
};

describe('opening a view', () => {
    it('fills its data from the sources: rows and a figure, relative dates on the clock, the draft kept', async () => {
        const { id } = await setUp();
        const open = await views.open(id);
        expect(open.problems).toEqual([]);
        const surface = open.messages[0].createSurface;
        expect(surface).toMatchObject({ surfaceId: `view_${id}`, catalogId: 'jarvis:catalog/1' });
        expect(surface.components.map((component) => component.id)).toContain('meal_table');
        // -30d leaves out the soup of 40 days ago; newest first.
        expect((surface.dataModel.meals as RecordRow[]).map((row) => row.food)).toEqual(['Coffee', 'Turkey sandwich', 'Pasta']);
        expect((surface.dataModel.meals as RecordRow[])[0]!.at).toBe('2026-12-05T17:23:00.000Z');
        // "today" is Saturday 5 December in Toronto: the sandwich and the coffee.
        expect(surface.dataModel.today).toBe(408);
        expect(surface.dataModel.draft).toEqual({ food: '', calories: null, meal: [] });
        expect(open.totals).toEqual({ meals: 3 });
    });

    it('is listed with what it uses, and Records says the collection is used by it', async () => {
        const { id } = await setUp();
        expect((await views.list()).views).toMatchObject([{ _id: id, name: 'Meals', collections: ['user.meal'], problems: [] }]);
        expect((await record.collection('user.meal')).views).toEqual([{ id, name: 'Meals' }]);
        expect((await record.collection('user.weight')).views).toEqual([]);
        expect((await record.planChange('meal', { description: 'Meals and drinks.' })).usedBy.views).toEqual([{ id, name: 'Meals' }]);
    });
});

describe('its buttons', () => {
    it('add a record as the owner, named for the view, and answer with the sources that changed', async () => {
        const { id } = await setUp();
        const { response, updates, made } = await click(id, 'addRecord', { collection: 'user.meal', record: { food: 'Apple', calories: '95', meal: ['Evening'] }, clear: '/draft' });
        expect(response.error).toBeUndefined();
        const value = response.value as { _id: number; change: number };
        expect(value.change).toBe(made.at(-1));
        expect((await record.get('meal', [value._id]))[0]).toMatchObject({ food: 'Apple', calories: 95, meal: 'Evening', at: NOW.toISOString() });
        expect(updates.map((update) => update.path)).toEqual(['/meals', '/today']);
        expect(updates[1]!.value).toBe(503);
        expect(updates.every((update) => update.surfaceId === `view_${id}`)).toBe(true);

        const change = (await db.change.findOne(value.change))!;
        expect(change.meta).toMatchObject({ by: 'owner', action: 'view.addRecord', viewId: id });
        const summary = await changes.summary(change);
        expect(summary).toMatchObject({ by: 'owner', via: { view: id, name: 'Meals' }, line: { verb: 'added', nounText: ['meal', 'meals'], title: 'Apple' } });
        expect(changes.sentence(summary)).toMatch(/^The user added the meal "Apple" \(Meals\), /);
    });

    it('change a record, "" emptying a field, and delete one', async () => {
        const { id, meals } = await setUp();
        const changed = await click(id, 'changeRecord', { collection: 'user.meal', id: meals[0]!._id, fields: { calories: '', food: 'Club sandwich' } });
        expect(changed.response.error).toBeUndefined();
        expect((await record.get('meal', [meals[0]!._id]))[0]).not.toHaveProperty('calories');
        expect((await db.change.findOne(changed.made[0]!))!.meta).toMatchObject({ action: 'view.changeRecord', viewId: id });

        const deleted = await click(id, 'deleteRecord', { collection: 'user.meal', id: String(meals[1]!._id) });
        expect(deleted.response.value).toEqual({ change: deleted.made[0] });
        expect(await record.get('meal', [meals[1]!._id])).toEqual([]);
        expect(deleted.updates.find((update) => update.path === '/today')!.value).toBeNull();
    });

    it('are refused for another collection, whatever the call says', async () => {
        const { id } = await setUp();
        for (const collection of ['user.weight', 'assistant.todo', 'auth.user']) {
            const { response, updates, made } = await click(id, 'addRecord', { collection, record: { weight: 80 } });
            expect(response).toEqual({
                functionCallId: 'c1',
                error: { code: 'api.view.collectionNotAllowed', message: expect.stringMatching(/only change this view's own collections \(user\.meal\)/) }
            });
            expect(updates).toEqual([]);
            expect(made).toEqual([]);
        }
        expect((await record.collection('user.weight')).count).toBe(0);
    });

    it('are refused for a record that fails its schema, in the schema’s words', async () => {
        const { id, meals } = await setUp();
        const added = await click(id, 'addRecord', { collection: 'user.meal', record: { calories: 'many', meal: ['Brunch'] } });
        expect(added.response.error!.code).toBe('api.view.recordInvalid');
        expect(added.response.error!.message).toMatch(/food is required/);
        expect(added.response.error!.message).toMatch(/calories must be a number/);
        expect(added.made).toEqual([]);
        expect((await click(id, 'deleteRecord', { collection: 'user.meal', id: 999 })).response.error!.code).toBe('api.view.recordNotFound');
        expect((await click(id, 'changeRecord', { collection: 'user.meal', id: meals[0]!._id, fields: { meal: 'Brunch' } })).response.error!.code).toBe('api.view.recordInvalid');
    });

    it('are refused for an unknown function, bad arguments, or another surface', async () => {
        const { id } = await setUp();
        expect((await click(id, 'openUrl', { url: 'https://example.com' })).response.error!.code).toBe('api.view.unknownFunction');
        expect((await click(id, 'addRecord', { collection: 'user.meal', record: { food: { '@path': '/draft/food' } } })).response.error!.code).toBe('api.view.argsInvalid');
        expect((await click(id, 'deleteRecord', { collection: 'user.meal', id: 1 }, 'view_1')).response.error!.code).toBe('api.view.wrongSurface');
        expect((await refusal(views.call(12345, call(12345, 'deleteRecord', {})))).key).toBe('api.view.notFound');
    });

    it('make a change undone like any, and the change events name the collection', async () => {
        const { id } = await setUp();
        told.length = 0;
        const { response } = await click(id, 'addRecord', { collection: 'user.meal', record: { food: 'Apple' } });
        await new Promise((resolve) => setTimeout(resolve, 10));
        const { change, _id } = response.value as { change: number; _id: number };
        expect(told).toContainEqual({ id: change, collections: ['user.meal'], followed: false });
        await changes.undo(change);
        expect(await record.get('meal', [_id])).toEqual([]);
    });
});

describe('writing a view', () => {
    it('is checked whole: fields the collection lacks, functions on other collections, a source that doesn’t fit', async () => {
        await setUp();
        const view = mealsView();
        const table = view.components.find((component) => component.id === 'meal_table')!;
        (table.columns as { field: string }[])[2]!.field = 'protien';
        view.sources!.today = { collection: 'user.meal', where: { food: { gt: 3 } }, sum: 'calories' };
        view.collections = ['user.weight'];
        const { key, issues } = await refusal(views.create({ ...view, name: 'Meals 2' }));
        expect(key).toBe('api.view.invalid');
        expect(issues).toContain("components/9 (Table 'meal_table'): protien isn't a field of user.meal (fields: at, meal, food, amount, calories, notes).");
        expect(issues.some((text) => /^sources\/today: where\.food: gt is for numbers/.test(text) || /^sources\/today: .*food/.test(text))).toBe(true);
        expect(issues.some((text) => /addRecord can only change this view’s own collections \(user\.weight\), not user\.meal/.test(text))).toBe(true);
    });

    it('refuses a name taken without case, a missing collection, and a source named as a data key', async () => {
        await setUp();
        expect((await refusal(views.create({ ...mealsView(), name: 'meals' }))).key).toBe('api.view.nameTaken');
        const gone = await refusal(views.create({ ...mealsView(), name: 'Other', collections: ['user.meal', 'user.nope'] }));
        expect(gone.issues).toContain('collections/1: there is no collection user.nope (renamed or deleted since?).');
        const clash = await refusal(views.create({ ...mealsView(), name: 'Other', dataModel: { meals: [] } }));
        expect(clash.issues[0]).toMatch(/^sources\/meals: the data model has a key "meals" already/);
    });

    it('keeps to the size limits', async () => {
        await setUp();
        const base = mealsView();
        const many = (count: number): A2uiComponent[] => [
            { id: 'root', component: 'Column', children: Array.from({ length: count - 1 }, (_, i) => `t${i}`) },
            ...Array.from({ length: count - 1 }, (_, i) => ({ id: `t${i}`, component: 'Text', text: 'x' }))
        ];
        expect(await views.create({ ...base, name: 'Big', components: many(300), sources: {}, collections: [] })).toBeGreaterThan(0);
        await expect(views.create({ ...base, name: 'Bigger', components: many(301) })).rejects.toThrow(/300/);
        const sources = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`s${i}`, { collection: 'user.meal' }]));
        await expect(views.create({ ...base, name: 'Sources', sources })).rejects.toThrow(/at most 8 sources/);
        await expect(views.create({ ...base, name: 'Collections', collections: ['user.a', 'user.b', 'user.c', 'user.d', 'user.e', 'user.f'] })).rejects.toThrow();
        const data = await refusal(views.create({ ...base, name: 'Data', dataModel: { draft: {}, big: 'x'.repeat(300 * 1024) } }));
        expect(data.issues.join(' ')).toMatch(/data model is too large/);
        await expect(views.create({ ...base, name: 'x'.repeat(61) })).rejects.toThrow();
    });

    it('a rename is a version: undone, and History names the view', async () => {
        const { id } = await setUp();
        const made: number[] = [];
        await changesBy({ by: 'owner' }, () => views.update(id, { name: 'Food log', icon: '🥗' }), made);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(told.at(-1)).toEqual({ id: made[0], collections: ['assistant.view'], followed: false });
        const summary = (await changes.list({ limit: 1 })).changes[0]!;
        expect(summary).toMatchObject({ id: made[0], by: 'owner', app: 'view', line: { verb: 'changed', noun: 'view', title: 'Food log', fields: ['icon', 'name'] } });
        expect(changes.sentence(summary)).toMatch(/^The user changed the view "Food log" \(icon, name\)/);
        await changes.undo(made[0]!);
        expect(await views.get(id)).toMatchObject({ name: 'Meals', icon: '🍽️' });
        await views.update(id, { name: 'MEALS' }); // its own name, in other case
    });

    it('a delete is undone too, and History still names the view a button wrote from', async () => {
        const { id } = await setUp();
        const { response } = await click(id, 'addRecord', { collection: 'user.meal', record: { food: 'Pear' } });
        const made: number[] = [];
        await changesBy({ by: 'owner' }, () => views.delete(id), made);
        expect((await refusal(views.get(id))).key).toBe('api.view.notFound');
        const summary = await changes.summary((await db.change.findOne((response.value as { change: number }).change))!);
        expect(summary.via).toEqual({ view: id, name: 'Meals' });
        await changes.undo(made[0]!);
        expect((await views.get(id)).name).toBe('Meals');
    });
});

describe('problems', () => {
    it('after a field is renamed: the source, the table and the button say so, and it still opens', async () => {
        const { id } = await setUp();
        await record.changeCollection('meal', { renameFields: [['calories', 'kcal']] });
        const open = await views.open(id);
        const messages = open.problems.map((problem) => problem.message);
        expect(open.problems.find((problem) => problem.at === 'sources/today')).toMatchObject({ kind: 'sourceInvalid', collection: 'user.meal' });
        expect(open.problems).toContainEqual({
            kind: 'fieldMissing',
            collection: 'user.meal',
            field: 'calories',
            at: "components/9 (Table 'meal_table')",
            message: "components/9 (Table 'meal_table'): calories isn't a field of user.meal (fields: at, meal, food, amount, kcal, notes)."
        });
        expect(messages.some((text) => text.startsWith("components/7 (Button 'add'): calories isn't a field"))).toBe(true);
        // What still works is drawn: the rows are there, the day's figure is empty.
        expect((open.messages[0].createSurface.dataModel.meals as RecordRow[]).length).toBe(3);
        expect(open.messages[0].createSurface.dataModel.today).toBeNull();
        expect((await views.list()).views[0]!.problems.length).toBe(open.problems.length);
        // Its words can still change.
        await views.update(id, { description: 'Meals.' });
    });

    it('after a collection is renamed: every place that names it', async () => {
        const { id } = await setUp();
        await record.changeCollection('meal', { rename: 'food' });
        const open = await views.open(id);
        expect(open.problems.filter((problem) => problem.kind === 'collectionMissing').map((problem) => problem.at)).toEqual([
            'collections/0',
            'sources/meals',
            'sources/today',
            "components/7 (Button 'add')",
            "components/9 (Table 'meal_table')"
        ]);
        expect(open.messages[0].createSurface.dataModel.meals).toEqual([]);
        expect((await record.collection('user.food')).views).toEqual([]);
    });

    it('a template over a source names its relative fields', async () => {
        await setUp();
        const id = await views.create({
            name: 'Cards',
            collections: [],
            sources: { meals: { collection: 'user.meal' } },
            components: [
                { id: 'root', component: 'List', children: { componentId: 'meal_card', path: '/meals' } },
                { id: 'meal_card', component: 'Card', child: 'meal_text' },
                { id: 'meal_text', component: 'Text', text: { '@call': 'formatString', args: { value: '${food}: ${calories} kcal' } } }
            ]
        });
        await record.changeCollection('meal', { renameFields: [['food', 'item']] });
        expect((await views.detail(id)).problems.map((problem) => problem.message)).toEqual([
            "components/2 (Text 'meal_text'): food isn't a field of user.meal (fields: at, meal, item, amount, calories, notes)."
        ]);
    });
});
