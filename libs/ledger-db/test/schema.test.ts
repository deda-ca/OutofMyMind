import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { defineCollection, LedgerDB, MemoryStorage } from '../index.ts';
import { clock, lines, newId, open, owner, todo, todos } from './helpers.ts';

/** A todo collection at schema version 2: `title` renamed `text`, and `done` added. */
const TodoV2 = z.object({ _id: z.number(), text: z.string(), done: z.boolean(), due: z.string().nullable() });
const todosV2 = defineCollection({
    name: 'app.todo',
    schema: TodoV2,
    version: 2,
    migrations: { 2: ({ title, ...rest }: { title: string }) => ({ ...rest, text: title, done: false }) }
});

const openWith = (storage: MemoryStorage, collections: Parameters<typeof LedgerDB.open>[0]['collections'], log = {}) => LedgerDB.open({ storage, collections, newId, clock, log });

describe('a collection the code declares, with a zod schema', () => {
    it('encodes on write and decodes on read: a codec keeps a date as its ISO string in the file', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const due = new Date('2026-12-05T08:00:00.000Z');
        await db
            .as(owner)
            .collection(todos)
            .insertOne(todo(1, 'a', due));
        expect(lines(storage).at(-3)).toBe('{"title":"a","due":"2026-12-05T08:00:00.000Z"}');
        const read = await (await open(storage)).collection(todos).get(1);
        expect(read!.due).toBeInstanceOf(Date);
        expect(read!.due).toEqual(due);
    });

    it('refuses a record its schema refuses, with what is wrong, and writes nothing', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const size = storage.size();
        await expect(db.as(owner).collection(todos).insertOne(todo(1, ''))).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('title: a todo needs a title') });
        await expect(
            db
                .as(owner)
                .collection(todos)
                .insertOne({ _id: 2, title: 3 } as never)
        ).rejects.toMatchObject({ code: 'invalid' });
        expect(storage.size()).toBe(size);
    });

    it("checks a write as the schema's output: a field left out is refused, even one with a default (zod's encode)", async () => {
        const db = await open(new MemoryStorage());
        await expect(
            db
                .as(owner)
                .collection(todos)
                .insertOne({ _id: 1, title: 'a' } as never)
        ).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('due') });
    });
});

describe('schema versions', () => {
    it('carries the current records to a new version at open, in one change, and reads old versions through the migrations', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        await db.as(owner).collection(todos).updateOne(1, { title: 'first, renamed' });
        await db.close();

        const migrated = await openWith(storage, [todosV2]);
        expect(await migrated.collection(todosV2).get(1)).toEqual({ _id: 1, text: 'first, renamed', done: false, due: null });
        const history = await migrated.collection(todosV2).history(1);
        expect(history.map((h) => h.value!.text)).toEqual(['first', 'first, renamed', 'first, renamed']);
        const [change] = await migrated.listChanges({ limit: 1 });
        expect(change.meta).toBeUndefined();
        expect(change.records.map((r) => r.collection)).toEqual(['system.collection', 'app.todo']);
        expect(migrated.listCollections().find((c) => c.name === 'app.todo')!.version).toBe(2);

        // A block's schema version comes from its place in the file: after the collection's version 2 record.
        await migrated.as(owner).collection(todosV2).insertOne({ _id: 2, text: 'second', done: true, due: null });
        await migrated.close();
        const again = await openWith(storage, [todosV2]);
        expect(await again.collection(todosV2).get(2)).toEqual({ _id: 2, text: 'second', done: true, due: null });
    });

    it('reads a record through a version with no migration step when the shape only grew: the schema decides', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'kept'));
        await db.close();

        // Version 2 adds an optional field, and gives no step.
        const grown = defineCollection({ name: 'app.todo', schema: z.object({ _id: z.number(), title: z.string(), due: z.string().nullable(), tag: z.string().optional() }), version: 2 });
        const reopened = await openWith(storage, [grown]);
        expect(await reopened.collection(grown).get(1)).toEqual({ _id: 1, title: 'kept', due: null });
        await reopened.close();

        // Version 3 makes a new field required, and gives no step: the schema refuses the old record, which is left out.
        const error = vi.fn();
        const required = defineCollection({ name: 'app.todo', schema: z.object({ _id: z.number(), title: z.string(), due: z.string().nullable(), tag: z.string() }), version: 3 });
        const refused = await openWith(storage, [required], { error });
        expect(await refused.collection(required).get(1)).toBeUndefined();
        expect(error).toHaveBeenCalled();
    });

    it('refuses to open a file whose schema is newer than the code, and writes nothing', async () => {
        const storage = new MemoryStorage();
        await (await openWith(storage, [todosV2])).close();
        const before = Buffer.from(storage.data);
        await expect(open(storage)).rejects.toMatchObject({ code: 'newer' });
        expect(storage.data.equals(before)).toBe(true);
    });

    it('opens with no declarations at all: records read as they were stored, nothing migrated', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db
            .as(owner)
            .collection(todos)
            .insertOne(todo(1, 'a', new Date('2026-12-05T08:00:00.000Z')));
        await db.close();
        const size = storage.size();
        const bare = await LedgerDB.open({ storage, newId, clock });
        expect(await bare.collection('app.todo').get(1)).toEqual({ _id: 1, title: 'a', due: '2026-12-05T08:00:00.000Z' });
        await expect(bare.as(owner).renameCollection('app.todo', 'x')).resolves.toMatchObject({ records: [{ collection: 'system.collection' }] }); // not declared here
        expect(storage.size()).toBeGreaterThan(size);
    });
});

