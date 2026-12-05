import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { check, defineCollection, dump, load, MemoryStorage, type HistoryDump, type PlainDump } from '../index.ts';
import { ALL, clock, newId, open, owner, sample, tempDir, todos } from './helpers.ts';

describe('dump', () => {
    it('gives the current records as plain JSON, bodies as they are stored', async () => {
        const storage = new MemoryStorage();
        await sample(storage);
        const before = Buffer.from(storage.data);
        const plain = (await dump(storage.data)) as PlainDump;
        expect(storage.data.equals(before)).toBe(true);
        const todo = plain.collections.find((c) => c.name === 'app.todo')!;
        expect(todo).toMatchObject({ n: 2, kind: 'code', version: 1 });
        expect(todo.documents).toEqual([{ id: 1, v: 2, s: 1, doc: { title: 'Buy oat milk', due: '2026-12-05T08:00:00.000Z' } }]);
    });

    it('gives every change with its blocks, with history', async () => {
        const storage = new MemoryStorage();
        await sample(storage);
        const full = (await dump(storage.data, { history: true })) as HistoryDump;
        expect(full.base).toBe(clock().getTime() / 1000);
        const deleted = full.changes.flatMap((c) => c.blocks).find((b) => b.c === 2 && b.i === 5 && b.v === 2);
        expect(deleted).toEqual({ c: 2, i: 5, v: 2, doc: null });
        expect(full.changes.flatMap((c) => c.blocks).find((b) => b.c === 5)).toMatchObject({ i: 3, p: 2 });
        expect(full.changes[1].body).toMatchObject({ meta: owner });
    });
});

describe('load', () => {
    it('a plain dump: one change with every current record, through the schemas', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const target = new MemoryStorage();
        expect(await load(await dump(storage.data), target, { collections: ALL, newId, clock })).toEqual({ records: 4 });
        const loaded = await open(target);
        expect(await loaded.collection(todos).get(1)).toEqual(await db.collection(todos).get(1));
        expect((await loaded.collection(todos).history(1)).map((h) => h.v)).toEqual([1]); // its history is gone
        expect(await loaded.listChanges()).toHaveLength(2); // the collections, as declared; then every record
    });

    it('a dump with history: back change by change, as it was', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const target = new MemoryStorage();
        await load(await dump(storage.data, { history: true }), target, { collections: ALL, newId, clock });
        const loaded = await open(target);
        expect(await loaded.listChanges()).toEqual(await db.listChanges());
        expect(await loaded.collection(todos).history(1)).toEqual(await db.collection(todos).history(1));
    });

    it("refuses a record its schema refuses, and a file that isn't new", async () => {
        const storage = new MemoryStorage();
        await sample(storage);
        const plain = (await dump(storage.data)) as PlainDump;
        plain.collections.find((c) => c.name === 'app.todo')!.documents[0].doc = { title: '' };
        const target = new MemoryStorage();
        await expect(load(plain, target, { collections: ALL })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('app.todo 1') });
        await expect(load(plain, new MemoryStorage(Buffer.from(storage.data)))).rejects.toMatchObject({ code: 'exists' });
    });

    it('carries a hand-edited dump forward: a field renamed in the dump, read by the new schema', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection('people').insertOne({ _id: 1, fullName: 'Ada' });
        const plain = (await dump(storage.data)) as PlainDump;
        const people = plain.collections.find((c) => c.name === 'people')!;
        people.documents[0].doc = { name: 'Ada' };
        const target = new MemoryStorage();
        await load(plain, target, { collections: [defineCollection({ name: 'people', schema: z.object({ _id: z.number(), name: z.string() }) })] });
        expect(await (await open(target, { collections: [] })).collection('people').get(1)).toEqual({ _id: 1, name: 'Ada' });
    });
});

describe('check', () => {
    it('reports the blocks, the changes and the space each collection takes, without writing', async () => {
        const storage = new MemoryStorage();
        await sample(storage);
        const before = Buffer.from(storage.data);
        const report = await check(storage.data, { collections: ALL });
        expect(storage.data.equals(before)).toBe(true);
        expect(report).toMatchObject({ size: storage.size(), damaged: [], unfinished: 0, orphans: 0, invalid: [] });
        expect(report.collections.find((c) => c.name === 'app.todo')).toMatchObject({ documents: 1, deleted: 1, versions: 4 });
        expect(report.collections.find((c) => c.name === 'app.todo')!.historyBytes).toBeGreaterThan(0);
    });

    it('finds records the schema refuses', async () => {
        const storage = new MemoryStorage();
        await sample(storage);
        const strictTodos = defineCollection({ name: 'app.todo', schema: z.object({ _id: z.number(), title: z.string().max(3), due: z.string().nullable() }) });
        const report = await check(storage.data, { collections: [strictTodos] });
        expect(report.invalid).toEqual([expect.objectContaining({ collection: 'app.todo', id: 1, v: 2 })]);
    });
});

describe('in a real file', () => {
    const dir = tempDir();

    it('dumps and checks a file opened read only, made by nothing', async () => {
        const file = path.join(dir(), 'jarvis.ledger');
        await (await sample(file)).close();
        const mtime = fs.statSync(file).mtimeMs;
        await dump(file);
        await check(file);
        expect(fs.statSync(file).mtimeMs).toBe(mtime);
        await expect(dump(path.join(dir(), 'none.ledger'))).rejects.toThrow();
        expect(fs.existsSync(path.join(dir(), 'none.ledger'))).toBe(false);
    });
});

describe('the package', () => {
    it('imports only node:, zod, and its own files', () => {
        const folder = path.join(import.meta.dirname, '..', 'src');
        for (const file of fs.readdirSync(folder)) {
            const text = fs.readFileSync(path.join(folder, file), 'utf8');
            for (const [, from] of text.matchAll(/from '([^']+)'/g)) expect(from, `${file}: ${from}`).toMatch(/^(node:|zod$|\.\/)/);
        }
    });
});
