import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { type Collection, defineCollection, LedgerDB, MemoryStorage } from '../index.ts';
import { crc } from '../src/block.ts';
import { notSystem, open, owner, system, todo, todos, type Todo } from './helpers.ts';

/** A storage whose rewrite fails while `failing` is set: a full disk, for a purge's compaction. */
class FullDisk extends MemoryStorage {
    failing = true;
    override async rewrite(chunks: AsyncIterable<Buffer>): Promise<void> {
        if (this.failing) throw new Error('ENOSPC: no space left on device');
        return super.rewrite(chunks);
    }
}

describe('a write is skipped as unchanged only when its bytes are', () => {
    it('writes a value with the same length and checksum as the one before', async () => {
        // Two bodies of the same length whose CRC-32s match.
        const before = '{"t":"jrfli4YztoJr"}';
        const after = '{"t":"kiYC5YXd8NDO"}';
        expect(crc(Buffer.from(before))).toBe(crc(Buffer.from(after)));
        const storage = new MemoryStorage();
        const notes = (await open(storage)).as(owner).collection('notes');
        await notes.insertOne({ _id: 1, t: 'jrfli4YztoJr' });
        expect(await notes.updateOne(1, { t: 'kiYC5YXd8NDO' })).toBe(true);
        expect(await notes.get(1)).toEqual({ _id: 1, t: 'kiYC5YXd8NDO' });
        expect(await (await open(storage)).collection('notes').get(1)).toEqual({ _id: 1, t: 'kiYC5YXd8NDO' });
        // The same value again is still no change.
        const size = storage.size();
        await notes.updateOne(1, { t: 'kiYC5YXd8NDO' });
        expect(storage.size()).toBe(size);
    });
});

describe("a change's meta is kept as written", () => {
    it('neither the caller changing its object after, nor a reader changing what it got, reaches the file', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const meta: Record<string, unknown> = { by: 'owner', action: 'note.add' };
        await db.as(meta).collection(todos).insertOne(todo(1, 'first'));
        await db.as(owner).collection(todos).insertOne(todo(2, 'second'));
        meta.action = 'something.else';
        const first = (await db.listChanges()).find((change) => change.meta?.action === 'note.add')!;
        first.meta!.by = 'a reader';
        expect((await db.getChange(first.id))!.meta).toEqual({ by: 'owner', action: 'note.add' });
        // A purge makes the compaction write change records again from what is kept.
        await db.as(owner).collection(todos).purge([2]);
        expect((await (await open(storage)).getChange(first.id))!.meta).toEqual({ by: 'owner', action: 'note.add' });
    });
});

describe('a key named __proto__', () => {
    it('is kept as a field, never taken for the prototype', async () => {
        const storage = new MemoryStorage();
        const notes = (await open(storage)).as(owner).collection('notes');
        const doc = JSON.parse('{"_id":1,"a":1,"__proto__":{"admin":true}}') as { _id: number };
        await notes.insertOne(doc);
        for (const got of [await notes.get(1), await (await open(storage)).collection('notes').get(1)]) {
            expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
            expect(Object.prototype.hasOwnProperty.call(got, '__proto__')).toBe(true);
            expect((got as { admin?: boolean }).admin).toBeUndefined();
            expect(Object.getOwnPropertyDescriptor(got, '__proto__')!.value).toEqual({ admin: true });
        }
    });

    it('is refused in a schema that has no such field', async () => {
        const notes = (await open(new MemoryStorage())).as(owner).collection(todos);
        const doc = JSON.parse('{"_id":1,"title":"a","due":null,"__proto__":{"admin":true}}');
        await expect(notes.insertOne(doc)).rejects.toMatchObject({ code: 'invalid' });
    });
});

describe('a record that can no longer be read', () => {
    const strictTitle = defineCollection({ name: 'app.todo', schema: z.object({ _id: z.number(), title: z.number(), due: z.null() }) });

    it('is listed in damage(), logged, and never written over; deleteOne still takes it', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'a title, not a number'));
        await db.close();
        // The schema tightened without a new version: the record no longer decodes.
        const error = vi.fn();
        const reopened = await LedgerDB.open({ storage, collections: [strictTitle], log: { error } });
        const col = reopened.as(owner).collection(strictTitle);
        expect(await col.ids()).toEqual([]);
        expect(reopened.damage()).toEqual([expect.objectContaining({ reason: expect.stringContaining('app.todo 1 version 1') })]);
        expect(error).toHaveBeenCalledWith("Ledger DB: a record can't be read, and is left out", expect.objectContaining({ id: 1 }));
        await expect(col.insertOne({ _id: 1, title: 2, due: null })).rejects.toMatchObject({ code: 'damaged' });
        await expect(col.upsert({ _id: 1, title: 2, due: null })).rejects.toMatchObject({ code: 'damaged' });
        await expect(col.replaceOne(1, { title: 2, due: null })).rejects.toMatchObject({ code: 'damaged' });
        await expect(col.updateOne(1, { title: 2 })).rejects.toMatchObject({ code: 'damaged' });
        expect(await col.deleteOne(1)).toBe(true);
        expect(await col.insertOne({ _id: 1, title: 2, due: null })).toBe(1);
    });

    it('a read after close fails with closed, not "not there"', async () => {
        const db = await open(new MemoryStorage());
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        await db.close();
        await expect(db.collection(todos).get(1)).rejects.toMatchObject({ code: 'closed' });
    });
});

