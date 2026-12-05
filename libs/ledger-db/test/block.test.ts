import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { blockBytes, firstLine, readFirstLine, readHeader } from '../src/block.ts';
import { check, defineCollection, MemoryStorage } from '../index.ts';
import { clock, conversations, lines, messages, open, owner, todo, todos } from './helpers.ts';

describe('the block format', () => {
    it('writes a header of one-letter keys, with what has its usual value left out, and its CRC last', () => {
        const bytes = blockBytes({ c: 3, i: 101, v: 1, p: null, t: 'json', a: null, x: false }, Buffer.from('{"title":"héllo"}'));
        const [header, body, end] = bytes.toString('utf8').split('\n');
        expect(header).toMatch(/^\{"c":3,"i":101,"n":18,"b":"[0-9a-f]{8}","k":"[0-9a-f]{8}"\}$/);
        expect(body).toBe('{"title":"héllo"}');
        expect(end).toBe('');
        expect(readHeader(Buffer.from(header))).toEqual({ c: 3, i: 101, v: 1, p: null, t: 'json', a: null, x: false, n: 18, b: expect.any(Number) });

        const full = blockBytes({ c: 1, i: 900, v: 2, p: 7, t: 'bytes', a: 260, x: true }, Buffer.from([0, 10, 255]));
        const fullHeader = full.subarray(0, full.indexOf(10)).toString();
        expect(Object.keys(JSON.parse(fullHeader))).toEqual(['c', 'i', 'v', 'p', 't', 'a', 'x', 'n', 'b', 'k']);
    });

    it('catches a changed byte, a cut header, and a line that is not a header', () => {
        const header = blockBytes({ c: 3, i: 101, v: 1, p: null, t: 'json', a: null, x: false }, Buffer.from('{}')).toString().split('\n')[0];
        expect(readHeader(Buffer.from(header.replace('101', '102')))).toBe('its checksum does not match');
        expect(readHeader(Buffer.from(header.slice(0, -3)))).toBe('no checksum at its end');
        expect(readHeader(Buffer.from('not a header at all, but long enough'))).toBe('no checksum at its end');
    });

    it('starts the file with the format, its version and its base time', () => {
        const line = firstLine(1796220000);
        expect(JSON.parse(line.toString())).toEqual({ format: 'ledger-db', version: 2, base: 1796220000, k: expect.any(String) });
        expect(readFirstLine(line.subarray(0, -1))).toBe(1796220000);
    });

    it('writes each version as a header and a body without its _id, and the change record last, its time in seconds since the base', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const start = lines(storage).length;
        const due = new Date('2026-12-05T08:00:00.000Z');
        await db
            .as(owner)
            .collection(todos)
            .insertOne(todo(1, 'Buy milk', due));
        const all = lines(storage).map((line) => JSON.parse(line));
        expect(all[0]).toMatchObject({ format: 'ledger-db', version: 2, base: Math.floor(clock().getTime() / 1000) });
        expect(all[1]).toMatchObject({ c: 0, i: 2 }); // collection 2's record
        expect(all[2]).toMatchObject({ name: 'app.todo', kind: 'code', history: 'forever', load: 'start', parent: null, version: 1 });
        const [header, body, changeHeader, changeBody] = all.slice(start);
        expect(header).toEqual({ c: 2, i: 1, n: expect.any(Number), b: expect.any(String), k: expect.any(String) });
        expect(body).toEqual({ title: 'Buy milk', due: '2026-12-05T08:00:00.000Z' });
        expect(changeHeader).toEqual({ c: 1, i: expect.any(Number), a: 0, n: expect.any(Number), b: expect.any(String), k: expect.any(String) });
        expect(changeBody).toEqual({ records: [{ c: 2, i: 1, v: 1 }], meta: owner });
    });

    it('refuses a file that is not a ledger, or of a newer format, and writes nothing to it', async () => {
        const storage = new MemoryStorage(Buffer.from('{"version":1,"user":null}\n'));
        await expect(open(storage)).rejects.toMatchObject({ code: 'format' });
        expect(storage.data.toString()).toBe('{"version":1,"user":null}\n');
        const newer = new MemoryStorage(Buffer.from(firstLine(1).toString().replace('"version":2', '"version":3')));
        await expect(open(newer)).rejects.toMatchObject({ code: 'format' }); // its checksum no longer matches: damaged
    });
});

describe('the start', () => {
    it('reads the headers and jumps over the bodies', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const text = 'x'.repeat(200_000);
        await db.change(owner, async (tx) => {
            await tx.collection(conversations).insertOne({ _id: 1, title: 'Hi' });
            for (let i = 2; i < 12; i++) await tx.collection(messages).insertOne({ _id: i, conversationId: 1, text });
        });
        await db.close();
        storage.bytesRead = 0;
        const reopened = await open(storage);
        // Only the last change is read in full (a crash is always found); add a change after it, and the next start reads headers only.
        await reopened.as(owner).collection(todos).insertOne(todo(50, 'small'));
        storage.bytesRead = 0;
        const again = await open(storage);
        expect(storage.bytesRead).toBeLessThan(storage.size() / 10);
        expect((await again.collection(messages).get(5))!.text).toBe(text);
    });
});

