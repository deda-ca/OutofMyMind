import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { firstLine } from '../src/block.ts';
import { MemoryStorage } from '../index.ts';
import { open, owner, tempDir, todo, todos } from './helpers.ts';

/** A file whose last change wrote 500 todos at once, as a `load` of a dump does. */
async function oneBigChange(): Promise<MemoryStorage> {
    const storage = new MemoryStorage();
    const db = await open(storage);
    await db
        .as(owner)
        .collection(todos)
        .insertMany(Array.from({ length: 500 }, (_, k) => todo(k + 1, `todo ${k + 1}`)));
    return storage;
}

/** Where the last change record's header starts. */
function lastChangeRecord(data: Buffer): number {
    return data.lastIndexOf('\n{"c":1,') + 1;
}

describe('damage in the last change', () => {
    it('a bit flipped in one body: every other record is kept, and the damaged one is reported', async () => {
        const storage = await oneBigChange();
        const size = storage.size();
        const at = storage.data.indexOf('"todo 250"') + 3;
        storage.data[at]! ^= 0x01;
        const error = vi.fn();
        const db = await open(storage, { log: { error } });
        expect(storage.size()).toBe(size);
        const ids = await db.collection(todos).ids();
        expect(ids).toHaveLength(499);
        expect(ids).not.toContain(250);
        expect(db.damage()).toEqual([expect.objectContaining({ reason: expect.stringContaining("its body's checksum does not match") })]);
        expect(storage.kept.size).toBe(0);
        // The file goes on: a new change after the damage, and both open again.
        await db.as(owner).collection(todos).insertOne(todo(501, 'after'));
        expect(await (await open(storage)).collection(todos).count()).toBe(500);
    });

    it("its change record's header damaged: the change's versions stand, as a change that can't be named", async () => {
        const storage = await oneBigChange();
        const size = storage.size();
        storage.data[lastChangeRecord(storage.data) + 10]! ^= 0x01;
        const db = await open(storage);
        expect(storage.size()).toBe(size);
        expect(await db.collection(todos).count()).toBe(500);
        expect(db.damage()).toEqual([expect.objectContaining({ reason: expect.stringContaining("the last change record's header") })]);
        await db.as(owner).collection(todos).insertOne(todo(501, 'after'));
        const reopened = await open(storage);
        expect(await reopened.collection(todos).count()).toBe(501);
    });

    it("a block's header zeroed in the middle of the last change: the rest kept, and the lost version named", async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db
            .as(owner)
            .collection(todos)
            .insertMany([todo(1, 'one'), todo(2, 'two'), todo(3, 'three')]);
        const size = storage.size();
        const header = storage.data.indexOf('\n{"c":', storage.data.indexOf('"one"')) + 1;
        storage.data.fill(0, header, storage.data.indexOf('\n', header));
        const reopened = await open(storage);
        expect(storage.size()).toBe(size);
        expect(await reopened.collection(todos).ids()).toEqual([1, 3]);
        expect(reopened.damage()).toEqual([expect.objectContaining({ offset: header, reason: expect.stringMatching(/change \d+'s \d+:2:1 can't be read$/) })]);
    });

    it('a change whose bodies are cut off at the end is still an unfinished change, cut back, its bytes kept', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        const before = storage.size();
        await db
            .as(owner)
            .collection(todos)
            .insertMany([todo(2, 'second'), todo(3, 'third')]);
        const whole = Buffer.from(storage.data);
        for (let cut = before + 1; cut < whole.length; cut++) {
            const cutStorage = new MemoryStorage(Buffer.from(whole.subarray(0, cut)));
            const reopened = await open(cutStorage);
            expect(cutStorage.size(), `cut at ${cut}`).toBe(before);
            expect(await reopened.collection(todos).ids()).toEqual([1]);
            expect([...cutStorage.kept.values()]).toEqual([whole.subarray(before, cut)]);
            expect(reopened.damage()).toEqual([expect.objectContaining({ offset: before, reason: expect.stringContaining(`${cut - before} bytes, was cut back`) })]);
        }
    });
});

