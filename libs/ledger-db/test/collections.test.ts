import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineCollection, MemoryStorage } from '../index.ts';
import { ID_AHEAD_MS, idAt } from '../src/collection.ts';
import { clock, conversations, messages, open, owner, sample, todo, todos } from './helpers.ts';

describe("MongoDB's calls", () => {
    it('inserts, finds, sorts, counts, updates, replaces, upserts and deletes', async () => {
        const db = await open(new MemoryStorage());
        const notes = db.as(owner).collection<{ _id: number; title: string; done?: boolean; rank: number }>('notes');
        const ids = await notes.insertMany([
            { title: 'b', rank: 2 },
            { title: 'a', rank: 1, done: true },
            { title: 'c', rank: 3 }
        ]);
        expect(ids).toHaveLength(3);
        expect((await notes.find({}, { sort: { rank: -1 } })).map((n) => n.title)).toEqual(['c', 'b', 'a']);
        expect((await notes.find(undefined, { sort: { title: 1 }, skip: 1, limit: 1 })).map((n) => n.title)).toEqual(['b']);
        expect(await notes.findOne({ done: true })).toMatchObject({ title: 'a' });
        expect(await notes.count((n) => n.rank > 1)).toBe(2);

        expect(await notes.updateOne(ids[0], { done: true })).toBe(true);
        expect(await notes.updateOne(ids[0], { done: undefined })).toBe(true); // undefined removes a field
        expect(await notes.get(ids[0])).toEqual({ _id: ids[0], title: 'b', rank: 2 });
        expect(await notes.updateOne(ids[0], (n) => ({ ...n, rank: n.rank * 10 }))).toBe(true);
        expect((await notes.get(ids[0]))!.rank).toBe(20);
        expect(await notes.updateMany({}, { done: false })).toBe(3);
        expect(await notes.updateOne(99, { done: true })).toBe(false);

        expect(await notes.replaceOne(ids[1], { title: 'A', rank: 1 })).toBe(true);
        expect(await notes.get(ids[1])).toEqual({ _id: ids[1], title: 'A', rank: 1 });
        expect(await notes.replaceOne(99, { title: 'x', rank: 0 })).toBe(false);
        expect(await notes.upsert({ _id: 50, title: 'new', rank: 5 })).toBe(50);
        expect(await notes.upsert({ _id: 50, title: 'newer', rank: 5 })).toBe(50);
        expect((await notes.get(50))!.title).toBe('newer');

        expect(await notes.deleteOne(50)).toBe(true);
        expect(await notes.deleteOne(50)).toBe(false);
        expect(await notes.deleteMany({ rank: 1 })).toBe(1);
        expect(await notes.count()).toBe(2);
        expect(await notes.deleteMany()).toBe(2);
        expect(await notes.ids()).toEqual([]);
    });

    it('refuses an _id that is there, or is not an id, or a change of _id', async () => {
        const db = await open(new MemoryStorage());
        const notes = db.as(owner).collection('notes');
        await notes.insertOne({ _id: 1, text: 'a' });
        await expect(notes.insertOne({ _id: 1, text: 'b' })).rejects.toMatchObject({ code: 'exists' });
        await expect(notes.insertOne({ _id: -1, text: 'b' })).rejects.toMatchObject({ code: 'invalid' });
        await expect(notes.insertOne({ _id: 1.5, text: 'b' })).rejects.toMatchObject({ code: 'invalid' });
        await expect(notes.updateOne(1, (doc) => ({ ...doc, _id: 2 }))).rejects.toMatchObject({ code: 'invalid' });
    });

    it('takes a given _id up to 12 hours ahead of now, and makes the next ids past it', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const notes = db.as(owner).collection('notes');
        const now = clock().getTime();
        const limit = idAt(now + ID_AHEAD_MS);
        await expect(notes.insertOne({ _id: limit + 1, text: 'too far' })).rejects.toMatchObject({ code: 'invalid' });
        await expect(notes.insertOne({ _id: Number.MAX_SAFE_INTEGER, text: 'far too far' })).rejects.toMatchObject({ code: 'invalid' });
        await expect(notes.upsert({ _id: limit + 1, text: 'too far' })).rejects.toMatchObject({ code: 'invalid' });
        // Eleven hours ahead: a clock set wrong elsewhere. The ids made after it are past it, at once and after a reopen.
        const ahead = idAt(now + 11 * 60 * 60 * 1000);
        expect(await notes.insertOne({ _id: ahead, text: 'ahead' })).toBe(ahead);
        // Changes take ids from the same count, so "past it" rather than "one more".
        const next = await notes.insertOne({ text: 'next' });
        expect(next).toBeGreaterThan(ahead);
        const reopened = (await open(storage)).as(owner).collection('notes');
        expect(await reopened.insertOne({ text: 'after a reopen' })).toBeGreaterThan(next);
        expect(await reopened.count()).toBe(3);
    });

    it('takes any given _id with checkIdTime off (an id maker of its own that ran ahead), and still refuses one that isn’t an id', async () => {
        const db = await open(new MemoryStorage(), { checkIdTime: false });
        const notes = db.as(owner).collection('notes');
        const far = idAt(clock().getTime() + 30 * 24 * 60 * 60 * 1000);
        expect(await notes.insertOne({ _id: far, text: 'a month ahead' })).toBe(far);
        expect(await notes.insertOne({ text: 'next' })).toBeGreaterThan(far);
        await expect(notes.insertOne({ _id: 1.5, text: 'b' })).rejects.toMatchObject({ code: 'invalid' });
    });

    it('replaces a record whose _id is past the 12 hours: only a new id is held to them', async () => {
        const storage = new MemoryStorage();
        const far = idAt(clock().getTime() + 2 * ID_AHEAD_MS);
        // Written when the clock said a day later.
        const before = (await open(storage, { clock: () => new Date(clock().getTime() + 2 * ID_AHEAD_MS) })).as(owner).collection('notes');
        await before.insertOne({ _id: far, text: 'a' });
        const notes = (await open(storage)).as(owner).collection('notes');
        expect(await notes.upsert({ _id: far, text: 'b' })).toBe(far);
        expect(await notes.get(far)).toEqual({ _id: far, text: 'b' });
    });

    it('refuses to make an id past the largest safe integer instead of writing one that cannot be read', async () => {
        const db = await open(new MemoryStorage(), { clock: () => new Date(8.8e12 + Date.UTC(2020, 0, 1)) });
        const notes = db.as(owner).collection('notes');
        // Its change takes the last safe id; then nothing more can be made, and nothing is written.
        await notes.insertOne({ _id: Number.MAX_SAFE_INTEGER - 1, text: 'last' });
        await expect(notes.insertOne({ text: 'one more' })).rejects.toMatchObject({ code: 'invalid' });
        await expect(notes.insertOne({ _id: Number.MAX_SAFE_INTEGER, text: 'given' })).rejects.toMatchObject({ code: 'invalid' });
        expect(await notes.count()).toBe(1);
    });

    it('filters by equal values: a date by its time, an object by its content', async () => {
        const db = await open(new MemoryStorage());
        const notes = db.as(owner).collection('notes');
        await notes.insertOne({ when: new Date(5), tags: { a: 1 } });
        expect(await notes.count({ when: new Date(5) })).toBe(1);
        expect(await notes.count({ tags: { a: 1 } })).toBe(1);
        expect(await notes.count({ tags: { a: 2 } })).toBe(0);
    });

    it('gives copies: changing what a read gave changes nothing', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).collection(todos).insertOne(todo(1, 'a'));
        const read = (await db.collection(todos).get(1))!;
        read.title = 'changed';
        expect((await db.collection(todos).get(1))!.title).toBe('a');
    });
});

