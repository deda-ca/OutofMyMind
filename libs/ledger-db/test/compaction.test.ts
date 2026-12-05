import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { check, MemoryStorage } from '../index.ts';
import { open, owner, sample, sessions, system, tempDir, todo, todos } from './helpers.ts';

/** Every record's every version, and every change, as the calls give them. (The server's changes to sessions, a
 *  collection that keeps no history, are left out: a compaction drops a change whose versions were all replaced.) */
async function everything(storage: MemoryStorage | string) {
    const db = await open(storage);
    const out: unknown[] = [];
    for (const { name } of db.listCollections()) for (const id of [...(await db.collection(name).ids())].sort((a, b) => a - b)) out.push(name, id, await db.collection(name).history(id));
    out.push(await db.listChanges({ test: (meta) => meta?.by !== 'system' }));
    await db.close();
    return out;
}

describe('compaction', () => {
    it("drops only what isn't wanted, and every call gives the same answers after it", async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        for (let i = 0; i < 20; i++)
            await db
                .as(system)
                .collection(sessions)
                .upsert({ _id: 4, token: `token-${i}` });
        await db.close();
        const before = await everything(storage);
        const db2 = await open(storage);
        const { size, wanted } = db2.stats();
        expect(wanted).toBeLessThan(size);
        await db2.compact();
        expect(storage.size()).toBe(wanted);
        expect(db2.stats()).toEqual({ size: wanted, wanted, purgePending: false });
        await db2.close();
        expect(await everything(storage)).toEqual(before);
        expect(storage.data.toString()).not.toContain('token-3');
    });

    it('keeps the changes in order, each after its own blocks, and the base time', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        await db.compact();
        const text = storage.data.toString();
        const reopened = await open(new MemoryStorage(Buffer.from(text)));
        expect((await reopened.listChanges()).map((c) => c.id)).toEqual((await db.listChanges()).map((c) => c.id));
        expect(text.split('\n')[0]).toBe(new MemoryStorage(storage.data).data.toString().split('\n')[0]);
    });

    it('runs at open when the file is mostly waste', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage, { compactMinSize: 0 });
        for (let i = 0; i < 30; i++)
            await db
                .as(system)
                .collection(sessions)
                .upsert({ _id: 1, token: `t${i}` });
        const size = storage.size();
        await db.close();
        await open(storage, { compactMinSize: 0 });
        expect(storage.size()).toBeLessThan(size / 2);
        await open(storage); // under the 1 MB floor: not compacted
    });

    it('lets reads in during and after, and writes wait their turn', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const [, read, id] = await Promise.all([db.compact(), db.collection(todos).get(1), db.as(owner).collection(todos).insertOne(todo(6, 'during'))]);
        expect(read!.title).toBe('Buy oat milk');
        expect(await (await open(storage)).collection(todos).get(id)).toMatchObject({ title: 'during' });
    });

    it('checks every body: a damaged one stops it, the file as it was, unless it is asked to drop it', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        await db.close();
        const damaged = new MemoryStorage(Buffer.from(storage.data.toString().replace('"Buy milk"', '"Buy silk"')));
        const error = vi.fn();
        const reopened = await open(damaged, { log: { error } });
        const before = Buffer.from(damaged.data);
        await expect(reopened.compact()).rejects.toMatchObject({ code: 'damaged', message: expect.stringContaining('app.todo 1 version 1') });
        expect(damaged.data.equals(before)).toBe(true);
        await reopened.compact({ dropDamaged: true });
        expect(error).toHaveBeenCalledWith('Ledger DB: a damaged block was dropped by the compaction', expect.objectContaining({ record: 'app.todo 1 version 1' }));
        expect((await reopened.collection(todos).history(1)).map((h) => h.v)).toEqual([2]);
        expect((await check(damaged.data)).damaged).toEqual([]);
    });

    it('a crash during it leaves the file as it was', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const before = Buffer.from(storage.data);
        storage.failRewrite = true;
        await expect(db.compact()).rejects.toThrow('a crash during the rewrite');
        expect(storage.data.equals(before)).toBe(true);
        expect((await db.collection(todos).get(1))!.title).toBe('Buy oat milk');
        await db.as(owner).collection(todos).insertOne(todo(7, 'after'));
        expect(await (await open(storage)).collection(todos).get(7)).toBeDefined();
    });
});

describe('in a real file', () => {
    const dir = tempDir();

    it('keeps the mode 600, and a leftover .compact from a crash is deleted at open', async () => {
        const file = path.join(dir(), 'jarvis.ledger');
        const db = await sample(file);
        await db.compact();
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        await db.close();
        fs.writeFileSync(`${file}.compact`, 'half a copy');
        const reopened = await open(file);
        expect(fs.existsSync(`${file}.compact`)).toBe(false);
        expect((await reopened.collection(todos).get(1))!.title).toBe('Buy oat milk');
        await reopened.close();
    });

    it('writes a snapshot: a compacted copy, only where there is no file', async () => {
        const file = path.join(dir(), 'jarvis.ledger');
        const copy = path.join(dir(), 'backup', 'jarvis.ledger');
        const db = await sample(file);
        await db.snapshot(copy);
        await expect(db.snapshot(copy)).rejects.toMatchObject({ code: 'exists' });
        await db.close();
        expect(await everything(copy)).toEqual(await everything(file));
        expect(fs.statSync(copy).mode & 0o777).toBe(0o600);
    });
});
