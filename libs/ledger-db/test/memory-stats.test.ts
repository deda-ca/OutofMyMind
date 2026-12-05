import { describe, expect, it } from 'vitest';

import { INDEX_ENTRY_BYTES, MemoryStorage } from '../index.ts';
import { conversations, messages, open, owner, todo, todos } from './helpers.ts';

// memoryStats(): what is held in memory, from the index.

describe('memoryStats', () => {
    it('counts the index and the records held decoded, by collection', async () => {
        const storage = new MemoryStorage();
        const db = (await open(storage)).as(owner);
        await db.collection(todos).insertOne(todo(1, 'milk'));
        await db.collection(todos).insertOne(todo(2, 'eggs'));
        await db.collection(todos).updateOne(1, { title: 'oat milk' });
        await db.collection(conversations).insertOne({ _id: 10, title: 'hello' });
        await db.collection(messages).insertOne({ _id: 11, conversationId: 10, text: 'hi there' });

        const stats = db.memoryStats();
        const byName = new Map(stats.collections.map((item) => [item.name, item]));
        expect(byName.get('app.todo')).toMatchObject({ load: 'start', records: 2, held: 2 });
        expect(byName.get('app.message')).toMatchObject({ load: 'demand', records: 1, held: 0, heldBodyBytes: 0 });
        expect(byName.get('auth.session')).toMatchObject({ records: 0, held: 0, heldBodyBytes: 0 });

        // The held bodies' size is their current versions' bodies in the file, exactly (the id is in the header).
        const text = storage.data.toString('utf8');
        const body = (record: unknown) => Buffer.byteLength(JSON.stringify(record));
        expect(text).toContain(JSON.stringify({ title: 'oat milk', due: null }));
        expect(byName.get('app.todo')!.heldBodyBytes).toBe(body({ title: 'oat milk', due: null }) + body({ title: 'eggs', due: null }));

        // The counts take in collection 0 (the collections' records) as well; every write is a change.
        const declared = stats.collections.length;
        expect(stats.records).toBe(declared + 5 - 1);
        expect(stats.versions).toBe(stats.records + 1);
        expect(stats.changes).toBeGreaterThanOrEqual(5);
        expect(stats.indexBytes).toBe(stats.versions * INDEX_ENTRY_BYTES.version + stats.records * INDEX_ENTRY_BYTES.record + stats.changes * INDEX_ENTRY_BYTES.change);
    });

    it('a deleted record is no longer held, but stays in the index until a compaction', async () => {
        const db = (await open(new MemoryStorage())).as(owner);
        await db.collection(todos).insertOne(todo(1, 'milk'));
        await db.collection(todos).deleteOne(1);
        const before = db.memoryStats().collections.find((item) => item.name === 'app.todo')!;
        expect(before).toMatchObject({ records: 1, held: 0, heldBodyBytes: 0 });
        await db.compact();
        const after = db.memoryStats().collections.find((item) => item.name === 'app.todo')!;
        expect(after.held).toBe(0);
    });
});