describe('in a real file', () => {
    const dir = tempDir();

    it('a torn tail is cut back, and its bytes kept in a side file beside it', async () => {
        const file = path.join(dir(), 'jarvis.ledger');
        const db = await open(file);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        await db.close();
        const size = fs.statSync(file).size;
        const torn = '{"c":2,"i":2,"n":40,"b":"0000';
        fs.appendFileSync(file, torn);
        const error = vi.fn();
        const reopened = await open(file, { log: { error } });
        expect(fs.statSync(file).size).toBe(size);
        const side = fs.readdirSync(dir()).filter((name) => name.startsWith('jarvis.ledger.cut-'));
        expect(side).toHaveLength(1);
        const kept = path.join(dir(), side[0]!);
        expect(fs.readFileSync(kept, 'utf8')).toBe(torn);
        expect(fs.statSync(kept).mode & 0o777).toBe(0o600);
        expect(error).toHaveBeenCalledWith('Ledger DB: an unfinished change at the end of the file was cut back; its bytes are kept', { bytes: torn.length, kept });
        expect(reopened.damage()).toEqual([expect.objectContaining({ reason: expect.stringContaining(kept) })]);
        await reopened.close();
    });

    it('a second cut never writes over the first side file', async () => {
        const file = path.join(dir(), 'jarvis.ledger');
        await (await open(file)).close();
        for (const torn of ['{"c":2,"i":2', '{"c":2,"i":3']) {
            fs.appendFileSync(file, torn);
            await (await open(file)).close(); // the same clock: the same name, so the second gets another
        }
        const side = fs.readdirSync(dir()).filter((name) => name.includes('.cut-'));
        expect(side.map((name) => fs.readFileSync(path.join(dir(), name), 'utf8')).sort()).toEqual(['{"c":2,"i":2', '{"c":2,"i":3']);
    });

    it('a file that is not Ledger DB, with no newline, is refused and left as it is', async () => {
        const file = path.join(dir(), 'secret.key');
        fs.writeFileSync(file, 'c2VjcmV0LWtleS1ieXRlcw', { mode: 0o600 });
        await expect(open(file)).rejects.toMatchObject({ code: 'format' });
        expect(fs.readFileSync(file, 'utf8')).toBe('c2VjcmV0LWtleS1ieXRlcw');
        expect(fs.readdirSync(dir())).toEqual(['secret.key']);
    });

    it('an empty file opens as a new one', async () => {
        const file = path.join(dir(), 'jarvis.ledger');
        fs.writeFileSync(file, '');
        const db = await open(file);
        await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
        await db.close();
        expect(fs.readFileSync(file, 'utf8').startsWith('{"format":"ledger-db"')).toBe(true);
    });
});

describe('the first line', () => {
    it('cut at any byte by a crash while the file was made: the file is made again', async () => {
        const line = firstLine(1796378400);
        for (let cut = 1; cut < line.length - 1; cut++) {
            const storage = new MemoryStorage(Buffer.from(line.subarray(0, cut)));
            const db = await open(storage);
            await db.as(owner).collection(todos).insertOne(todo(1, 'first'));
            expect(await (await open(storage)).collection(todos).ids(), `cut at ${cut}`).toEqual([1]);
        }
    });

    it('bytes that only look like its start are refused, untouched', async () => {
        for (const text of ['hello', '{"format":"other"', '{"format":"ledger-db","version":2,"base":12x', '{"format":"ledger-db","version":2,"base":1796378400,"k":"00000000"}']) {
            const storage = new MemoryStorage(Buffer.from(text));
            await expect(open(storage), text).rejects.toMatchObject({ code: 'format' });
            expect(storage.data.toString()).toBe(text);
        }
    });
});
