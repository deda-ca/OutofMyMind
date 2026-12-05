import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineCollection, LedgerDB, MemoryStorage } from '../index.ts';
import { jsonSchemaOf } from '../src/collection.ts';
import { lines, open, owner, todo, todos } from './helpers.ts';

describe('writes that would lose data without a word', () => {
    it('refuses a field the schema has no place for, as a misspelt one would be dropped', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        await db.collection(todos).insertOne(todo(1, 'first'));
        await expect(db.collection(todos).updateOne(1, { titel: 'b' } as never)).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('titel') });
        await expect(db.collection(todos).insertOne({ _id: 2, title: 'two', due: null, colour: 'red' } as never)).rejects.toMatchObject({ code: 'invalid' });
        expect(await db.collection(todos).updateOne(1, { title: 'b' })).toBe(true);
        expect(await db.collection(todos).get(1)).toEqual(todo(1, 'b'));
    });

    it('refuses an updater that gives null or undefined, rather than deleting the record', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        await db.collection(todos).insertOne(todo(1, 'first'));
        await expect(db.collection(todos).updateOne(1, () => null as never)).rejects.toMatchObject({ code: 'invalid' });
        await expect(db.collection(todos).updateOne(1, () => undefined as never)).rejects.toMatchObject({ code: 'invalid' });
        expect(await db.collection(todos).get(1)).toEqual(todo(1, 'first'));
    });

    it('a migration that gives no object is refused when read, not stored as the record', async () => {
        const storage = new MemoryStorage();
        const v1 = defineCollection({ name: 'app.note', schema: z.object({ _id: z.number(), title: z.string() }), strict: true });
        const db = await LedgerDB.open({ storage, collections: [v1] });
        await db.as(owner).collection(v1).insertOne({ _id: 1, title: 'first' });
        await db.close();
        const v2 = defineCollection({ name: 'app.note', schema: z.object({ _id: z.number(), title: z.string() }), version: 2, strict: true, migrations: { 2: () => 5 as never } });
        await expect(LedgerDB.open({ storage, collections: [v2] })).rejects.toMatchObject({ code: 'damaged', message: expect.stringContaining("didn't give an object") });
    });
});

describe('a schema removed, then set again', () => {
    it('goes on from the highest version used, so the versions written at the first are still read', async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        await db.createCollection('notes', { schema: z.object({ _id: z.number(), title: z.string() }) });
        const id = await db.collection('notes').insertOne({ title: 'first' });
        await db.collection('notes').updateOne(id, { title: 'second' });
        await db.updateCollection('notes', { schema: null });
        await db.updateCollection('notes', { schema: z.object({ _id: z.number(), name: z.string() }), migrate: [{ rename: ['title', 'name'] }] });
        expect(db.listCollections().find((col) => col.name === 'notes')?.version).toBe(2);
        for (const reopened of [db, (await open(storage)).as(owner)]) {
            const history = await reopened.collection('notes').history(id);
            expect(history.map((entry) => entry.value?.name)).toEqual(['first', 'second', 'second', 'second']);
        }
    });
});

describe('sorting', () => {
    it('puts missing, null and NaN first, in that order, then numbers, strings and booleans: the same every time', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        const notes = db.collection('notes');
        const values: unknown[] = ['b', 2, true, null, Number.NaN, 'a', undefined, 1, false, 10n];
        for (const [k, rank] of values.entries()) await notes.insertOne(rank === undefined ? { _id: k + 1 } : { _id: k + 1, rank });
        const want = [undefined, null, Number.NaN, 1, 2, 10n, 'a', 'b', false, true];
        expect((await notes.find({}, { sort: { rank: 1 } })).map((doc) => doc.rank)).toEqual(want);
        expect((await notes.find({}, { sort: { rank: -1 } })).map((doc) => doc.rank)).toEqual([...want].reverse());
    });
});

describe('purge and compaction', () => {
    it('purge of nothing changes nothing: no change, no rewrite', async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        await db.collection(todos).insertOne(todo(1, 'first'));
        const before = Buffer.from(storage.data);
        const changes = (await db.listChanges()).length;
        await db.collection(todos).purge([]);
        expect(storage.data.equals(before)).toBe(true);
        expect(await db.listChanges()).toHaveLength(changes);
    });

    it("checks a change record's body too: a damaged one stops a compaction, and with dropDamaged its records are kept", async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        await db.collection(todos).insertOne(todo(1, 'first'));
        await db.collection(todos).insertOne(todo(2, 'second'));
        await db.collection(todos).insertOne(todo(3, 'third'));
        await db.close();
        // The second insert's change record: its body names todo 2. One byte changed, its checksum fails.
        const text = storage.data.toString('utf8');
        const at = lines(storage).findIndex((line) => line.includes('"records"') && line.includes('"i":2'));
        expect(at).toBeGreaterThan(0);
        const line = lines(storage)[at];
        const damaged = new MemoryStorage(Buffer.from(text.replace(line, line.replace('"records"', '"recordz"'))));
        const reopened = (await open(damaged)).as(owner);
        await expect(reopened.compact()).rejects.toMatchObject({ code: 'damaged' });
        await reopened.compact({ dropDamaged: true });
        expect(await reopened.collection(todos).ids()).toEqual([1, 2, 3]);
        expect(await (await open(damaged)).collection(todos).ids()).toEqual([1, 2, 3]);
    });
});

describe('closing', () => {
    it('a second close does nothing', async () => {
        const db = await open(new MemoryStorage());
        await db.close();
        await expect(db.close()).resolves.toBeUndefined();
        await expect(db.as(owner).collection(todos).insertOne(todo(1, 'late'))).rejects.toMatchObject({ code: 'closed' });
    });
});

describe('types', () => {
    it('a collection of bytes takes bytes in every write, and replaceOne keeps them bytes', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        const blobs = db.collection<Uint8Array>('blobs');
        const id = await blobs.insertOne(new Uint8Array([1, 2, 3]));
        expect(await blobs.replaceOne(id, new Uint8Array([4, 5]))).toBe(true);
        expect(await blobs.get(id)).toEqual(new Uint8Array([4, 5]));
        const other = await blobs.upsert(new Uint8Array([6]));
        expect(other).not.toBe(id);
        expect(await blobs.get(other)).toEqual(new Uint8Array([6]));
    });

    it('a schema that cannot be stored as JSON Schema is refused, not stored as one that takes anything', () => {
        expect(() => jsonSchemaOf({} as z.ZodType, 'app.broken')).toThrow(expect.objectContaining({ code: 'invalid' }));
    });
});