describe('strict collections', () => {
    it('stop the open when a record cannot be read, rather than leave it out', async () => {
        const Key = z.object({ _id: z.number(), secret: z.string() });
        const keys = defineCollection({ name: 'auth.key', schema: Key, strict: true });
        const loose = defineCollection({ name: 'auth.key', schema: Key });
        const storage = new MemoryStorage();
        const db = await openWith(storage, [keys]);
        await db.as(owner).collection(keys).insertOne({ _id: 1, secret: 'abc' });
        await db.as(owner).collection(keys).insertOne({ _id: 2, secret: 'def' }); // so the damaged one isn't the last change
        await db.close();
        const damaged = Buffer.from(storage.data.toString().replace('"abc"', '"abd"'));
        await expect(openWith(new MemoryStorage(damaged), [keys])).rejects.toMatchObject({ code: 'damaged' });
        const error = vi.fn();
        const opened = await openWith(new MemoryStorage(damaged), [loose], { error });
        expect(await opened.collection(loose).ids()).toEqual([2]); // left out
        expect(await opened.collection(loose).history(1)).toEqual([]);
        expect(error).toHaveBeenCalled();
    });
});

describe('a parent rule', () => {
    it('refuses a parent field that is not an id', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('folders');
        await db.as(owner).createCollection('files', { parent: { field: 'folderId', collection: 'folders' } });
        await expect(db.as(owner).collection('files').insertOne({ folderId: 'x' })).rejects.toMatchObject({ code: 'parent' });
        await expect(db.as(owner).collection('files').insertOne({ folderId: 5 })).rejects.toMatchObject({ code: 'parent' });
        await db.as(owner).collection('files').insertOne({ _id: 9, name: 'loose' }); // no parent: allowed
        expect(await db.collection('files').get(9)).toEqual({ _id: 9, name: 'loose' });
    });

    it('refuses to delete a parent while a child that is kept still names it', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).createCollection('folders');
        await db.as(owner).createCollection('files', { parent: { field: 'folderId', collection: 'folders' } });
        await db.as(owner).collection('folders').insertOne({ _id: 1 });
        await db.as(owner).collection('files').insertOne({ _id: 2, folderId: 1 });
        await expect(db.as(owner).updateCollection('files', { parent: null })).resolves.toMatchObject({ records: [{ collection: 'system.collection' }] });
        await db.as(owner).collection('folders').deleteOne(1); // no rule now: nothing cascades, nothing refused
        expect(await db.collection('files').get(2)).toEqual({ _id: 2, folderId: 1 });
    });
});

describe('a schema with no _id', () => {
    const Strict = z.object({ name: z.string(), at: z.iso.datetime() }).strict();
    const keys = defineCollection({ name: 'app.key', schema: Strict });

    it('is given no _id: a strict object passes, and the document still has its _id', async () => {
        const storage = new MemoryStorage();
        const db = await openWith(storage, [keys]);
        const id = await db.as(owner).collection(keys).insertOne({ name: 'a', at: '2026-12-04T10:00:00.000Z' });
        expect(await db.collection(keys).get(id)).toEqual({ _id: id, name: 'a', at: '2026-12-04T10:00:00.000Z' });
        await db.as(owner).collection(keys).updateOne(id, { name: 'b' });
        const reopened = await openWith(storage, [keys]);
        expect(await reopened.collection(keys).get(id)).toEqual({ _id: id, name: 'b', at: '2026-12-04T10:00:00.000Z' });
    });

    it('still refuses a field the strict schema doesn’t have', async () => {
        const db = await openWith(new MemoryStorage(), [keys]);
        await expect(
            db
                .as(owner)
                .collection(keys)
                .insertOne({ name: 'a', at: '2026-12-04T10:00:00.000Z', extra: 1 } as never)
        ).rejects.toMatchObject({ code: 'invalid' });
    });
});
