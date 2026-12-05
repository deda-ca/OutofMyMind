import { describe, expect, it } from 'vitest';

import { MemoryStorage, type ChangeEvent } from '../index.ts';
import { open, owner } from './helpers.ts';

const schema = { type: 'object', properties: { food: { type: 'string' } }, required: ['food'], additionalProperties: false };
const latest = async (db: Awaited<ReturnType<typeof open>>): Promise<number> => (await db.listChanges({ limit: 1 }))[0].id;

describe("a collection's info: the caller's words, never read by the package", () => {
    it('is kept with the collection when made, listed, in its history, and read again at open', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const info = { description: 'What was eaten', noun: ['meal', 'meals'], fields: { at: { default: 'now' } } };
        await db.as(owner).createCollection('user.meal', { schema, info });
        expect(db.listCollections().find((c) => c.name === 'user.meal')).toMatchObject({ kind: 'file', version: 1, info });
        expect((await db.collectionHistory('user.meal')).map((v) => v.record?.info)).toEqual([info]);
        expect((await open(storage)).listCollections().find((c) => c.name === 'user.meal')!.info).toEqual(info);
        await db.compact();
        expect((await open(storage)).listCollections().find((c) => c.name === 'user.meal')!.info).toEqual(info);
        await db.as(owner).createCollection('plain');
        expect(db.listCollections().find((c) => c.name === 'plain')!.info).toBeUndefined();
    });

    it('changed alone is a new version of the record only: its schema version unchanged, no document written, undone like any', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).createCollection('user.meal', { schema, info: { description: 'Meals' } });
        await db
            .as(owner)
            .collection('user.meal')
            .insertMany([{ food: 'Apple' }, { food: 'Pear' }]);
        const size = storage.size();
        await db.as(owner).updateCollection('user.meal', { info: { description: 'What was eaten' } });
        expect(storage.size() - size).toBeLessThan(600); // the collection's record and the change, no document
        const change = (await db.listChanges({ limit: 1 }))[0];
        expect(change.records.map((r) => r.collection)).toEqual(['system.collection']);
        expect(db.listCollections().find((c) => c.name === 'user.meal')).toMatchObject({ version: 1, info: { description: 'What was eaten' } });
        await db.as(owner).undo(change.id);
        expect(db.listCollections().find((c) => c.name === 'user.meal')!.info).toEqual({ description: 'Meals' });
        expect(await db.collection('user.meal').count()).toBe(2);
    });

    it('goes with a schema change, and is removed with null', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('user.meal', { schema, info: { description: 'Meals' } });
        await db.as(owner).updateCollection('user.meal', {
            schema: { ...schema, properties: { ...schema.properties, calories: { type: 'number' } } },
            info: { description: 'Meals', fields: { calories: { unit: 'kcal' } } }
        });
        expect(db.listCollections().find((c) => c.name === 'user.meal')).toMatchObject({ version: 2, info: { fields: { calories: { unit: 'kcal' } } } });
        await db.as(owner).updateCollection('user.meal', { info: null });
        expect(db.listCollections().find((c) => c.name === 'user.meal')!.info).toBeUndefined();
    });

    it('stays through a rename', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('user.car', { schema, info: { description: 'Oil changes' } });
        await db.as(owner).renameCollection('user.car', 'user.oilChange');
        expect(db.listCollections().find((c) => c.name === 'user.oilChange')!.info).toEqual({ description: 'Oil changes' });
    });

    it('is refused when it is not a plain object', async () => {
        const db = await open(new MemoryStorage());
        await expect(db.as(owner).createCollection('user.x', { info: ['a'] as never })).rejects.toMatchObject({ code: 'invalid' });
        await expect(db.as(owner).createCollection('user.x', { info: 'words' as never })).rejects.toMatchObject({ code: 'invalid' });
        expect(db.listCollections().map((c) => c.name)).not.toContain('user.x');
    });
});

