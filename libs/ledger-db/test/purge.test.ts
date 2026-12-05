import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineCollection, LedgerDB, MemoryStorage } from '../index.ts';

// A thread holds notes, and a note holds lines: three levels, so grandchildren are tested too.
const threads = defineCollection({ name: 'app.thread', schema: z.object({ _id: z.number(), title: z.string() }) });
const notes = defineCollection({
    name: 'app.note',
    schema: z.object({ _id: z.number(), threadId: z.number(), text: z.string() }),
    load: 'demand',
    parent: { field: 'threadId', collection: 'app.thread' }
});
const lines = defineCollection({ name: 'app.line', schema: z.object({ _id: z.number(), noteId: z.number(), text: z.string() }), parent: { field: 'noteId', collection: 'app.note' } });

let nextId = 5000;
const owner = { by: 'owner' };

function open(storage: MemoryStorage): Promise<LedgerDB> {
    return LedgerDB.open({ storage, collections: [threads, notes, lines], newId: () => ++nextId, clock: () => new Date('2026-12-04T10:00:00.000Z') });
}

/** Whether the text is anywhere in the file's bytes. */
const inFile = (storage: MemoryStorage, text: string): boolean => storage.data.includes(Buffer.from(text));

describe('purge, and children deleted before it', () => {
    it('forgets a child deleted before its parent was, and the parent deleted with its other children', async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        const thread = await db.collection(threads).insertOne({ title: 'Chat' });
        const secret = await db.collection(notes).insertOne({ threadId: thread, text: 'my password is hunter2' });
        const other = await db.collection(notes).insertOne({ threadId: thread, text: 'an ordinary note' });
        await db.collection(notes).deleteOne(secret);
        await db.collection(threads).deleteOne(thread); // takes `other` with it

        await db.collection(threads).purge([thread]);
        expect(inFile(storage, 'hunter2')).toBe(false);
        expect(inFile(storage, 'an ordinary note')).toBe(false);
        expect(await db.collection(notes).history(secret)).toEqual([]);
        expect(await db.collection(notes).history(other)).toEqual([]);
        const [purge] = await db.listChanges({ limit: 1 });
        expect(purge.purged).toEqual(
            expect.arrayContaining([
                { collection: 'app.thread', id: thread },
                { collection: 'app.note', id: secret },
                { collection: 'app.note', id: other }
            ])
        );
        // No change record still names a forgotten version.
        for (const change of await db.listChanges()) expect(change.records.filter((r) => r.id === secret || r.id === other || r.id === thread)).toEqual([]);

        const reopened = await open(storage);
        expect(await reopened.collection(notes).history(secret)).toEqual([]);
        expect(await reopened.collection(threads).history(thread)).toEqual([]);
    });

    it('forgets grandchildren deleted before it, at every level', async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        const thread = await db.collection(threads).insertOne({ title: 'Chat' });
        const note = await db.collection(notes).insertOne({ threadId: thread, text: 'a note' });
        const gone = await db.collection(lines).insertOne({ noteId: note, text: 'a deleted line, secret-one' });
        const kept = await db.collection(lines).insertOne({ noteId: note, text: 'a current line, secret-two' });
        await db.collection(lines).deleteOne(gone);
        await db.collection(notes).deleteOne(note); // takes `kept` with it, and leaves the thread

        await db.collection(threads).purge([thread]);
        expect(inFile(storage, 'secret-one')).toBe(false);
        expect(inFile(storage, 'secret-two')).toBe(false);
        expect(inFile(storage, 'a note')).toBe(false);
        expect(await db.collection(lines).history(gone)).toEqual([]);
        expect(await db.collection(lines).history(kept)).toEqual([]);
        expect(await db.collection(notes).history(note)).toEqual([]);
    });

    it('still takes current children, and leaves other parents’ children', async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        const thread = await db.collection(threads).insertOne({ title: 'Chat' });
        const another = await db.collection(threads).insertOne({ title: 'Another' });
        const note = await db.collection(notes).insertOne({ threadId: thread, text: 'secret-three' });
        const line = await db.collection(lines).insertOne({ noteId: note, text: 'secret-four' });
        const stays = await db.collection(notes).insertOne({ threadId: another, text: 'stays here' });

        await db.collection(threads).purge([thread]);
        expect(inFile(storage, 'secret-three')).toBe(false);
        expect(inFile(storage, 'secret-four')).toBe(false);
        expect(await db.collection(notes).get(note)).toBeUndefined();
        expect(await db.collection(lines).get(line)).toBeUndefined();
        expect(await db.collection(notes).get(stays)).toEqual({ _id: stays, threadId: another, text: 'stays here' });
        expect(await db.collection(notes).children(another)).toHaveLength(1);
    });

    it('leaves a child moved to another parent, its versions from before the move too, until that one is purged', async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        const from = await db.collection(threads).insertOne({ title: 'From' });
        const to = await db.collection(threads).insertOne({ title: 'To' });
        const note = await db.collection(notes).insertOne({ threadId: from, text: 'written under the first, secret-five' });
        await db.collection(notes).updateOne(note, { threadId: to, text: 'moved' });
        await db.collection(threads).deleteOne(from);

        // The note belongs to `to` now: purging `from` doesn't take it, nor its history.
        await db.collection(threads).purge([from]);
        expect(await db.collection(notes).get(note)).toEqual({ _id: note, threadId: to, text: 'moved' });
        expect((await db.collection(notes).history(note)).map((entry) => entry.value?.text)).toEqual(['written under the first, secret-five', 'moved']);

        // Moved, then deleted under its new parent: purging that parent takes every version.
        await db.collection(notes).deleteOne(note);
        await db.collection(threads).deleteOne(to);
        await db.collection(threads).purge([to]);
        expect(inFile(storage, 'secret-five')).toBe(false);
        expect(await db.collection(notes).history(note)).toEqual([]);
    });
});