/** Where the header of the block whose body holds `text` starts. */
function headerOf(file: string, text: string): number {
    const body = file.lastIndexOf('\n', file.indexOf(text)) + 1;
    return file.lastIndexOf('\n', body - 2) + 1;
}

describe('damage in the middle', () => {
    async function threeTodos(storage: MemoryStorage) {
        const db = await open(storage);
        for (const [id, title] of [
            [1, 'first'],
            [2, 'second'],
            [3, 'third']
        ] as const)
            await db.as(owner).collection(todos).insertOne(todo(id, title));
        return db;
    }

    it('in a header: the block is left out, the next block is found, and nothing is cut', async () => {
        const storage = new MemoryStorage();
        await threeTodos(storage);
        const text = storage.data.toString();
        const header = headerOf(text, '"second"');
        for (let at = header; at < text.indexOf('\n', header); at++) {
            const damaged = Buffer.from(storage.data);
            damaged[at] ^= 0x01;
            const error = vi.fn();
            const reopened = await open(new MemoryStorage(damaged), { log: { error, warn: () => undefined } });
            expect(await reopened.collection(todos).ids(), `byte ${at}`).toEqual([1, 3]);
            expect(reopened.damage()).toHaveLength(1);
        }
    });

    it('in a body: found when the body is read, logged, and the record left out; check lists it', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, async (tx) => {
            await tx.collection(conversations).insertOne({ _id: 1, title: 'Hi' });
            await tx.collection(messages).insertMany([
                { _id: 2, conversationId: 1, text: 'fine' },
                { _id: 3, conversationId: 1, text: 'hurt' }
            ]);
        });
        await db.as(owner).collection(todos).insertOne(todo(9, 'after'));
        const damaged = Buffer.from(storage.data.toString().replace('"hurt"', '"hurl"'));
        const error = vi.fn();
        const reopened = await open(new MemoryStorage(damaged), { log: { error } });
        expect(await reopened.collection(messages).get(2)).toEqual({ _id: 2, conversationId: 1, text: 'fine' });
        expect(await reopened.collection(messages).get(3)).toBeUndefined();
        expect(error).toHaveBeenCalledWith("Ledger DB: a record can't be read, and is left out", expect.objectContaining({ collection: 'app.message', id: 3 }));
        const report = await check(damaged);
        expect(report.damaged).toEqual([expect.objectContaining({ reason: expect.stringContaining("app.message 3 version 1: its body's checksum does not match") })]);
        expect(report.unfinished).toBe(0);
    });

    it("in a change record's header: its blocks stand, as versions of a change that can't be named, and a compaction gives them one", async () => {
        const storage = new MemoryStorage();
        const db = await threeTodos(storage);
        await db.close();
        const text = storage.data.toString();
        const second = text.indexOf('"second"');
        const changeHeader = text.indexOf('\n', second) + 1;
        const damaged = Buffer.from(storage.data);
        damaged[changeHeader + 3] ^= 0x01;
        const warn = vi.fn();
        const reopened = await open(new MemoryStorage(damaged), { log: { warn, error: () => undefined } });
        expect(await reopened.collection(todos).ids()).toEqual([1, 2, 3]);
        expect(warn).toHaveBeenCalledWith("Ledger DB: blocks whose change can't be named stand on their own", { count: 1 });
        expect((await reopened.collection(todos).history(2))[0].change).toBe(0);

        await reopened.compact();
        const history = await reopened.collection(todos).history(2);
        expect(history[0].change).not.toBe(0);
        expect((await reopened.getChange(history[0].change))!.records).toEqual([{ collection: 'app.todo', id: 2, v: 1 }]);
        expect(await reopened.collection(todos).ids()).toEqual([1, 2, 3]);
    });

    it("doesn't compact the damaged block away at open", async () => {
        const storage = new MemoryStorage();
        const sessions = defineCollection({ name: 'auth.session', schema: z.object({ _id: z.number(), token: z.string() }), history: 'none' });
        const db = await open(storage, { compactMinSize: 0, collections: [todos, sessions] });
        for (let i = 0; i < 5; i++)
            await db
                .as(owner)
                .collection(sessions)
                .upsert({ _id: 1, token: `t${i}` });
        await threeTodos(storage);
        const text = storage.data.toString();
        const damaged = Buffer.from(storage.data);
        damaged[headerOf(text, '"second"') + 1] ^= 0x01;
        const target = new MemoryStorage(damaged);
        await open(target, { compactMinSize: 0, collections: [todos, sessions], log: { error: () => undefined } });
        expect(target.size()).toBe(damaged.length);
    });
});