describe('undoing a collection made, renamed or dropped', () => {
    it('undoes making a collection while it is empty', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('user.meal', { schema });
        await db.as(owner).undo(await latest(db));
        expect(db.listCollections().map((c) => c.name)).not.toContain('user.meal');
    });

    it('refuses to undo making a collection that holds records, naming it', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('user.meal', { schema });
        const made = await latest(db);
        await db.as(owner).collection('user.meal').insertOne({ food: 'Apple' });
        await expect(db.as(owner).undo(made)).rejects.toMatchObject({ code: 'not-undoable', message: expect.stringContaining('user.meal') });
        expect(await db.collection('user.meal').count()).toBe(1);
        // Emptied again, it can be undone.
        await db.as(owner).collection('user.meal').deleteMany();
        await db.as(owner).undo(made);
        expect(db.listCollections().map((c) => c.name)).not.toContain('user.meal');
    });

    it('undoes a change that made a collection and its first records together: they go with it', async () => {
        const db = await open(new MemoryStorage());
        const change = await db.change(owner, async (tx) => {
            await tx.collection('notes').insertOne({ text: 'a' });
        });
        await db.as(owner).undo(change!.id);
        expect(db.listCollections().map((c) => c.name)).not.toContain('notes');
    });

    it('refuses to undo a drop when the name is taken again', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('user.test', { schema });
        await db.as(owner).collection('user.test').insertOne({ food: 'Old' });
        await db.as(owner).dropCollection('user.test');
        const dropped = await latest(db);
        await db.as(owner).createCollection('user.test', { schema });
        await db.as(owner).collection('user.test').insertOne({ food: 'New' });
        await expect(db.as(owner).undo(dropped)).rejects.toMatchObject({ code: 'exists' });
        expect((await db.collection<{ food: string }>('user.test').find()).map((r) => r.food)).toEqual(['New']);
        expect(db.listCollections().filter((c) => c.name === 'user.test')).toHaveLength(1);
    });

    it('refuses to undo a rename when the old name is taken again', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('user.a', { schema });
        await db.as(owner).renameCollection('user.a', 'user.b');
        const renamed = await latest(db);
        await db.as(owner).createCollection('user.a', { schema });
        await expect(db.as(owner).undo(renamed)).rejects.toMatchObject({ code: 'exists' });
        expect(
            db
                .listCollections()
                .filter((c) => c.name.startsWith('user.'))
                .map((c) => c.name)
        ).toEqual(['user.b', 'user.a']);
    });

    it("still refuses to undo a schema's change", async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('user.meal', { schema });
        await db.as(owner).updateCollection('user.meal', { schema: { ...schema, properties: { ...schema.properties, calories: { type: 'number' } } } });
        await expect(db.as(owner).undo(await latest(db))).rejects.toMatchObject({ code: 'not-undoable' });
    });
});

describe("a collection's own record", () => {
    it('is the change each collection call answers with', async () => {
        const db = await open(new MemoryStorage());
        const made = await db.as(owner).createCollection('user.a', { schema });
        expect(made!.records).toEqual([{ collection: 'system.collection', id: expect.any(Number), v: 1 }]);
        expect(made!.meta).toEqual(owner);
        expect((await db.as(owner).updateCollection('user.a', { info: { description: 'A' } }))!.records[0]!.v).toBe(2);
        expect(await db.as(owner).updateCollection('user.a', { info: { description: 'A' } })).toBeNull(); // nothing changed
        expect((await db.as(owner).renameCollection('user.a', 'user.b'))!.records[0]!.v).toBe(3);
        expect((await db.as(owner).dropCollection('user.b'))!.records[0]!.v).toBe(4);
        await db.as(owner).createCollection('user.c');
        expect((await db.as(owner).purgeCollection('user.c'))!.purged).toHaveLength(1);
    });

    it("is read by its number from collection 0: its versions and each version's record, a dropped one's too, never written", async () => {
        const db = await open(new MemoryStorage());
        const made = await db.as(owner).createCollection('user.a', { schema, info: { description: 'A' } });
        const n = made!.records[0]!.id;
        await db.as(owner).dropCollection('user.a');
        const system = db.collection('system.collection');
        expect((await system.versions(n)).map((v) => [v.v, v.deleted])).toEqual([
            [1, false],
            [2, true]
        ]);
        expect(await system.version(n, 1)).toMatchObject({ name: 'user.a', info: { description: 'A' } });
        expect(await system.version(n, 2)).toBeNull();
        await expect(db.as(owner).collection('system.collection').insertOne({ name: 'x' })).rejects.toMatchObject({ code: 'invalid' });
    });
});

describe('a change to a collection dropped since', () => {
    it('names its records by the name the collection had last', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('user.test', { schema });
        await db.as(owner).collection('user.test').insertOne({ food: 'a' });
        const added = (await db.listChanges({ limit: 1 }))[0]!.id;
        await db.as(owner).dropCollection('user.test');
        expect((await db.getChange(added))!.records.map((r) => r.collection)).toEqual(['user.test']);
        expect((await db.listChanges({ limit: 1 }))[0]!.records.map((r) => r.collection)).toEqual(['system.collection', 'user.test']);
    });
});

describe("a collection's record told to the watchers", () => {
    it('names the collection, before and after, when made, changed, renamed, dropped and purged', async () => {
        const db = await open(new MemoryStorage());
        const events: ChangeEvent[] = [];
        db.watch((event) => events.push(event));
        await db.as(owner).createCollection('user.a', { schema });
        await db.as(owner).updateCollection('user.a', { info: { description: 'A' } });
        await db.as(owner).renameCollection('user.a', 'user.b');
        await db.as(owner).collection('user.b').insertOne({ food: 'x' });
        await db.as(owner).dropCollection('user.b');
        await db.as(owner).createCollection('user.c');
        await db.as(owner).purgeCollection('user.c');
        expect(events.map(({ collection, names, deleted }) => [collection, names ?? null, deleted])).toEqual([
            ['system.collection', ['user.a'], false],
            ['system.collection', ['user.a'], false],
            ['system.collection', ['user.a', 'user.b'], false],
            ['user.b', null, false],
            ['system.collection', ['user.b'], true],
            ['user.b', null, true],
            ['system.collection', ['user.c'], false],
            ['system.collection', ['user.c'], true]
        ]);
    });
});
