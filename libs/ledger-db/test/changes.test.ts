import { describe, expect, it, vi } from 'vitest';

import { MemoryStorage, type ChangeEvent } from '../index.ts';
import { clock, conversations, jarvis, lines, messages, notSystem, open, owner, sample, sessions, system, todo, todos } from './helpers.ts';

describe('versions and history', () => {
    it("keeps every version, each with its change, its time and its change's meta", async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const history = await db.collection(todos).history(1);
        expect(history.map((h) => [h.v, h.value?.title])).toEqual([
            [1, 'Buy milk'],
            [2, 'Buy oat milk']
        ]);
        expect(history[0].at).toEqual(clock());
        expect((await db.getChange(history[1].change))!.meta).toEqual(jarvis);
        expect(await db.collection(todos).version(1, 1)).toMatchObject({ title: 'Buy milk' });
        expect(await db.collection(todos).version(1, 9)).toBeUndefined();

        const deleted = await db.collection(todos).history(5);
        expect(deleted.map((h) => h.value)).toEqual([todo(5, 'Gone soon'), null]);
        expect(await db.collection(todos).get(5)).toBeUndefined();
        expect(await db.collection(todos).version(5, 2)).toBeNull();

        const reopened = await open(storage);
        expect((await reopened.collection(todos).history(1)).map((h) => h.v)).toEqual([1, 2]);
    });

    it("keeps only the current version of a collection with history 'none', and its old versions go at the next compaction", async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        expect((await db.collection(sessions).history(4)).map((h) => h.value?.token)).toEqual(['abc']);
        expect(lines(storage).filter((line) => line.includes('"first"'))).toHaveLength(1); // still in the file
        await db.compact();
        expect(storage.data.toString()).not.toContain('"first"');
        expect(await db.collection(sessions).get(4)).toEqual({ _id: 4, token: 'abc' });
    });

    it('writes nothing for a write that changes nothing', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const size = storage.size();
        expect(await db.as(owner).collection(todos).updateOne(1, { title: 'Buy oat milk' })).toBe(true);
        expect(await db.change(owner, async (tx) => tx.collection(todos).upsert(todo(1, 'Buy oat milk', new Date('2026-12-05T08:00:00.000Z'))))).toBeNull();
        expect(storage.size()).toBe(size);
    });
});

describe('changes', () => {
    it('writes several records as one change, whole or not at all', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const change = await db.change(jarvis, async (tx) => {
            await tx.collection(todos).insertOne(todo(1, 'a'));
            await tx.collection(todos).insertOne(todo(2, 'b'));
            expect(await tx.collection(todos).ids()).toEqual([1, 2]); // a change sees its own writes
            expect(await db.collection(todos).ids()).toEqual([]); // the rest don't, until it is written
        });
        expect(change).toMatchObject({
            meta: jarvis,
            records: [
                { collection: 'app.todo', id: 1, v: 1 },
                { collection: 'app.todo', id: 2, v: 1 }
            ]
        });
        expect(change!.at).toEqual(clock());
        expect((await db.listChanges())[0].id).toBe(change!.id);
        expect(await db.listChanges({ collection: 'app.todo', id: 2 })).toHaveLength(1);
        expect(await db.listChanges({ test: (meta) => meta?.by === 'owner' })).toEqual([]);
    });

    it('takes changes one at a time, in the order they are made', async () => {
        const db = await open(new MemoryStorage());
        const order: string[] = [];
        await Promise.all([
            db.change(owner, async (tx) => {
                await new Promise((resolve) => setTimeout(resolve, 10));
                order.push('slow');
                await tx.collection(todos).insertOne(todo(1, 'slow'));
            }),
            db.change(owner, async (tx) => {
                order.push('fast');
                expect(await tx.collection(todos).get(1)).toMatchObject({ title: 'slow' });
                await tx.collection(todos).updateOne(1, { title: 'fast' });
            })
        ]);
        expect(order).toEqual(['slow', 'fast']);
        expect((await db.collection(todos).get(1))!.title).toBe('fast');
    });

    it('needs no meta: a change with none, and calls without as()', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.collection(todos).insertOne(todo(1, 'a'));
        const [change] = await db.listChanges({ limit: 1 });
        expect(change.meta).toBeUndefined();
        expect(JSON.parse(lines(storage).at(-1)!)).toEqual({ records: [{ c: 2, i: 1, v: 1 }] });
        expect(() => db.as([] as never)).toThrow();
    });

    it("gives the changes the package makes on its own the caller's systemMeta, so a test like Jarvis's passes over them", async () => {
        const storage = new MemoryStorage();
        const db = await open(storage, { systemMeta: system });
        const [sync] = await db.listChanges();
        expect(sync.meta).toEqual(system);
        expect(sync.records.every((r) => r.collection === 'system.collection')).toBe(true);
        await db.as(owner).collection(todos).insertOne(todo(1, 'a'));
        expect((await db.latestUndoable(notSystem))!.meta).toEqual(owner);
    });

    it('tells the watchers what changed, and a watcher that throws stops nothing', async () => {
        const db = await open(new MemoryStorage(), { log: { error: () => undefined } });
        const events: ChangeEvent[] = [];
        const stop = db.watch((event) => events.push(event));
        db.watch(() => {
            throw new Error('a bad watcher');
        });
        await db.as(owner).collection(todos).insertOne(todo(1, 'a'));
        await db.as(owner).collection(todos).deleteOne(1);
        stop();
        await db.as(owner).collection(todos).insertOne(todo(2, 'b'));
        expect(events.map(({ collection, id, from, to, deleted }) => ({ collection, id, from, to, deleted }))).toEqual([
            { collection: 'app.todo', id: 1, from: 0, to: 1, deleted: false },
            { collection: 'app.todo', id: 1, from: 1, to: 2, deleted: true }
        ]);
    });

    it('makes ids that only grow, even when the id maker goes back', async () => {
        let next = 100;
        const db = await open(new MemoryStorage(), { newId: () => next-- });
        const a = await db.as(owner).collection('notes').insertOne({ text: 'a' });
        const b = await db.as(owner).collection('notes').insertOne({ text: 'b' });
        expect(b).toBeGreaterThan(a);
    });
});

