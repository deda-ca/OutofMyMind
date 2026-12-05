import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { check, MemoryStorage } from '../index.ts';
import { conversations, messages, open, owner, tempDir, todo, todos } from './helpers.ts';

describe('a crash', () => {
    it('cut at any byte of the last change: the open cuts it back to the change before, and the file works', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        const before = storage.size();
        await db.change(owner, async (tx) => {
            await tx.collection(todos).insertOne(todo(2, 'second'));
            await tx.collection(conversations).insertOne({ _id: 3, title: 'Hi' });
            await tx.collection(messages).insertOne({ _id: 4, conversationId: 3, text: 'Hello' });
        });
        const whole = Buffer.from(storage.data);
        for (let cut = before; cut < whole.length; cut++) {
            const cutStorage = new MemoryStorage(Buffer.from(whole.subarray(0, cut)));
            const error = vi.fn();
            const reopened = await open(cutStorage, { log: { error } });
            expect(cutStorage.size(), `cut at ${cut}`).toBe(before);
            // What is cut is kept, and said at error level.
            if (cut > before) {
                expect([...cutStorage.kept.values()]).toEqual([whole.subarray(before, cut)]);
                expect(error).toHaveBeenCalledWith('Ledger DB: an unfinished change at the end of the file was cut back; its bytes are kept', expect.objectContaining({ bytes: cut - before }));
            }
            expect(await reopened.collection(todos).ids()).toEqual([1]);
            expect(await reopened.collection(conversations).ids()).toEqual([]);
            await reopened.as(owner).collection(todos).insertOne(todo(5, 'after'));
            expect(await (await open(cutStorage)).collection(todos).ids()).toEqual([1, 5]);
        }
        expect(await (await open(new MemoryStorage(whole))).collection(messages).ids()).toEqual([4]);
    });

    it('in the last change body: a body that fails its checksum is damage, not a crash: nothing is cut, and it is reported', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        const before = storage.size();
        await db.as(owner).collection(todos).insertOne(todo(2, 'second'));
        const damaged = Buffer.from(storage.data.toString().replace('"second"', '"secund"'));
        const target = new MemoryStorage(damaged);
        const report = await check(damaged);
        expect(report.unfinished).toBe(0);
        expect(report.damaged).toHaveLength(1);
        const reopened = await open(target);
        expect(await reopened.collection(todos).ids()).toEqual([1]);
        expect(reopened.damage().length).toBeGreaterThan(0);
        expect(target.size()).toBe(damaged.length);
        expect(target.kept.size).toBe(0);
    });

    it('while the file was made: its first line unfinished, the file is made again', async () => {
        const storage = new MemoryStorage(Buffer.from('{"format":"ledger-db","vers'));
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        expect(storage.data.toString().startsWith('{"format":"ledger-db","version":2')).toBe(true);
        expect(await (await open(storage)).collection(todos).ids()).toEqual([1]);
    });

    it('an append that fails is taken back: nothing in memory or the file, and the next write works', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        const size = storage.size();
        storage.failAppendAfter = 20;
        await expect(db.as(owner).collection(todos).insertOne(todo(2, 'second'))).rejects.toThrow('a crash after 20 bytes');
        expect(storage.size()).toBe(size);
        expect(await db.collection(todos).ids()).toEqual([1]);
        await db.as(owner).collection(todos).insertOne(todo(3, 'third'));
        expect(await (await open(storage)).collection(todos).ids()).toEqual([1, 3]);
    });

    it("an append that fails and can't be taken back: writes stop until the file is opened again, which cuts it back", async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        const size = storage.size();
        storage.failAppendAfter = 20;
        storage.failTruncate = true;
        const error = vi.fn();
        const broken = await open(storage, { log: { error } });
        storage.failAppendAfter = 20;
        await expect(broken.as(owner).collection(todos).insertOne(todo(2, 'second'))).rejects.toThrow();
        expect(error).toHaveBeenCalledWith("Ledger DB: a write failed and couldn't be taken back; writes stop until the file is opened again", expect.anything());
        await expect(broken.as(owner).collection(todos).insertOne(todo(3, 'third'))).rejects.toMatchObject({ code: 'broken' });
        storage.failTruncate = false;
        const reopened = await open(storage);
        expect(storage.size()).toBe(size);
        expect(await reopened.collection(todos).ids()).toEqual([1]);
    });

    it('a change that throws part-way writes nothing', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const size = storage.size();
        await expect(
            db.change(owner, async (tx) => {
                await tx.collection(todos).insertOne(todo(1, 'first'));
                throw new Error('changed my mind');
            })
        ).rejects.toThrow('changed my mind');
        expect(storage.size()).toBe(size);
        expect(await db.collection(todos).ids()).toEqual([]);
    });
});

describe('in a real file', () => {
    const dir = tempDir();

    it('makes its folder and file private (700, 600), and reads back what it wrote', async () => {
        const file = path.join(dir(), 'deep', 'jarvis.ledger');
        const db = await open(file);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        await db.close();
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
        const reopened = await open(file);
        expect(await reopened.collection(todos).get(1)).toEqual(todo(1, 'first'));
        await reopened.close();
        await expect(reopened.collection(todos).insertOne(todo(2, 'x'))).rejects.toMatchObject({ code: 'closed' });
    });

    it('cuts back an unfinished change in a file', async () => {
        const file = path.join(dir(), 'jarvis.ledger');
        const db = await open(file);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        await db.close();
        const size = fs.statSync(file).size;
        fs.appendFileSync(file, '{"c":2,"i":2,"n":40,"b":"0000');
        await open(file);
        expect(fs.statSync(file).size).toBe(size);
    });
});
