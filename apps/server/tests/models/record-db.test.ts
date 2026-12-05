import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COLLECTIONS } from '../../src/db/collections.ts';
import { Database, changesBy, type ChangeAuthor } from '../../src/db/index.ts';
import { ChangeModel } from '../../src/models/change.ts';
import { fieldsToStored, normalizeField } from '../../src/models/record-fields.ts';
import type { Id, RecordFieldInput } from '../../src/types/index.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// Records' data (docs/records.md, step 3): db.records reaches only user.* collections, each write one change with who
// made it; History names their records by the collection's own words; undo follows the ledger's rules for collections.

const logger = createLogger({ console: false });
const owner: ChangeAuthor = { by: 'owner' };

let dir: string;
let file: string;
let db: Database;
let model: ChangeModel;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-record-db-'));
    file = path.join(dir, 'db.ledger');
    db = new Database(file, logger);
    await db.connect();
    model = new ChangeModel({ logger, db, onChange: () => {} });
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

async function as<T>(work: () => Promise<T>): Promise<{ result: T; change: Id }> {
    const made: number[] = [];
    const result = await changesBy(owner, work, made);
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

const OIL: RecordFieldInput[] = [
    { name: 'on', kind: 'date', required: true, default: 'today' },
    { name: 'km', kind: 'number', unit: 'km', min: 0 },
    { name: 'place', kind: 'text' }
];

async function oilChanges(): Promise<Id> {
    const stored = fieldsToStored(OIL.map(normalizeField), { description: 'Oil changes', noun: ['oil change', 'oil changes'], title: 'place' });
    return (await as(() => db.records.create('user.oilChange', stored))).change;
}

const line = async (id: Id) => (await model.summary((await db.change.findOne(id))!)).line;

describe('db.records', () => {
    it('no collection the code declares starts with user.', () => {
        for (const declaration of COLLECTIONS) expect(declaration.name.startsWith('user.'), declaration.name).toBe(false);
    });

    it('makes a collection with its words, lists it, and adds, changes and deletes records, each one change', async () => {
        await oilChanges();
        expect(db.records.collections()).toMatchObject([{ name: 'user.oilChange', version: 1, count: 0, info: { description: 'Oil changes', noun: ['oil change', 'oil changes'] } }]);
        const [a, b] = await db.records.insertMany('user.oilChange', [
            { on: '2026-06-01', km: 80000, place: 'Jiffy' },
            { on: '2026-12-05', km: 84200, place: 'Costco' }
        ]);
        expect((await db.records.all('user.oilChange')).map((r) => r.place)).toEqual(['Jiffy', 'Costco']);
        expect(await db.records.lastAdded('user.oilChange')).toBeInstanceOf(Date);
        expect(await db.records.replaceMany('user.oilChange', [{ _id: a!, on: '2026-06-01', km: 80100, place: 'Jiffy' }])).toBe(true);
        expect(await db.records.replaceMany('user.oilChange', [{ _id: 999, on: '2026-06-01' }])).toBe(false);
        expect((await db.records.get('user.oilChange', a!))!.km).toBe(80100);
        expect(await db.records.deleteMany('user.oilChange', [b!, 12345])).toBe(1);
        expect(db.records.collection('user.oilChange')!.count).toBe(1);
        await expect(db.records.insertMany('user.oilChange', [{ km: 'many' }])).rejects.toThrow(); // the ledger checks each
    });

    it('refuses any collection that is not user.*', async () => {
        await expect(db.records.all('assistant.todo')).rejects.toThrow(/user\.\*/);
        await expect(db.records.drop('assistant.todo')).rejects.toThrow(/user\.\*/);
        expect(db.records.collection('assistant.todo')).toBeNull();
    });

    it('changes the fields per step, carrying the records over, in one change that is not undone', async () => {
        await oilChanges();
        await db.records.insertMany('user.oilChange', [{ on: '2026-12-05', km: 84200, place: 'Jiffy' }]);
        const fields = [OIL[0]!, { name: 'odometer', kind: 'number' as const, unit: 'km' }, { name: 'cost', kind: 'number' as const }].map(normalizeField);
        const stored = fieldsToStored(fields, { description: 'Oil changes' });
        const changed = await as(() => db.records.update('user.oilChange', { info: stored.info, schema: { schema: stored.schema, steps: [{ rename: ['km', 'odometer'] }, { drop: 'place' }] } }));
        expect(db.records.collection('user.oilChange')!.version).toBe(2);
        expect(await db.records.all('user.oilChange')).toEqual([{ _id: expect.any(Number), on: '2026-12-05', odometer: 84200 }]);
        expect(await line(changed.change)).toMatchObject({ verb: 'changed', noun: 'collection', title: 'oilChange', fields: ['fields', 'words'] });
        expect(await key(model.undo(changed.change))).toBe('api.change.schemaChange');
    });

    it('renames, deletes and brings back a collection; refuses undoing its making once it holds records', async () => {
        const made = await oilChanges();
        await db.records.insertMany('user.oilChange', [{ on: '2026-12-05', place: 'Jiffy' }]);
        expect(await key(model.undo(made))).toBe('api.change.collectionNotEmpty');

        const renamed = await as(() => db.records.rename('user.oilChange', 'user.car'));
        expect(await line(renamed.change)).toMatchObject({ verb: 'changed', noun: 'collection', title: 'car', fields: ['name'] });
        expect(db.records.collection('user.oilChange')).toBeNull();
        await as(() => model.undo(renamed.change));
        expect(db.records.collection('user.oilChange')).not.toBeNull();

        const dropped = await as(() => db.records.drop('user.oilChange'));
        expect(await line(dropped.change)).toMatchObject({ verb: 'deleted', noun: 'collection', title: 'oilChange', more: [{ noun: 'record', nounText: ['oil change', 'oil changes'], count: 1 }] });
        expect(model.sentence(await model.summary((await db.change.findOne(dropped.change))!))).toMatch(/deleted the collection "oilChange" and 1 oil change/);
        expect(db.records.collections()).toEqual([]);
        await as(() => model.undo(dropped.change));
        expect((await db.records.all('user.oilChange')).map((r) => r.place)).toEqual(['Jiffy']);

        await db.records.create('user.other', fieldsToStored(OIL.map(normalizeField), { description: 'Other' }));
        const gone = await as(() => db.records.drop('user.oilChange'));
        await db.records.rename('user.other', 'user.oilChange');
        expect(await key(model.undo(gone.change))).toBe('api.change.nameTaken');
    });

    it('purges a collection: gone from the bytes, never undone', async () => {
        await oilChanges();
        await db.records.insertMany('user.oilChange', [{ on: '2026-12-05', place: 'Zanzibar Garage' }]);
        await db.records.purge('user.oilChange');
        await db.disconnect();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(fs.readFileSync(file, 'utf8')).not.toContain('Zanzibar Garage');
        db = new Database(file, logger);
        await db.connect();
        expect(db.records.collections()).toEqual([]);
    });
});

describe("History's lines for a user.* collection", () => {
    it('names a record by its noun and title field, undoes an add, and filters by the Records app', async () => {
        await oilChanges();
        const added = await as(() => db.records.insertMany('user.oilChange', [{ on: '2026-12-05', km: 84200, place: 'Jiffy' }]));
        expect(await line(added.change)).toEqual({ verb: 'added', noun: 'record', nounText: ['oil change', 'oil changes'], title: 'Jiffy', fields: [], more: [] });
        expect(model.sentence(await model.summary((await db.change.findOne(added.change))!))).toMatch(/added the oil change "Jiffy"/);
        const both = await as(() =>
            db.records.insertMany('user.oilChange', [
                { on: '2026-12-01', place: 'A' },
                { on: '2026-12-02', place: 'B' }
            ])
        );
        expect((await line(both.change)).more).toEqual([{ noun: 'record', nounText: ['oil change', 'oil changes'], count: 1 }]);
        expect((await model.list({ limit: 10, app: 'record' })).changes.map((c) => c.line.title)).toEqual(['A', 'Jiffy', 'oilChange']);
        expect((await model.list({ limit: 10, app: 'todo' })).changes).toHaveLength(0);
        await as(() => model.undo(added.change));
        expect((await db.records.all('user.oilChange')).map((r) => r.place)).toEqual(['A', 'B']);
    });

    it('a record whose title field is a date reads as the day', async () => {
        const stored = fieldsToStored(
            [{ name: 'on', kind: 'date', required: true }].map((f) => normalizeField(f as RecordFieldInput)),
            { description: 'Sleep' }
        );
        await db.records.create('user.sleep', stored);
        const added = await as(() => db.records.insertMany('user.sleep', [{ on: '2026-12-04' }]));
        expect(await line(added.change)).toMatchObject({ noun: 'record', nounText: ['sleep', 'sleeps'], title: expect.stringMatching(/4 Dec/) });
    });
});
