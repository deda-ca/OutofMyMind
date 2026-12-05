import { describe, expect, it } from 'vitest';

import { MemoryStorage, type LedgerDB } from '../index.ts';
import { conversations, messages, open, owner, sessions, system, todo, todos } from './helpers.ts';

/** A storage whose reads yield, as a file's do, so reads and a compaction take turns; `during` is called as a rewrite starts and once its copy is in place. */
class SlowStorage extends MemoryStorage {
    during: (() => void) | null = null;

    override async readAt(offset: number, length: number): Promise<Buffer> {
        await new Promise((resolve) => setImmediate(resolve));
        return super.readAt(offset, length);
    }

    override async rewrite(chunks: AsyncIterable<Buffer>): Promise<void> {
        this.during?.();
        await super.rewrite(chunks);
        this.during?.();
    }
}

async function filled(storage: SlowStorage): Promise<LedgerDB> {
    const db = await open(storage);
    // Old versions of a session aren't kept, so a compaction drops them and every block after them moves.
    for (let k = 0; k < 5; k++)
        await db
            .as(system)
            .collection(sessions)
            .upsert({ _id: 4, token: `t${k}` });
    await db
        .as(owner)
        .collection(todos)
        .insertMany([todo(10, 'Buy milk'), todo(11, 'Secret'), todo(12, 'Call mum')]);
    await db.as(owner).collection(todos).updateOne(10, { title: 'Buy oat milk' });
    await db.change(owner, async (tx) => {
        await tx.collection(conversations).insertOne({ _id: 20, title: 'Hi' });
        await tx.collection(messages).insertMany([
            { _id: 21, conversationId: 20, text: 'one' },
            { _id: 22, conversationId: 20, text: 'two' }
        ]);
    });
    return db;
}

/** Every kind of read, at once: a start collection (todos), a demand collection (messages), and the changes. */
async function look(db: LedgerDB, changeId: number): Promise<unknown[]> {
    return Promise.all([
        db.collection(todos).get(10),
        db.collection(todos).find({}, { sort: { _id: 1 } }),
        db.collection(todos).count(),
        db.collection(todos).ids(),
        db.collection(todos).history(10),
        db.collection(messages).get(21),
        db.collection(messages).children(20),
        db.collection(messages).history(22),
        db.listChanges(),
        db.getChange(changeId),
        db.latestUndoable()
    ]);
}

describe('Reads during a compaction', () => {
    it('wait for compact() and see the whole database, never a part of it', async () => {
        const storage = new SlowStorage();
        const db = await filled(storage);
        const [last] = await db.listChanges({ limit: 1 });
        const before = await look(db, last.id);
        expect(before[2]).toBe(3);
        expect(before[5]).toMatchObject({ text: 'one' });

        const during: Promise<unknown[]>[] = [];
        storage.during = () => during.push(look(db, last.id));
        const size = storage.size();
        await db.compact();
        storage.during = null;
        expect(storage.size()).toBeLessThan(size); // the blocks moved
        const after = await look(db, last.id);
        expect(after.slice(0, 8)).toEqual(before.slice(0, 8)); // the records are as they were; only the sessions' emptied changes are gone
        expect(during).toHaveLength(2);
        for (const seen of await Promise.all(during)) expect(seen).toEqual(after);
    });

    it('wait for a purge and see the database after it', async () => {
        const storage = new SlowStorage();
        const db = await filled(storage);
        const [last] = await db.listChanges({ limit: 1 });
        const before = await look(db, last.id);

        const during: Promise<unknown[]>[] = [];
        storage.during = () => during.push(look(db, last.id));
        await db.as(owner).collection(todos).purge([11]);
        storage.during = null;
        const after = await look(db, last.id);
        expect(after).not.toEqual(before);
        expect(after[2]).toBe(2);
        expect((after[1] as { _id: number }[]).map((doc) => doc._id)).toEqual([10, 12]);
        expect(after[5]).toMatchObject({ text: 'one' });
        expect(after[9]).toMatchObject({ id: last.id });
        expect(during).toHaveLength(2);
        for (const seen of await Promise.all(during)) expect(seen).toEqual(after);
    });

    it('find the old state whole when the compaction fails', async () => {
        const storage = new SlowStorage();
        const db = await filled(storage);
        const [last] = await db.listChanges({ limit: 1 });
        const before = await look(db, last.id);
        const data = storage.data;

        const during: Promise<unknown[]>[] = [];
        storage.during = () => during.push(look(db, last.id));
        storage.failRewrite = true;
        await expect(db.compact()).rejects.toThrow('a crash during the rewrite');
        expect(storage.data).toBe(data);
        expect(during).toHaveLength(1); // the copy was never put in place
        for (const seen of await Promise.all(during)) expect(seen).toEqual(before);
        expect(await look(db, last.id)).toEqual(before);
        await db.as(owner).collection(todos).insertOne(todo(13, 'After'));
        expect(await db.collection(todos).count()).toBe(4);
    });

    it('run side by side when no compaction is running', async () => {
        const storage = new SlowStorage();
        const db = await filled(storage);
        const order: string[] = [];
        const slow = db
            .collection(messages)
            .children(20)
            .then(() => order.push('children'));
        const quick = db
            .collection(todos)
            .get(10)
            .then(() => order.push('get'));
        await Promise.all([slow, quick]);
        expect(order).toEqual(['get', 'children']); // the read held in memory didn't wait for the one reading the file
    });
});
