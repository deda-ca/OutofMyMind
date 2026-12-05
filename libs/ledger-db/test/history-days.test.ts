import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineCollection, LedgerDB, LedgerError, MemoryStorage } from '../index.ts';
import { newId, owner } from './helpers.ts';

// The `{ days }` history rule (docs/ledger-db.md, The workspace's history): compaction lets go of versions replaced more
// than the days ago, each record's newest always kept; and a collection kept by another's versions (`keptBy`), whose
// records no kept version names are dropped.

const DAY = 86_400_000;

const notes = defineCollection({
    name: 'app.note',
    schema: z.object({ _id: z.number(), text: z.string(), body: z.number().nullable() }),
    history: { days: 10 },
    load: 'demand'
});
const bodies = defineCollection<Uint8Array>({ name: 'app.body', history: 'none', load: 'demand', keptBy: { collection: 'app.note', field: 'body' } });

/** A database whose clock is moved by the test. */
async function openAt(storage: MemoryStorage, at: { now: Date }): Promise<LedgerDB> {
    return LedgerDB.open({ storage, collections: [notes, bodies], newId, clock: () => at.now });
}

const textOf = (bytes: Uint8Array | undefined) => (bytes ? Buffer.from(bytes).toString() : undefined);

describe('the { days } history rule', () => {
    it("lets go of versions replaced more than the days ago, keeping each record's newest", async () => {
        const at = { now: new Date('2026-01-01T10:00:00Z') };
        const storage = new MemoryStorage();
        const db = await openAt(storage, at);
        const col = db.as(owner).collection(notes);
        await col.insertOne({ _id: 1, text: 'v1', body: null });
        at.now = new Date(at.now.getTime() + DAY);
        await col.updateOne(1, { text: 'v2' }); // v1 replaced on day 1
        at.now = new Date(at.now.getTime() + 5 * DAY);
        await col.updateOne(1, { text: 'v3' }); // v2 replaced on day 6
        await col.insertOne({ _id: 2, text: 'untouched', body: null });

        at.now = new Date('2026-01-14T10:00:00Z'); // the cutoff is day 4: v1 goes, v2 (replaced on day 6) stays
        await db.compact();
        expect((await db.collection(notes).history(1)).map((entry) => entry.value?.text)).toEqual(['v2', 'v3']);
        expect((await db.collection(notes).versions(1)).map((entry) => entry.v)).toEqual([2, 3]);

        at.now = new Date('2026-02-20T10:00:00Z'); // long after: only the newest of each
        await db.compact();
        expect((await db.collection(notes).history(1)).map((entry) => entry.value?.text)).toEqual(['v3']);
        expect((await db.collection(notes).history(2)).map((entry) => entry.value?.text)).toEqual(['untouched']);
        expect(storage.data.toString()).not.toContain('"v1"');
        await db.close();
    });

    it('counts what it will let go in what the file no longer wants', async () => {
        const at = { now: new Date('2026-01-01T10:00:00Z') };
        const storage = new MemoryStorage();
        const db = await openAt(storage, at);
        for (let k = 0; k < 5; k++)
            await db
                .as(owner)
                .collection(notes)
                .upsert({ _id: 1, text: `version ${k}`, body: null });
        expect(db.stats().wanted).toBe(storage.size());
        at.now = new Date('2026-03-01T10:00:00Z');
        expect(db.stats().wanted).toBeLessThan(storage.size());
        await db.compact();
        expect(db.stats().wanted).toBe(storage.size());
        await db.close();
    });

    it('lets a record deleted more than the days ago go whole, and keeps one deleted since', async () => {
        const at = { now: new Date('2026-01-01T10:00:00Z') };
        const db = await openAt(new MemoryStorage(), at);
        const col = db.as(owner).collection(notes);
        await col.insertOne({ _id: 1, text: 'old', body: null });
        await col.insertOne({ _id: 2, text: 'recent', body: null });
        await col.deleteOne(1);
        at.now = new Date('2026-01-25T10:00:00Z');
        await col.deleteOne(2);
        await db.compact();
        expect(await db.collection(notes).versions(1)).toEqual([]);
        // Deleted within the days: its delete and the version before it, so it can be brought back.
        expect((await db.collection(notes).history(2)).map((entry) => entry.value?.text ?? null)).toEqual(['recent', null]);
        await db.close();
    });

    it('refuses to undo a change whose version before was let go', async () => {
        const at = { now: new Date('2026-01-01T10:00:00Z') };
        const db = await openAt(new MemoryStorage(), at);
        const col = db.as(owner).collection(notes);
        await col.insertOne({ _id: 1, text: 'first', body: null });
        const change = await db.change(owner, (tx) => tx.collection(notes).updateOne(1, { text: 'second' }));
        at.now = new Date('2026-03-01T10:00:00Z');
        await db.compact();
        await expect(db.as(owner).undo(change!.id)).rejects.toMatchObject({ code: 'not-undoable' });
        await db.close();
    });

    it('lists a record’s changes by its versions, as for one kept for ever', async () => {
        const at = { now: new Date('2026-01-01T10:00:00Z') };
        const db = await openAt(new MemoryStorage(), at);
        await db.as(owner).collection(notes).insertOne({ _id: 1, text: 'a', body: null });
        await db.as(owner).collection(notes).insertOne({ _id: 2, text: 'b', body: null });
        await db.as(owner).collection(notes).updateOne(1, { text: 'c' });
        expect((await db.listChanges({ collection: notes.name, id: 1 })).length).toBe(2);
        await db.close();
    });

    it('takes its days from the file once set at run time, and only its days', async () => {
        const at = { now: new Date('2026-01-01T10:00:00Z') };
        const storage = new MemoryStorage();
        const db = await openAt(storage, at);
        expect(db.listCollections().find((col) => col.name === notes.name)?.history).toEqual({ days: 10 });
        const change = await db.as(owner).updateCollection(notes.name, { history: { days: 30 } });
        expect(change).not.toBeNull();
        expect(await db.as(owner).updateCollection(notes.name, { history: { days: 30 } })).toBeNull(); // the same: nothing written
        await expect(db.as(owner).updateCollection(notes.name, { history: 'forever' })).rejects.toMatchObject({ code: 'declared' });
        await expect(db.as(owner).updateCollection(notes.name, { history: { days: 5 }, load: 'start' })).rejects.toMatchObject({ code: 'declared' });
        await expect(db.as(owner).updateCollection(notes.name, { history: { days: 0 } })).rejects.toBeInstanceOf(LedgerError);
        await expect(db.as(owner).updateCollection(bodies.name, { history: { days: 5 } })).rejects.toMatchObject({ code: 'declared' });
        await expect(db.as(owner).undo(change!.id)).rejects.toMatchObject({ code: 'not-undoable' });
        await db.close();

        // Opened again with the declaration's 10 days: the file's 30 stand, and nothing is written for it.
        const size = storage.size();
        const again = await openAt(storage, at);
        expect(again.listCollections().find((col) => col.name === notes.name)?.history).toEqual({ days: 30 });
        expect(storage.size()).toBe(size);
        // The rule applies: a version replaced 20 days ago is kept under 30 days.
        await again.as(owner).collection(notes).insertOne({ _id: 1, text: 'a', body: null });
        await again.as(owner).collection(notes).updateOne(1, { text: 'b' });
        at.now = new Date(at.now.getTime() + 20 * DAY);
        await again.compact();
        expect((await again.collection(notes).versions(1)).length).toBe(2);
        await again.close();
    });
});