describe('undo', () => {
    it('takes a change back as a new change, and a redo is the undo undone', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const rename = (await db.collection(todos).history(1))[1].change;
        const undo = await db.as(owner).undo(rename);
        expect(undo.undoes).toBe(rename);
        expect((await db.collection(todos).get(1))!.title).toBe('Buy milk');
        expect((await db.collection(todos).history(1)).map((h) => h.v)).toEqual([1, 2, 3]);
        await db.as(owner).undo(undo.id);
        expect((await db.collection(todos).get(1))!.title).toBe('Buy oat milk');

        const inserted = await db.as(owner).collection(todos).insertOne(todo(9, 'new'));
        await db.as(owner).undo((await db.listChanges({ limit: 1 }))[0].id);
        expect(await db.collection(todos).get(inserted)).toBeUndefined();
        expect(await (await open(storage)).collection(todos).get(inserted)).toBeUndefined();
    });

    it('brings back a deleted record and its children with it', async () => {
        const db = await sample(new MemoryStorage());
        await db.as(owner).collection(conversations).deleteOne(2);
        expect(await db.collection(messages).get(3)).toBeUndefined(); // deleted with its parent
        await db.as(owner).undo((await db.listChanges({ limit: 1 }))[0].id);
        expect(await db.collection(messages).get(3)).toEqual({ _id: 3, conversationId: 2, text: 'Hello' });
    });

    it('is refused when a record has changed since, naming the change that changed it', async () => {
        const db = await sample(new MemoryStorage());
        const first = (await db.collection(todos).history(1))[0].change;
        await expect(db.as(owner).undo(first)).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('"by":"jarvis"') });
        await expect(db.as(owner).undo(424242)).rejects.toMatchObject({ code: 'not-found' });
    });

    it('skips a collection that keeps no history, and is refused for a change of only those', async () => {
        const db = await sample(new MemoryStorage());
        const session = (await db.collection(sessions).history(4))[0].change;
        await expect(db.as(owner).undo(session)).rejects.toMatchObject({ code: 'not-undoable' });
    });

    it('undoes a change once the later ones are undone, the record back as it wrote it ("undo both")', async () => {
        const db = await sample(new MemoryStorage());
        const first = (await db.collection(todos).history(1))[1]!.change; // Jarvis's rename
        await db.as(owner).collection(todos).updateOne(1, { title: 'Buy soy milk' });
        const latest = (await db.collection(todos).history(1)).at(-1)!.change;
        await expect(db.as(owner).undo(first)).rejects.toMatchObject({ code: 'conflict' });
        const undone = await db.as(owner).undo(latest);
        await db.as(owner).undo(first);
        expect((await db.collection(todos).get(1))!.title).toBe('Buy milk');
        // Changed to something else since: still refused.
        await db.as(owner).collection(todos).updateOne(1, { title: 'Tea' });
        await expect(db.as(owner).undo(undone.id)).rejects.toMatchObject({ code: 'conflict' });
    });

    it("finds the latest change to undo: the test's, skipping undos, counting a redo", async () => {
        const db = await sample(new MemoryStorage());
        const latest = await db.latestUndoable(notSystem);
        expect(latest!.records).toEqual([{ collection: 'app.todo', id: 5, v: 2 }]); // the delete; the sessions were the server's
        const undo = await db.as(owner).undo(latest!.id);
        expect((await db.latestUndoable(notSystem))!.records).toEqual([{ collection: 'app.todo', id: 5, v: 1 }]);
        const redo = await db.as(owner).undo(undo.id);
        expect((await db.latestUndoable(notSystem))!.id).toBe(redo.id);
        expect((await db.latestUndoable((meta) => meta?.by === 'jarvis'))!.meta).toEqual(jarvis);
        expect(await db.latestUndoable(() => false)).toBeNull();
    });

    it('gives the test the records a change wrote, so a caller can pass over changes of some collections', async () => {
        const db = await sample(new MemoryStorage());
        const seen: { collection: string; id: number }[][] = [];
        const latest = await db.latestUndoable((meta, records) => {
            seen.push(records);
            return notSystem(meta) && !records.every((record) => record.collection === 'app.todo');
        });
        expect(seen[0]).toEqual([{ collection: 'app.todo', id: 5 }]);
        expect(latest!.meta).toEqual(owner);
        expect(latest!.records.map((record) => record.collection).sort()).toEqual(['app.conversation', 'app.message']);
    });
});

