import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../../src/db/index.ts';
import { RecordModel } from '../../src/models/record.ts';
import { RECORD_LIMITS, type RecordFieldInput } from '../../src/types/index.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// RecordModel (docs/records.md): the one way into user.*, its rules and limits, dates as said, its refusals in words.

beforeAll(() => vi.stubEnv('TZ', 'America/Toronto'));
afterAll(() => vi.unstubAllEnvs());

/** Saturday 5 December 2026, 17:04 in Toronto. */
const NOW = new Date('2026-12-05T22:04:00.000Z');
const logger = createLogger({ console: false });

let dir: string;
let db: Database;
let model: RecordModel;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-record-'));
    db = new Database(path.join(dir, 'db.ledger'), logger);
    await db.connect();
    model = new RecordModel({ logger, db, now: () => NOW });
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const refusal = async (promise: Promise<unknown>): Promise<{ key: string; params?: unknown; issues: string[]; data?: unknown }> => {
    try {
        await promise;
    } catch (error) {
        if (error instanceof AppError) return { key: error.key, params: error.params, issues: (error.issues ?? []).map((item) => item.message), data: error.data };
        throw error;
    }
    throw new Error('Not refused.');
};

const OIL: RecordFieldInput[] = [
    { name: 'on', kind: 'date', required: true, default: 'today' },
    { name: 'km', kind: 'number', unit: 'km', min: 0 },
    { name: 'cost', kind: 'number', unit: '$' },
    { name: 'place', kind: 'text' }
];

const MEAL: RecordFieldInput[] = [
    { name: 'at', kind: 'datetime', required: true, default: 'now' },
    { name: 'meal', kind: 'choice', options: ['Morning', 'Lunch', 'Snack', 'Evening'] },
    { name: 'food', kind: 'text', required: true },
    { name: 'calories', kind: 'number', unit: 'kcal', min: 0 }
];

describe('collections', () => {
    it('are made with or without user., listed with their fields, noun, title and count', async () => {
        const made = await model.createCollection({ name: 'oilChange', description: 'Oil changes of the car.', fields: OIL, icon: '🛢️' });
        expect(made).toMatchObject({ name: 'user.oilChange', noun: ['oil change', 'oil changes'], title: 'place', icon: '🛢️', count: 0, last: null, views: [], skills: [] });
        expect(made.fields.map((field) => field.name)).toEqual(['on', 'km', 'cost', 'place']);
        await model.createCollection({ name: 'user.meal', description: 'Meals', fields: MEAL, noun: ['meal', 'meals'], title: 'food' });
        expect((await model.collections()).map((item) => item.name)).toEqual(['user.oilChange', 'user.meal']);
        expect(await model.usedBy('user.meal')).toEqual({ views: [], skills: [] });
    });

    it('refuse a bad name, a name taken without case, bad fields, and over the limit', async () => {
        await model.createCollection({ name: 'meal', description: 'Meals', fields: MEAL });
        expect((await refusal(model.createCollection({ name: 'Meal', description: 'x', fields: MEAL }))).key).toBe('api.record.nameInvalid');
        expect(await refusal(model.createCollection({ name: 'user.mEal', description: 'x', fields: MEAL }))).toMatchObject({ key: 'api.record.nameTaken', params: { name: 'user.meal' } });
        const bad = await refusal(model.createCollection({ name: 'x', description: 'x', fields: [{ name: 'size', kind: 'choice' }], title: 'nope' }));
        expect(bad.key).toBe('api.record.fieldsInvalid');
        expect(bad.issues.join(' ')).toMatch(/a choice needs its options/);
        expect(bad.issues.join(' ')).toMatch(/title "nope"/);
        for (let i = 1; i < RECORD_LIMITS.collections; i++) await db.records.create(`user.c${i}`, { schema: { type: 'object' }, info: { description: '' } });
        expect(await refusal(model.createCollection({ name: 'more', description: 'x', fields: OIL }))).toMatchObject({ key: 'api.record.tooMany', params: { limit: 100 } });
    });

    it('a name not found says the closest; nothing outside user.* is reached', async () => {
        await model.createCollection({ name: 'meal', description: 'Meals', fields: MEAL });
        expect(await refusal(model.collection('meals'))).toMatchObject({ key: 'api.record.collectionNotFound', params: { name: 'user.meals' }, data: { closest: 'user.meal' } });
        expect((await refusal(model.find({ collection: 'assistant.todo' }, 'tool'))).key).toBe('api.record.collectionNotFound');
        expect((await refusal(model.add('../auth.user', [{}]))).key).toBe('api.record.collectionNotFound');
    });
});