describe('a purge whose rewrite fails', () => {
    it('says so with purge-pending; the database still opens; a later compaction takes the bytes out', async () => {
        const storage = new FullDisk();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'secret-seven'));
        await db.as(owner).collection(todos).insertOne(todo(2, 'kept'));
        await expect(db.as(owner).collection(todos).purge([1])).rejects.toMatchObject({ code: 'purge-pending' });
        expect(await db.collection(todos).ids()).toEqual([2]);
        expect(db.stats().purgePending).toBe(true);
        await db.close();

        const error = vi.fn();
        const reopened = await open(storage, { log: { error } }); // used to throw at every open while the disk was full
        expect(await reopened.collection(todos).ids()).toEqual([2]);
        expect(reopened.stats().purgePending).toBe(true);
        expect(error).toHaveBeenCalledWith(expect.stringContaining("a purge's rewrite couldn't finish"), expect.anything());

        storage.failing = false;
        await reopened.compact();
        expect(reopened.stats().purgePending).toBe(false);
        expect(storage.data.includes(Buffer.from('secret-seven'))).toBe(false);
    });
});

describe('a schema without _id', () => {
    const plain = defineCollection({ name: 'app.plain', schema: z.object({ title: z.string() }) });

    it('still gives every document its _id, and the calls on many find them', async () => {
        const storage = new MemoryStorage();
        const col = (await LedgerDB.open({ storage, collections: [plain] })).as(owner).collection(plain);
        const a = await col.insertOne({ title: 'a' });
        const b = await col.insertOne({ title: 'b' });
        expect(await col.find()).toEqual([
            { _id: a, title: 'a' },
            { _id: b, title: 'b' }
        ]);
        expect(await col.updateMany({}, { title: 'c' })).toBe(2);
        expect(await col.find()).toEqual([
            { _id: a, title: 'c' },
            { _id: b, title: 'c' }
        ]);
        expect(await col.deleteMany()).toBe(2);
        expect(await col.ids()).toEqual([]);
    });

    it('bytes are deleted by deleteMany too', async () => {
        const blobs = (await open(new MemoryStorage())).as(owner).collection<Uint8Array>('blobs');
        await blobs.insertOne(new Uint8Array([1]));
        await blobs.insertOne(new Uint8Array([2]));
        expect(await blobs.deleteMany()).toBe(2);
        expect(await blobs.ids()).toEqual([]);
    });
});

describe('undo after a schema migration', () => {
    const v1 = defineCollection({ name: 'app.note', schema: z.object({ _id: z.number(), title: z.string() }) });
    const v2 = defineCollection({
        name: 'app.note',
        schema: z.object({ _id: z.number(), name: z.string() }),
        version: 2,
        migrations: { 2: ({ title, ...rest }: { title: string }) => ({ ...rest, name: title }) }
    });

    it('looks past the migration: the change before it is undone, in the new shape', async () => {
        const storage = new MemoryStorage();
        const db = await LedgerDB.open({ storage, collections: [v1] });
        await db.as(owner).collection(v1).insertOne({ _id: 1, title: 'first' });
        await db.as(owner).collection(v1).updateOne(1, { title: 'second' });
        await db.close();

        const migrated = await LedgerDB.open({ storage, collections: [v2], systemMeta: system });
        expect(await migrated.collection(v2).get(1)).toEqual({ _id: 1, name: 'second' });
        const latest = await migrated.latestUndoable(notSystem);
        expect(latest?.meta).toEqual(owner);
        await migrated.as(owner).undo(latest!.id);
        expect(await migrated.collection(v2).get(1)).toEqual({ _id: 1, name: 'first' });
    });

    it('still refuses an undo over a real change since', async () => {
        const storage = new MemoryStorage();
        const db = await LedgerDB.open({ storage, collections: [v1] });
        await db.as(owner).collection(v1).insertOne({ _id: 1, title: 'first' });
        const [insert] = await db.listChanges();
        await db.close();
        const migrated = await LedgerDB.open({ storage, collections: [v2] });
        await migrated.as(owner).collection(v2).updateOne(1, { name: 'changed after' });
        await expect(migrated.as(owner).undo(insert.id)).rejects.toMatchObject({ code: 'conflict' });
    });
});

describe("a change's collections, misused", () => {
    it('refuses a handle used after its change is over', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        let saved: Collection<Todo> | null = null;
        await db.change(owner, async (tx) => {
            saved = tx.collection(todos);
            await saved.insertOne(todo(1, 'inside'));
        });
        await expect(saved!.insertOne(todo(2, 'after'))).rejects.toMatchObject({ code: 'invalid' });
        await expect(saved!.get(1)).rejects.toMatchObject({ code: 'invalid' });
        expect(await db.collection(todos).ids()).toEqual([1]);
    });

    it('refuses a change whose callback left a write not awaited: nothing is written', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        let late: Promise<number> | null = null;
        await expect(
            db.change(owner, async (tx) => {
                await tx.collection(todos).insertOne(todo(1, 'awaited'));
                late = tx.collection(todos).insertOne(todo(2, 'not awaited'));
            })
        ).rejects.toMatchObject({ code: 'invalid' });
        await expect(late!).rejects.toMatchObject({ code: 'invalid' });
        expect(await db.collection(todos).ids()).toEqual([]);
    });

    it("refuses, rather than hangs on, a write from inside a change that doesn't go through it", async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        await expect(
            db.change(owner, async () => {
                await db.collection(todos).insertOne(todo(1, 'outside the change'));
            })
        ).rejects.toMatchObject({ code: 'invalid' });
        expect(await db.collection(todos).ids()).toEqual([]);
        expect(await db.collection(todos).insertOne(todo(2, 'after'))).toBe(2);
    });
});