describe('a collection kept by the versions of another (keptBy)', () => {
    it('drops the records no kept version names, and keeps the rest, the same bytes once', async () => {
        const at = { now: new Date('2026-01-01T10:00:00Z') };
        const storage = new MemoryStorage();
        const db = await openAt(storage, at);
        const put = async (id: number, text: string, bytes: string) =>
            db.change(owner, async (tx) => {
                const body = await tx.collection(bodies).insertOne(new Uint8Array(Buffer.from(bytes)));
                await tx.collection(notes).upsert({ _id: id, text, body });
                return body;
            });
        await put(1, 'one', 'FIRST-BYTES');
        at.now = new Date(at.now.getTime() + DAY);
        await put(1, 'two', 'SECOND-BYTES');
        await put(2, 'other', 'OTHER-BYTES');
        const ids = await db.collection(bodies).ids();
        expect(ids.length).toBe(3);

        // Within the days, every version is kept, and every body it names.
        await db.compact();
        expect((await db.collection(bodies).ids()).length).toBe(3);

        // The first version let go: its body with it.
        at.now = new Date('2026-02-20T10:00:00Z');
        await db.compact();
        const left = await Promise.all((await db.collection(bodies).ids()).map(async (id) => textOf(await db.collection(bodies).get(id))));
        expect(left.sort()).toEqual(['OTHER-BYTES', 'SECOND-BYTES']);
        expect(storage.data.toString()).not.toContain('FIRST-BYTES');

        // A note purged: its body goes with the purge's compaction.
        await db.as(owner).collection(notes).purge([2]);
        expect(storage.data.toString()).not.toContain('OTHER-BYTES');
        expect(storage.data.toString()).toContain('SECOND-BYTES');
        await db.close();
    });

    it('keeps the record in its stored rules, read back by a file opened with nothing but the package', async () => {
        const storage = new MemoryStorage();
        const db = await openAt(storage, { now: new Date('2026-01-01T10:00:00Z') });
        await db.close();
        const bare = await LedgerDB.open({ storage, newId, clock: () => new Date('2026-01-01T10:00:00Z') });
        const listed = bare.listCollections();
        expect(listed.find((col) => col.name === notes.name)?.history).toEqual({ days: 10 });
        expect(listed.find((col) => col.name === bodies.name)?.history).toBe('none');
        await bare.close();
    });
});