describe('records', () => {
    it('are added with defaults and dates as said, in one change, and found with a figure', async () => {
        await model.createCollection({ name: 'oilChange', description: 'Oil changes', fields: OIL });
        const added = await model.add('oilChange', [
            { on: 'yesterday', km: '84,200', cost: 79, place: 'Jiffy' },
            { km: 85000, cost: 81.5 }
        ]);
        expect(added).toEqual([
            { _id: expect.any(Number), on: '2026-12-04', km: 84200, cost: 79, place: 'Jiffy' },
            { _id: expect.any(Number), on: '2026-12-05', km: 85000, cost: 81.5 }
        ]);
        expect((await model.find({ collection: 'oilChange', where: { on: { after: 'startOfYear' } }, sum: 'cost' }, 'tool')).result).toEqual({ kind: 'figure', value: 160.5, count: 2 });
        const rows = (await model.find({ collection: 'user.oilChange' }, 'tool')).result;
        expect(rows).toMatchObject({ kind: 'rows', total: 2, rows: [{ on: '2026-12-05' }, { on: '2026-12-04' }] });
        expect((await model.collection('oilChange')).last).toBeTruthy();
    });

    it('a meal "now" and "yesterday 7pm" in the owner time zone', async () => {
        await model.createCollection({ name: 'meal', description: 'Meals', fields: MEAL });
        const [now, before] = await model.add('meal', [{ food: 'Apple' }, { food: 'Soup', at: 'yesterday 7pm', meal: ['evening'] }]);
        expect(now!.at).toBe(NOW.toISOString());
        expect(before).toMatchObject({ at: '2026-12-05T00:00:00.000Z', meal: 'Evening' });
    });

    it('refuses what the fields refuse, in words, each record named; nothing written', async () => {
        await model.createCollection({ name: 'meal', description: 'Meals', fields: MEAL });
        const refused = await refusal(model.add('meal', [{ food: 'Apple', calories: 'about 95' }, { calroies: 5 }]));
        expect(refused.key).toBe('api.record.invalid');
        expect(refused.issues).toEqual([
            "user.meal record 1: calories must be a number (got 'about 95')",
            "user.meal record 2: has no field 'calroies' (fields: at, meal, food, calories)",
            'user.meal record 2: food is required'
        ]);
        expect((await model.collection('meal')).count).toBe(0);
        expect((await refusal(model.find({ collection: 'meal', where: { food: { gt: 3 } } }, 'tool'))).key).toBe('api.record.queryInvalid');
    });

    it('are changed (null takes a field off) and deleted; an id not there is refused', async () => {
        await model.createCollection({ name: 'meal', description: 'Meals', fields: MEAL });
        const [apple] = await model.add('meal', [{ food: 'Apple', calories: 95 }]);
        expect(await model.change('meal', [{ id: apple!._id, fields: { calories: null, meal: 'lunch' } }])).toEqual([{ _id: apple!._id, at: NOW.toISOString(), meal: 'Lunch', food: 'Apple' }]);
        expect(await refusal(model.change('meal', [{ id: 42, fields: { food: 'x' } }]))).toMatchObject({ key: 'api.record.notFound', params: { id: 42 } });
        expect((await refusal(model.change('meal', [{ id: apple!._id, fields: { food: null } }]))).issues).toEqual([`user.meal ${apple!._id}: food is required`]);
        expect((await refusal(model.delete('meal', [apple!._id, 42]))).key).toBe('api.record.notFound');
        expect(await model.delete('meal', [apple!._id])).toHaveLength(1);
        expect((await model.collection('meal')).count).toBe(0);
    });

    it('a record over 32 KB is refused', async () => {
        await model.createCollection({
            name: 'note',
            description: 'Notes',
            fields: [
                { name: 'a', kind: 'text', max: 20000 },
                { name: 'b', kind: 'text', max: 20000 }
            ]
        });
        expect((await refusal(model.add('note', [{ a: 'x'.repeat(20000), b: 'y'.repeat(20000) }]))).issues[0]).toMatch(/over 32 KB/);
    });
});

