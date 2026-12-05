import { describe, expect, it } from 'vitest';

import { check, MemoryStorage, type LedgerDB, type LedgerReader } from '../index.ts';
import { conversations, messages, newId, open, owner, sample, sessions, system, todo, todos } from './helpers.ts';

// The read calls a viewer needs (docs/ledger-viewer.md, Needs from Ledger DB): answered by the index, a body read only
// when it is returned.

/** A database whose clock moves a minute a change, with a conversation of `count` messages (read on demand). */
async function conversation(storage: MemoryStorage, count: number): Promise<{ db: LedgerDB; ids: number[] }> {
    let minute = 0;
    const db = await open(storage, { clock: () => new Date(Date.UTC(2026, 11, 4, 10, minute++)) });
    await db.as(owner).collection(conversations).insertOne({ _id: 10, title: 'Hi' });
    const ids: number[] = [];
    for (let k = 0; k < count; k++)
        ids.push(
            await db
                .as(owner)
                .collection(messages)
                .insertOne({ conversationId: 10, text: `Message ${k}` })
        );
    return { db, ids };
}

/** The bytes a call reads. */
async function bytesReadBy(storage: MemoryStorage, call: () => Promise<unknown>): Promise<number> {
    const before = storage.bytesRead;
    await call();
    return storage.bytesRead - before;
}

describe('collection.entries', () => {
    it('pages the current records by id, both ways, with no body read', async () => {
        const storage = new MemoryStorage();
        const { db, ids } = await conversation(storage, 12);
        const handle = db.collection(messages);
        let first: Awaited<ReturnType<typeof handle.entries>> = [];
        const read = await bytesReadBy(storage, async () => {
            first = await handle.entries({ limit: 5 });
        });
        expect(read).toBe(0);
        expect(first.map((entry) => entry.id)).toEqual(ids.slice(0, 5));
        expect(first[0]).toMatchObject({ v: 1, deleted: false, parent: 10, type: 'json', schemaVersion: 1 });
        expect(first[0].bytes).toBeGreaterThan(0);
        expect(first[0].at).toBeInstanceOf(Date);
        expect(first[0].change).toBeGreaterThan(0);
        const next = await handle.entries({ after: first.at(-1)!.id, limit: 5 });
        expect(next.map((entry) => entry.id)).toEqual(ids.slice(5, 10));
        const newest = await handle.entries({ order: -1, limit: 3 });
        expect(newest.map((entry) => entry.id)).toEqual(ids.slice(-3).reverse());
        const older = await handle.entries({ order: -1, before: newest.at(-1)!.id, limit: 3 });
        expect(older.map((entry) => entry.id)).toEqual(ids.slice(-6, -3).reverse());
    });

    it('gives the deleted records, or one parent’s children', async () => {
        const storage = new MemoryStorage();
        const { db, ids } = await conversation(storage, 4);
        await db.as(owner).collection(messages).deleteOne(ids[1]);
        const handle = db.collection(messages);
        expect((await handle.entries()).map((entry) => entry.id)).toEqual([ids[0], ids[2], ids[3]]);
        expect(await handle.entries({ deleted: true })).toEqual([expect.objectContaining({ id: ids[1], v: 2, deleted: true, bytes: 0, parent: null })]);
        expect((await handle.entries({ parent: 10 })).map((entry) => entry.id)).toEqual([ids[0], ids[2], ids[3]]);
        expect(await handle.entries({ parent: 99 })).toEqual([]);
        expect(await db.collection('app.none').entries()).toEqual([]);
    });
});

describe('collection.versions', () => {
    it('gives every version from the index, with no body read', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        let versions: Awaited<ReturnType<ReturnType<typeof db.collection<typeof todos>>['versions']>> = [];
        expect(
            await bytesReadBy(storage, async () => {
                versions = await db.collection(todos).versions(5);
            })
        ).toBe(0);
        expect(versions.map(({ v, deleted }) => ({ v, deleted }))).toEqual([
            { v: 1, deleted: false },
            { v: 2, deleted: true }
        ]);
        expect(versions[1].offset).toBeGreaterThan(versions[0].offset);
        const history = await db.collection(todos).history(1);
        expect((await db.collection(todos).versions(1)).map((entry) => entry.change)).toEqual(history.map((entry) => entry.change));
        expect(await db.collection(todos).versions(404)).toEqual([]);
    });
});