describe('going back in a moved child’s history, its old parent gone', () => {
    async function moved(purge: boolean) {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        const from = await db.collection(threads).insertOne({ title: 'From' });
        const to = await db.collection(threads).insertOne({ title: 'To' });
        const note = await db.collection(notes).insertOne({ threadId: from, text: 'first' });
        const move = await db.change(owner, (tx) => tx.collection(notes).updateOne(note, { threadId: to, text: 'moved' }));
        await db.collection(threads).deleteOne(from);
        if (purge) await db.collection(threads).purge([from]);
        return { db, from, to, note, move: move!.id };
    }

    it('undo keeps the current parent when the old one was purged', async () => {
        const { db, to, note, move } = await moved(true);
        await db.undo(move);
        expect(await db.collection(notes).get(note)).toEqual({ _id: note, threadId: to, text: 'first' });
    });

    it('revert keeps the current parent when the old one was only deleted', async () => {
        const { db, to, note } = await moved(false);
        expect(await db.collection(notes).revert(note, 1)).toBe(true);
        expect(await db.collection(notes).get(note)).toEqual({ _id: note, threadId: to, text: 'first' });
    });

    it('an undo that brings the old parent back puts the child back under it', async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        const from = await db.collection(threads).insertOne({ title: 'From' });
        const to = await db.collection(threads).insertOne({ title: 'To' });
        const note = await db.collection(notes).insertOne({ threadId: from, text: 'first' });
        const both = await db.change(owner, async (tx) => {
            await tx.collection(notes).updateOne(note, { threadId: to, text: 'moved' });
            await tx.collection(threads).deleteOne(from);
        });
        await db.undo(both!.id);
        expect(await db.collection(threads).get(from)).toEqual({ _id: from, title: 'From' });
        expect(await db.collection(notes).get(note)).toEqual({ _id: note, threadId: from, text: 'first' });
    });
});