describe("a collection's fields changed", () => {
    it('words alone: no fields change, the version kept', async () => {
        await model.createCollection({ name: 'oilChange', description: 'Oil changes', fields: OIL });
        const plan = await model.changeCollection('oilChange', { description: 'The car', change: [{ name: 'cost', unit: 'CAD', description: 'With tax' }] });
        expect(plan).toMatchObject({ fieldsChange: false, done: ['changed cost: its description, unit CAD', 'its description'] });
        expect(db.records.collection('user.oilChange')).toMatchObject({ version: 1, info: { description: 'The car' } });
        expect((await model.collection('oilChange')).fields.find((field) => field.name === 'cost')).toMatchObject({ unit: 'CAD', description: 'With tax' });
    });

    it('renamed, dropped, added with fill, in one change; the records carried', async () => {
        await model.createCollection({ name: 'oilChange', description: 'Oil changes', fields: OIL });
        await model.add('oilChange', [{ km: 1, place: 'Jiffy' }]);
        const planned = await model.planChange('oilChange', { renameFields: [['km', 'odometer']], drop: ['place'], add: [{ name: 'shop', kind: 'text', required: true, fill: 'Unknown' }] });
        expect(planned).toMatchObject({ fieldsChange: true, records: 1, done: ['renamed km to odometer', 'dropped place', 'added shop (Unknown in the records already there)'] });
        expect(db.records.collection('user.oilChange')!.version).toBe(1); // planned, not written
        await model.changeCollection('oilChange', { renameFields: [['km', 'odometer']], drop: ['place'], add: [{ name: 'shop', kind: 'text', required: true, fill: 'Unknown' }] });
        expect((await model.find({ collection: 'oilChange' }, 'tool')).result).toMatchObject({ rows: [{ on: '2026-12-05', odometer: 1, shop: 'Unknown' }] });
        expect((await model.collection('oilChange')).title).toBe('shop'); // place, the title, was dropped
    });

    it('refuses a required field without fill, an option removed that records hold, and a kind changed, in words', async () => {
        await model.createCollection({ name: 'meal', description: 'Meals', fields: MEAL });
        await model.add('meal', [
            { food: 'Chips', meal: 'Snack' },
            { food: 'Nuts', meal: 'Snack' }
        ]);
        const required = await refusal(model.planChange('meal', { add: [{ name: 'place', kind: 'text', required: true }] }));
        expect(required).toMatchObject({ key: 'api.record.changeRefused', params: { records: 1 } });
        expect(required.issues[0]).toMatch(/^2 records \(\d+, \d+\) have no place: give fill/);
        const option = await refusal(model.planChange('meal', { change: [{ name: 'meal', options: ['Morning', 'Lunch', 'Evening'] }] }));
        expect(option.issues[0]).toMatch(/2 records .* have meal "Snack", which must be one of Morning, Lunch, Evening: change them first/);
        expect((await refusal(model.planChange('meal', { change: [{ name: 'calories', kind: 'text' }] }))).issues[0]).toMatch(/kind isn't changed/);
        expect((await refusal(model.planChange('meal', { drop: ['nope'] }))).issues[0]).toMatch(/has no field 'nope'/);
    });

    it('a rename alone, in a call of its own; to a name taken refused', async () => {
        await model.createCollection({ name: 'car', description: 'Car', fields: OIL });
        await model.createCollection({ name: 'meal', description: 'Meals', fields: MEAL });
        expect((await refusal(model.planChange('car', { rename: 'oilChange', description: 'x' }))).key).toBe('api.record.changeRefused');
        expect((await refusal(model.planChange('car', { rename: 'Meal' }))).key).toBe('api.record.nameInvalid');
        expect((await refusal(model.planChange('car', { rename: 'user.meal' }))).key).toBe('api.record.nameTaken');
        await model.changeCollection('car', { rename: 'oilChange' });
        expect((await model.collections()).map((item) => item.name)).toEqual(['user.oilChange', 'user.meal']);
    });

    it('deleted, and purged only with its name typed', async () => {
        await model.createCollection({ name: 'meal', description: 'Meals', fields: MEAL });
        await model.add('meal', [{ food: 'Apple' }]);
        expect(await model.deleteCollection('meal')).toBe(1);
        await model.createCollection({ name: 'test', description: 'Test', fields: MEAL });
        expect((await refusal(model.purgeCollection('test', 'test'))).key).toBe('api.record.purgeConfirm');
        await model.purgeCollection('test', 'user.test');
        expect(await model.collections()).toEqual([]);
    });
});
