import { describe, expect, it } from 'vitest';

import { check, dump, LedgerDB, MemoryStorage, type PlainDump } from '../index.ts';
import { withK } from '../src/block.ts';
import { open, owner, todo, todos } from './helpers.ts';

/** The file with one bit flipped in its first line (in `"format"`), so the line fails its checksum. */
function damageFirstLine(storage: MemoryStorage): MemoryStorage {
    const data = Buffer.from(storage.data);
    data[3] ^= 1;
    return new MemoryStorage(data);
}

const baseOf = (storage: MemoryStorage): number => JSON.parse(storage.data.toString('utf8').split('\n')[0]).base;

/** A file written with the package's own id maker and the real clock: its first change's id says when the file was made. */
async function written(): Promise<MemoryStorage> {
    const storage = new MemoryStorage();
    const db = await LedgerDB.open({ storage, collections: [todos] });
    await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
    await db.as(owner).collection(todos).insertOne(todo(2, 'second'));
    await db.close();
    return storage;
}

describe('a damaged first line', () => {
    it('is refused by open and dump unless asked to repair; check reports it and reads on', async () => {
        const storage = damageFirstLine(await written());
        await expect(LedgerDB.open({ storage, collections: [todos] })).rejects.toMatchObject({ code: 'format' });
        await expect(dump(storage.data)).rejects.toMatchObject({ code: 'format' });

        const report = await check(storage.data);
        expect(report.damaged[0]).toMatchObject({ offset: 0, reason: expect.stringContaining('the first line is damaged') });
        expect(report.collections.find((col) => col.name === 'app.todo')?.documents).toBe(2);

        const dumped = (await dump(storage.data, { repairFirstLine: true })) as PlainDump;
        expect(dumped.collections.find((col) => col.name === 'app.todo')?.documents.map((doc) => doc.id)).toEqual([1, 2]);
    });

    it('open with repairFirstLine reads past it, guesses its base time from the first change, and writes it again', async () => {
        const whole = await written();
        const base = baseOf(whole);
        const storage = damageFirstLine(whole);
        const damagedLine = storage.data.subarray(0, storage.data.indexOf('\n') + 1);

        const db = await LedgerDB.open({ storage, collections: [todos], repairFirstLine: true, log: {} });
        expect(await db.collection(todos).ids()).toEqual([1, 2]);
        expect(db.damage()).toEqual([expect.objectContaining({ offset: 0, reason: expect.stringContaining('written again') })]);
        // The id says the millisecond, the base is in seconds: a second either way.
        expect(Math.abs(baseOf(storage) - base)).toBeLessThanOrEqual(1);
        expect([...storage.kept.values()]).toEqual([damagedLine]);
        await db.as(owner).collection(todos).insertOne(todo(3, 'after'));
        await db.close();

        // Written again: an open needs no repair now.
        expect(await (await LedgerDB.open({ storage, collections: [todos] })).collection(todos).ids()).toEqual([1, 2, 3]);
    });

    it('takes a base time given, and refuses to guess one the changes can’t give', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage); // ids from a counter: they don't say when
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        await db.close();
        const damaged = damageFirstLine(storage);
        await expect(open(new MemoryStorage(Buffer.from(damaged.data)), { repairFirstLine: true, log: {} })).rejects.toMatchObject({
            code: 'format',
            message: expect.stringContaining("can't be guessed")
        });
        const given = Math.floor(Date.UTC(2026, 11, 1) / 1000);
        const repaired = await open(damaged, { repairFirstLine: { base: given }, log: {} });
        expect(await repaired.collection(todos).ids()).toEqual([1]);
        expect(baseOf(damaged)).toBe(given);
    });

    it('is told from another file: a first line that passes its checksum, or no block after it, is never repaired', async () => {
        const text = new MemoryStorage(Buffer.from('a note\nwith lines\n'));
        await expect(open(text, { repairFirstLine: true })).rejects.toMatchObject({ code: 'format' });
        expect(text.data.toString()).toBe('a note\nwith lines\n');

        const storage = await written();
        const line = withK({ format: 'ledger-db', version: 99, base: 1 }).toString('utf8');
        const newer = Buffer.from(storage.data.toString('utf8').replace(/^[^\n]*/, line));
        await expect(open(new MemoryStorage(newer), { repairFirstLine: true })).rejects.toMatchObject({ code: 'newer' });
    });
});