describe('collections loaded on demand', () => {
    it('reads their records from the file when asked, not at the start', async () => {
        const storage = new MemoryStorage();
        await sample(storage);
        const db = await open(storage);
        expect(await db.collection(messages).get(3)).toEqual({ _id: 3, conversationId: 2, text: 'Hello' });
        expect(await db.collection(messages).ids()).toEqual([3]);
        expect(db.listCollections().find((c) => c.name === 'app.message')).toMatchObject({ load: 'demand', documents: 1 });
    });
});

describe('parents and children', () => {
    it("finds a parent's children by the index, and refuses a child with no parent", async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        await db.as(owner).collection(messages).insertOne({ _id: 10, conversationId: 2, text: 'More' });
        expect((await db.collection(messages).children(2)).map((m) => m._id).sort((a, b) => a - b)).toEqual([3, 10]);
        await expect(db.as(owner).collection(messages).insertOne({ _id: 11, conversationId: 99, text: 'orphan' })).rejects.toMatchObject({ code: 'parent' });
        expect((await (await open(storage)).collection(messages).children(2)).map((m) => m._id).sort((a, b) => a - b)).toEqual([3, 10]);
        expect(storage.data.toString()).toMatch(/\{"c":5,"i":10,"p":2,/); // the parent in the header
    });

    it("gives a parent's children's ids from the index, in a change too, and none once they are gone", async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        await db.as(owner).collection(messages).insertOne({ _id: 10, conversationId: 2, text: 'More' });
        expect((await (await open(storage)).collection(messages).childIds(2)).sort((a, b) => a - b)).toEqual([3, 10]);
        await db.change(owner, async (tx) => {
            await tx.collection(messages).insertOne({ _id: 12, conversationId: 2, text: 'In the change' });
            await tx.collection(messages).deleteOne(3);
            expect((await tx.collection(messages).childIds(2)).sort((a, b) => a - b)).toEqual([10, 12]);
        });
        expect((await db.collection(messages).childIds(2)).sort((a, b) => a - b)).toEqual([10, 12]);
        expect(await db.collection(messages).childIds(99)).toEqual([]);
    });

    it('moves a child to another parent', async () => {
        const db = await sample(new MemoryStorage());
        await db.as(owner).collection(conversations).insertOne({ _id: 20, title: 'Other' });
        await db.as(owner).collection(messages).updateOne(3, { conversationId: 20 });
        expect(await db.collection(messages).children(2)).toEqual([]);
        expect((await db.collection(messages).children(20)).map((m) => m._id)).toEqual([3]);
    });

    it('deletes the children with their parent, in the same change', async () => {
        const db = await sample(new MemoryStorage());
        const change = await db.change(owner, async (tx) => {
            expect(await tx.collection(conversations).deleteOne(2)).toBe(true);
        });
        expect(change!.records).toEqual([
            { collection: 'app.conversation', id: 2, v: 2 },
            { collection: 'app.message', id: 3, v: 2 }
        ]);
        expect(await db.collection(messages).get(3)).toBeUndefined();
    });

    it("sees a change's own new children: a parent and child added and deleted in one change", async () => {
        const db = await open(new MemoryStorage());
        await db.change(owner, async (tx) => {
            await tx.collection(conversations).insertOne({ _id: 1, title: 'Hi' });
            await tx.collection(messages).insertOne({ _id: 2, conversationId: 1, text: 'x' });
            expect(await tx.collection(messages).children(1)).toHaveLength(1);
            await tx.collection(conversations).deleteOne(1);
        });
        expect(await db.collection(messages).get(2)).toBeUndefined();
    });
});