describe('purge', () => {
    it('forgets a record for real: every version gone from the file, its children with it, the change kept', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const events: ChangeEvent[] = [];
        db.watch((event) => events.push(event));
        await db.as(owner).collection(conversations).purge([2]);
        expect(storage.data.toString()).not.toContain('Hello');
        expect(storage.data.toString()).not.toContain('"Hi"');
        expect(await db.collection(messages).get(3)).toBeUndefined();
        expect(await db.collection(conversations).history(2)).toEqual([]);
        const [purge] = await db.listChanges({ limit: 1 });
        expect(purge.purged).toEqual([
            { collection: 'app.conversation', id: 2 },
            { collection: 'app.message', id: 3 }
        ]);
        expect(events.map((e) => [e.collection, e.id, e.to, e.purged])).toEqual([
            ['app.conversation', 2, 0, true],
            ['app.message', 3, 0, true]
        ]);
        await expect(db.as(owner).undo(purge.id)).rejects.toMatchObject({ code: 'not-undoable' });
        const reopened = await open(storage);
        expect(await reopened.collection(conversations).ids()).toEqual([]);
        expect((await reopened.getChange(purge.id))!.purged).toHaveLength(2);
        await expect(db.as(owner).collection(todos).purge([77])).rejects.toMatchObject({ code: 'not-found' });
    });

    it('a crash after the purge was written, before its compaction: the next open finishes it', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        storage.failRewrite = true;
        await expect(db.as(owner).collection(todos).purge([1])).rejects.toThrow('a crash during the rewrite');
        expect(storage.data.toString()).toContain('Buy oat milk');
        const reopened = await open(storage);
        expect(storage.data.toString()).not.toContain('Buy oat milk');
        expect(await reopened.collection(todos).get(1)).toBeUndefined();
    });

    it('is a change of its own, never part of another', async () => {
        const db = await sample(new MemoryStorage());
        await expect(db.change(owner, async (tx) => tx.collection(todos).purge([1]))).rejects.toMatchObject({ code: 'invalid' });
    });

    it('leaves the changes that wrote the purged versions, without them', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const change = await db.change(owner, async (tx) => {
            await tx.collection(todos).insertOne(todo(1, 'keep'));
            await tx.collection(todos).insertOne(todo(2, 'forget'));
        });
        await db.as(owner).collection(todos).purge([2]);
        expect((await db.getChange(change!.id))!.records).toEqual([{ collection: 'app.todo', id: 1, v: 1 }]);
        expect((await db.collection(todos).history(1))[0].change).toBe(change!.id);
        expect(storage.data.toString()).not.toContain('forget');
    });
});

describe('the order', () => {
    it("gives each version the time of its change, in seconds since the file's base", async () => {
        let now = new Date('2026-12-04T10:00:00.000Z');
        const storage = new MemoryStorage();
        const db = await open(storage, { clock: () => now });
        now = new Date('2026-12-04T10:05:00.000Z');
        await db.as(owner).collection(todos).insertOne(todo(1, 'a'));
        expect(JSON.parse(lines(storage).at(-2)!)).toMatchObject({ c: 1, a: 300 });
        expect((await (await open(storage)).collection(todos).history(1))[0].at).toEqual(now);
    });

    it('keeps the server out of the way of a test: the system meta passes through untouched', async () => {
        const db = await open(new MemoryStorage());
        const log = vi.fn();
        db.watch(log);
        await db.as(system).collection(sessions).upsert({ _id: 1, token: 't' });
        expect((await db.listChanges({ limit: 1 }))[0].meta).toEqual(system);
    });
});