describe('stats by collection', () => {
    it('gives what check gives, from the index, with no body read', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        let stats: ReturnType<LedgerDB['stats']> = { size: 0, wanted: 0, purgePending: false };
        expect(
            await bytesReadBy(storage, async () => {
                stats = db.stats({ collections: true });
            })
        ).toBe(0);
        const report = await check(storage.data);
        for (const item of report.collections) expect(stats.collections!.find((c) => c.n === item.n)).toEqual(item);
        expect(stats.collections!.slice(0, 2).map((c) => c.name)).toEqual(['system.collection', 'system.change']);
        expect(stats.collections![1].documents).toBe(report.changes);
        expect(db.stats().collections).toBeUndefined();
        const todoStats = stats.collections!.find((c) => c.name === 'app.todo')!;
        expect(todoStats).toMatchObject({ documents: 1, deleted: 1, versions: 4 });
    });
});

describe('listChanges by the index', () => {
    it('pages by cursor: the pages make the whole list', async () => {
        const storage = new MemoryStorage();
        const { db } = await conversation(storage, 9);
        const all = await db.listChanges();
        const pages = [];
        let before: number | undefined;
        for (;;) {
            const page = await db.listChanges({ before, limit: 4 });
            if (!page.length) break;
            pages.push(...page);
            before = page.at(-1)!.id;
        }
        expect(pages.map((c) => c.id)).toEqual(all.map((c) => c.id));
    });

    it('reads no body of a change outside the time asked for', async () => {
        const storage = new MemoryStorage();
        await conversation(storage, 20);
        // Opened again, so no change body is in memory from its writing.
        const again = new MemoryStorage(Buffer.from(storage.data));
        const db = await open(again);
        const all = await db.listChanges();
        const asked = all.slice(5, 8);
        let found: Awaited<ReturnType<typeof db.listChanges>> = [];
        const read = await bytesReadBy(again, async () => {
            found = await db.listChanges({ since: asked.at(-1)!.at, until: asked[0].at });
        });
        expect(found.map((c) => c.id)).toEqual(asked.map((c) => c.id));
        // Three change bodies, a few hundred bytes: not the twenty.
        expect(read).toBeGreaterThan(0);
        expect(read).toBeLessThan(3 * 200);
    });

    it('finds a record’s changes by its versions, and purges by the index', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const viaBodies = (await db.listChanges()).filter((c) => c.records.some((r) => r.collection === 'app.todo' && r.id === 1));
        expect((await db.listChanges({ collection: 'app.todo', id: 1 })).map((c) => c.id)).toEqual(viaBodies.map((c) => c.id));
        expect(await db.listChanges({ purges: true })).toEqual([]);
        await db.as(owner).collection(todos).insertOne(todo(newId(), 'Secret'));
        const [made] = await db.listChanges({ limit: 1 });
        await db.as(owner).collection(todos).purge([made.records[0].id]);
        const purges = await db.listChanges({ purges: true });
        expect(purges).toEqual([expect.objectContaining({ purged: [{ collection: 'app.todo', id: made.records[0].id }] })]);
    });

    it('keeps no body a listing reads; getChange does', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const reopened = await open(new MemoryStorage(Buffer.from(storage.data)));
        const fresh = (reopened as unknown as { engine: { bodies: Map<number, unknown> } }).engine.bodies;
        const kept = fresh.size;
        const all = await reopened.listChanges();
        expect(all.length).toBeGreaterThan(kept);
        expect(fresh.size).toBe(kept);
        const notKept = all.find((change) => !fresh.has(change.id))!;
        await reopened.getChange(notKept.id);
        expect(fresh.has(notKept.id)).toBe(true);
        await db.close();
    });
});

describe('collectionHistory', () => {
    it('gives each version of a collection’s record, with its change', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).createCollection('app.note', { schema: { type: 'object', properties: { text: { type: 'string' } } } });
        await db.as(owner).updateCollection('app.note', { history: 'none' });
        await db.as(owner).renameCollection('app.note', 'app.jotting');
        const history = await db.collectionHistory('app.jotting');
        expect(history.map((item) => [item.v, item.record?.name, item.record?.history])).toEqual([
            [1, 'app.note', 'forever'],
            [2, 'app.note', 'none'],
            [3, 'app.jotting', 'none']
        ]);
        const change = await db.getChange(history[2].change);
        expect(change?.meta).toEqual(owner);
        expect(await db.collectionHistory('app.none')).toEqual([]);
    });
});

describe('LedgerReader', () => {
    it('is a LedgerDB without its writes', async () => {
        const db = await open(new MemoryStorage());
        await db.as(system).collection(sessions).upsert({ _id: 4, token: 'abc' });
        const reader: LedgerReader = db;
        expect(await reader.collection('auth.session').get(4)).toEqual({ _id: 4, token: 'abc' });
        // @ts-expect-error A reader has no write calls.
        void reader.collection('auth.session').insertOne;
        // @ts-expect-error Nor the database's.
        void reader.compact;
    });
});