describe('a collection with no schema', () => {
    it('is made by its first write, and holds any plain object', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection('files').insertOne({ _id: 1, name: 'a.txt', size: 3 });
        expect(db.listCollections().find((c) => c.name === 'files')).toMatchObject({ kind: 'none', version: 0, schema: null, documents: 1 });
        const reopened = await open(storage);
        expect(await reopened.collection('files').get(1)).toEqual({ _id: 1, name: 'a.txt', size: 3 });
    });

    it('keeps bytes as bytes in the file, not base64', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const bytes = new Uint8Array([0, 10, 13, 255, 1, 2]);
        const id = await db
            .as(owner)
            .collection('blobs')
            .insertOne(bytes as never);
        expect(storage.data.includes(Buffer.from(bytes))).toBe(true);
        expect(await db.collection('blobs').get(id)).toEqual(bytes);
        expect(await (await open(storage)).collection('blobs').get(id)).toEqual(bytes);
        await expect(
            db
                .as(owner)
                .collection(todos)
                .insertOne(bytes as never)
        ).rejects.toMatchObject({ code: 'invalid' }); // not in a schema's collection
    });
});

describe('collections made at run time', () => {
    it('creates one with a JSON Schema kept in the file, which checks what is written', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).createCollection('contacts', { schema: z.object({ _id: z.number(), name: z.string() }) });
        await db.as(owner).collection('contacts').insertOne({ name: 'Ada' });
        await expect(db.as(owner).collection('contacts').insertOne({ name: 3 })).rejects.toMatchObject({ code: 'invalid' });
        await expect(db.as(owner).createCollection('contacts')).rejects.toMatchObject({ code: 'exists' });
        await expect(db.as(owner).createCollection('app.todo')).rejects.toMatchObject({ code: 'exists' });
        const reopened = await open(storage);
        expect(reopened.listCollections().find((c) => c.name === 'contacts')).toMatchObject({ kind: 'file', version: 1 });
        await expect(reopened.as(owner).collection('contacts').insertOne({ name: 3 })).rejects.toMatchObject({ code: 'invalid' });
    });

    it('renames one without touching its records', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection('notes').insertOne({ _id: 1, text: 'a' });
        const size = storage.size();
        await db.as(owner).renameCollection('notes', 'memos');
        expect(storage.size() - size).toBeLessThan(400); // one collection record and its change
        expect(await db.collection('memos').get(1)).toEqual({ _id: 1, text: 'a' });
        expect(await db.collection('notes').get(1)).toBeUndefined();
        expect(await (await open(storage)).collection('memos').get(1)).toEqual({ _id: 1, text: 'a' });
    });

    it("renames a parent, and its children's rule with it", async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('folders');
        await db.as(owner).createCollection('files', { parent: { field: 'folderId', collection: 'folders' } });
        await db.as(owner).collection('folders').insertOne({ _id: 1, name: 'f' });
        await db.as(owner).collection('files').insertOne({ _id: 2, folderId: 1 });
        await db.as(owner).renameCollection('folders', 'dirs');
        expect(db.listCollections().find((c) => c.name === 'files')!.parent).toEqual({ field: 'folderId', collection: 'dirs' });
        expect(await db.collection('files').children(1)).toHaveLength(1);
    });

    it('updates its schema with migrations as data, carrying the records over in the same change', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection('people').insertOne({ _id: 1, fullName: 'Ada' });
        await db.as(owner).updateCollection('people', {
            schema: { type: 'object', properties: { _id: { type: 'number' }, name: { type: 'string' }, age: { type: 'number' } }, required: ['name', 'age'] },
            migrate: [{ rename: ['fullName', 'name'] }, { add: { field: 'age', value: 36 } }]
        });
        expect(await db.collection('people').get(1)).toEqual({ _id: 1, name: 'Ada', age: 36 });
        expect((await db.collection('people').history(1)).map((h) => h.value)).toEqual([
            { _id: 1, name: 'Ada', age: 36 }, // the old version read through the migration
            { _id: 1, name: 'Ada', age: 36 }
        ]);
        await expect(db.as(owner).updateCollection('people', { schema: { type: 'object', properties: { name: { type: 'number' } }, required: ['name'] } })).rejects.toMatchObject({ code: 'invalid' });
        expect(db.listCollections().find((c) => c.name === 'people')).toMatchObject({ version: 1, kind: 'file' });
        await db.as(owner).updateCollection('people', { history: 'none' });
        expect(await (await open(storage)).collection('people').get(1)).toEqual({ _id: 1, name: 'Ada', age: 36 });
    });

    it('drops one in one change, undone like any', async () => {
        const db = await open(new MemoryStorage());
        await db
            .as(owner)
            .collection('notes')
            .insertMany([{ text: 'a' }, { text: 'b' }]);
        await db.as(owner).dropCollection('notes');
        expect(db.listCollections().map((c) => c.name)).not.toContain('notes');
        expect(await db.collection('notes').ids()).toEqual([]);
        await db.as(owner).undo((await db.listChanges({ limit: 1 }))[0].id);
        expect(await db.collection('notes').count()).toBe(2);
    });

    it('purges one: the collection and every version gone from the file', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection('secrets').insertOne({ text: 'hidden' });
        await db.as(owner).purgeCollection('secrets');
        expect(storage.data.toString()).not.toContain('hidden');
        expect(storage.data.toString()).not.toContain('"secrets"');
        expect(db.listCollections().map((c) => c.name)).not.toContain('secrets');
        await db.as(owner).collection('secrets').insertOne({ text: 'again' }); // the name is free again
        expect(await (await open(storage)).collection('secrets').count()).toBe(1);
    });

    it('refuses to change a collection the code declares, or one named system.', async () => {
        const db = await open(new MemoryStorage());
        await expect(db.as(owner).renameCollection('app.todo', 'x')).rejects.toMatchObject({ code: 'declared' });
        await expect(db.as(owner).dropCollection('app.todo')).rejects.toMatchObject({ code: 'declared' });
        await expect(db.as(owner).purgeCollection('app.todo')).rejects.toMatchObject({ code: 'declared' });
        await expect(db.as(owner).updateCollection('app.todo', { history: 'none' })).rejects.toMatchObject({ code: 'declared' });
        await expect(db.as(owner).createCollection('system.x')).rejects.toMatchObject({ code: 'invalid' });
        await expect(db.as(owner).collection('system.x').insertOne({})).rejects.toMatchObject({ code: 'invalid' });
        expect(() => defineCollection({ name: 'system.y' })).toThrow();
    });

    it("refuses a declaration it wasn't opened with", async () => {
        const db = await open(new MemoryStorage(), { collections: [todos] });
        expect(() => db.collection(conversations)).toThrow(/wasn't declared/);
    });
});
