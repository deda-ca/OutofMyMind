import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { check, dump, FileStorage, load, type LedgerDB } from '../index.ts';
import { open, owner, todo, todos } from './helpers.ts';

let dir = '';
let file = '';
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-lock-'));
    file = path.join(dir, 'app.ledger');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A pid no process has: one that has just exited. */
function deadPid(): number {
    return spawnSync(process.execPath, ['-e', '']).pid!;
}

async function insert(db: LedgerDB, id: number, title: string): Promise<void> {
    await db.as(owner).collection(todos).insertOne(todo(id, title));
}

describe('the lock', () => {
    it('waits for a lock held by a live process to go: a server restarting before the old one has closed the file', async () => {
        const first = await open(file);
        setTimeout(() => void first.close(), 300);
        const started = Date.now();
        const second = await open(file, { lockWait: 3000 });
        expect(Date.now() - started).toBeGreaterThanOrEqual(250);
        await second.close();
    });

    it('fails with locked once the wait is over, the lock still held', async () => {
        const db = await open(file);
        const started = Date.now();
        await expect(open(file, { lockWait: 300 })).rejects.toMatchObject({ code: 'locked' });
        expect(Date.now() - started).toBeGreaterThanOrEqual(300);
        await db.close();
    });

    it('refuses a second open while the first is open, and lets it once closed', async () => {
        const db = await open(file);
        expect(fs.readFileSync(`${file}.lock`, 'utf8').trim()).toBe(String(process.pid));
        await expect(open(file, { lockWait: 0 })).rejects.toMatchObject({ code: 'locked' });
        await insert(db, 1, 'Buy milk');
        await db.close();
        expect(fs.existsSync(`${file}.lock`)).toBe(false);

        const again = await open(file);
        expect(await again.collection(todos).get(1)).toMatchObject({ title: 'Buy milk' });
        await again.close();
    });

    it('takes over a lock left by a process that is gone, with a warning', async () => {
        const db = await open(file);
        await insert(db, 1, 'Buy milk');
        await db.close();
        const pid = deadPid();
        fs.writeFileSync(`${file}.lock`, `${pid}\n`);
        const warn = vi.fn();
        const again = await open(file, { log: { warn } });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('taken over'), expect.objectContaining({ pid: String(pid) }));
        expect(fs.readFileSync(`${file}.lock`, 'utf8').trim()).toBe(String(process.pid));
        expect(await again.collection(todos).get(1)).toMatchObject({ title: 'Buy milk' });
        await again.close();
    });

    it('takes over an empty lock', async () => {
        fs.writeFileSync(`${file}.lock`, '');
        const db = await open(file);
        await db.close();
    });

    it('lets go of the lock when the open fails', async () => {
        fs.writeFileSync(file, 'not a ledger\n');
        await expect(open(file)).rejects.toMatchObject({ code: 'format' });
        expect(fs.existsSync(`${file}.lock`)).toBe(false);
    });

    it('is still held after a compaction, which replaces the file but not the lock', async () => {
        const db = await open(file);
        for (let i = 0; i < 5; i++)
            await db
                .as(owner)
                .collection(todos)
                .upsert(todo(1, `title ${i}`));
        await db.as(owner).collection(todos).purge([1]); // a purge compacts
        await db.compact();
        expect(fs.existsSync(`${file}.compact`)).toBe(false);
        expect(fs.readFileSync(`${file}.lock`, 'utf8').trim()).toBe(String(process.pid));
        await expect(open(file, { lockWait: 0 })).rejects.toMatchObject({ code: 'locked' });
        await insert(db, 2, 'Still written to the file in place');
        await db.close();
        const again = await open(file);
        expect(await again.collection(todos).get(2)).toMatchObject({ title: 'Still written to the file in place' });
        await again.close();
    });

    it('lets dump and check read a file that is open, and refuses load into it', async () => {
        const db = await open(file);
        await insert(db, 1, 'Buy milk');
        expect((await check(file)).damaged).toEqual([]);
        const copy = await dump(file, { history: true });
        await expect(load(copy, file, { lockWait: 0 })).rejects.toMatchObject({ code: 'locked' });
        await db.close();
        await expect(load(copy, file)).rejects.toMatchObject({ code: 'exists' });
        expect(fs.existsSync(`${file}.lock`)).toBe(false);
        const target = path.join(dir, 'copy.ledger');
        await load(copy, target);
        expect(fs.existsSync(`${target}.lock`)).toBe(false);
    });
});

describe('a file changed underneath', () => {
    it('stops writes, and cuts nothing, when the file grew by another hand', async () => {
        const db = await open(file);
        await insert(db, 1, 'Buy milk');
        fs.appendFileSync(file, 'written by someone else\n');
        const size = fs.statSync(file).size;
        await expect(insert(db, 2, 'Lost')).rejects.toMatchObject({ code: 'broken' });
        await expect(insert(db, 3, 'Refused')).rejects.toMatchObject({ code: 'broken' });
        expect(fs.statSync(file).size).toBe(size);
        expect(fs.readFileSync(file, 'utf8')).toContain('written by someone else');
        await db.close(); // a broken database still closes, and lets go of its lock
        expect(fs.existsSync(`${file}.lock`)).toBe(false);
    });

    it('stops writes when the file was replaced (a compaction by another hand)', async () => {
        const db = await open(file);
        await insert(db, 1, 'Buy milk');
        const other = path.join(dir, 'other.ledger');
        fs.copyFileSync(file, other);
        fs.renameSync(other, file);
        await expect(insert(db, 2, 'Lost')).rejects.toMatchObject({ code: 'broken' });
        await db.close();
    });

    it('is checked by the storage itself', async () => {
        const storage = new FileStorage(file);
        await storage.open();
        await storage.append(Buffer.from('one\n'));
        fs.appendFileSync(file, 'two\n');
        await expect(storage.append(Buffer.from('three\n'))).rejects.toMatchObject({ code: 'broken' });
        await expect(storage.truncate(0)).rejects.toMatchObject({ code: 'broken' });
        expect(fs.readFileSync(file, 'utf8')).toBe('one\ntwo\n');
        await storage.close();
    });
});
