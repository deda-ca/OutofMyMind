import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineCollection, dump, LedgerDB, load, MemoryStorage, type HistoryDump, type PlainDump } from '../index.ts';
import { lines, open, owner, tempDir, todo, todos } from './helpers.ts';

describe('a schema with a default worked out at start', () => {
    it('writes no collection record at each open; a real change of shape still does', async () => {
        let tick = 0;
        const stamped = () => defineCollection({ name: 'app.stamped', schema: z.object({ _id: z.number(), at: z.number().default(() => ++tick) }) });
        const storage = new MemoryStorage();
        await (await LedgerDB.open({ storage, collections: [stamped()] })).close();
        const size = storage.size();
        for (let k = 0; k < 3; k++) await (await LedgerDB.open({ storage, collections: [stamped()] })).close();
        expect(storage.size()).toBe(size);

        // A field named `default` is a field, not the keyword: changing its type is a change.
        const named = (type: z.ZodType) => defineCollection({ name: 'app.stamped', schema: z.object({ _id: z.number(), default: type }) });
        await (await LedgerDB.open({ storage, collections: [named(z.string())] })).close();
        const before = storage.size();
        await (await LedgerDB.open({ storage, collections: [named(z.number())] })).close();
        expect(storage.size()).toBeGreaterThan(before);
    });
});

describe('a parent rule added to a collection with records', () => {
    it('links the records already there: children finds them, and they go with their parent', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        await db.createCollection('folders');
        await db.createCollection('files');
        await db.collection('folders').insertOne({ _id: 1, name: 'f' });
        await db.collection('files').insertOne({ _id: 2, folderId: 1 });
        await db.updateCollection('files', { parent: { field: 'folderId', collection: 'folders' } });
        expect(await db.collection('files').children(1)).toEqual([{ _id: 2, folderId: 1 }]);
        await db.collection('folders').deleteOne(1);
        expect(await db.collection('files').ids()).toEqual([]);
    });

    it('is refused when a record already there names a parent that is not', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        await db.createCollection('folders');
        await db.createCollection('files');
        await db.collection('files').insertOne({ _id: 2, folderId: 99 });
        await expect(db.updateCollection('files', { parent: { field: 'folderId', collection: 'folders' } })).rejects.toMatchObject({ code: 'parent' });
    });

    it('in a declaration: the open links them', async () => {
        const folders = defineCollection({ name: 'app.folder', schema: z.object({ _id: z.number() }) });
        const loose = defineCollection({ name: 'app.file', schema: z.object({ _id: z.number(), folderId: z.number() }) });
        const linked = defineCollection({ name: 'app.file', schema: z.object({ _id: z.number(), folderId: z.number() }), parent: { field: 'folderId', collection: 'app.folder' } });
        const storage = new MemoryStorage();
        const db = await LedgerDB.open({ storage, collections: [folders, loose] });
        await db.as(owner).collection(folders).insertOne({ _id: 1 });
        await db.as(owner).collection(loose).insertOne({ _id: 2, folderId: 1 });
        await db.close();
        const reopened = await LedgerDB.open({ storage, collections: [folders, linked] });
        expect(await reopened.collection(linked).children(1)).toEqual([{ _id: 2, folderId: 1 }]);
    });
});

describe('dump of a damaged file', () => {
    /** Three changes; the second's body (todo 2) or its change record damaged. */
    async function damaged(where: 'body' | 'change'): Promise<Buffer> {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        await db.collection(todos).insertOne(todo(1, 'first'));
        await db.collection(todos).insertOne(todo(2, 'second'));
        await db.collection(todos).insertOne(todo(3, 'third'));
        const text = storage.data.toString('utf8');
        if (where === 'body') return Buffer.from(text.replace('"second"', '"secund"'));
        // The second change record's header: one byte changed, so its checksum fails.
        const all = lines(storage);
        const header = all[all.findIndex((line) => line.includes('"records"') && line.includes('{"c":2,"i":2')) - 1];
        return Buffer.from(text.replace(header, header.replace('"c":1', '"c":7')));
    }

    it('marks a damaged body instead of failing, and load refuses it until it is fixed or taken out', async () => {
        const data = await damaged('body');
        const plain = (await dump(data)) as PlainDump;
        const docs = plain.collections.find((col) => col.name === 'app.todo')!.documents;
        expect(docs.map((doc) => [doc.id, doc.damaged === undefined])).toEqual([
            [1, true],
            [2, false],
            [3, true]
        ]);
        await expect(load(plain, new MemoryStorage())).rejects.toMatchObject({ code: 'damaged' });
        const fixed = { ...plain, collections: plain.collections.map((col) => ({ ...col, documents: col.documents.filter((doc) => doc.damaged === undefined) })) };
        expect((await load(fixed, new MemoryStorage())).records).toBe(2);

        const history = (await dump(data, { history: true })) as HistoryDump;
        expect(history.changes.flatMap((change) => change.blocks).filter((block) => block.damaged)).toHaveLength(1);
        await expect(load(history, new MemoryStorage())).rejects.toMatchObject({ code: 'damaged' });
    });

    it('keeps versions whose change record is damaged, under a change of their own', async () => {
        const history = (await dump(await damaged('change'), { history: true })) as HistoryDump;
        const recovered = history.changes.find((change) => (change.body as { recovered?: boolean } | null)?.recovered);
        expect(recovered?.blocks.map((block) => block.i)).toEqual([2]);
        const ids = history.changes.map((change) => change.id);
        expect(new Set(ids).size).toBe(ids.length);
        const target = new MemoryStorage();
        await load(history, target);
        expect(await (await open(target)).collection(todos).ids()).toEqual([1, 2, 3]);
    });
});

describe('a load that fails', () => {
    const dir = tempDir();

    it('leaves nothing behind, so it can be tried again', async () => {
        const file = path.join(dir(), 'app.ledger');
        const bad: PlainDump = {
            format: 'ledger-db',
            version: 2,
            history: false,
            collections: [{ n: 2, name: 'app.todo', kind: 'none', history: 'forever', load: 'start', parent: null, version: 0, schema: null, documents: [{ id: 1, v: 1, s: 0, doc: { title: 3 } }] }]
        };
        await expect(load(bad, file, { collections: [todos] })).rejects.toMatchObject({ code: 'invalid' });
        expect(fs.readdirSync(dir())).toEqual([]);

        const good: PlainDump = { ...bad, collections: [{ ...bad.collections[0], documents: [{ id: 1, v: 1, s: 0, doc: { title: 'ok', due: null } }] }] };
        expect((await load(good, file, { collections: [todos] })).records).toBe(1);
        expect(fs.readdirSync(dir())).toEqual(['app.ledger']);
        expect(await (await open(file)).collection(todos).ids()).toEqual([1]);
    });

    it('a new file in new folders opens, and its folders are made', async () => {
        const file = path.join(dir(), 'a', 'b', 'app.ledger');
        const db = await open(file);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        await db.close();
        expect(await (await open(file)).collection(todos).ids()).toEqual([1]);
    });
});
