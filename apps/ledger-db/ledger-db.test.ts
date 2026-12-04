import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    check,
    decodeLine,
    dump,
    encodeLine,
    LedgerDB,
    LedgerError,
    load,
    MemoryStorage,
    type Codec,
    type CollectionDeclaration,
    type LedgerDump,
    type LedgerOptions,
    type LedgerStorage
} from './ledger-db.ts';

// ─── Test collections: hand-written codecs (a `Date` in memory, an ISO string in the file), as zod's would be ─────────

interface Todo {
    _id: number;
    title: string;
    due: Date | null;
}

const todoCodec: Codec<Todo> = {
    encode: (todo) => {
        if (typeof todo.title !== 'string' || !todo.title) throw new Error('a todo needs a title');
        return { _id: todo._id, title: todo.title, due: todo.due ? todo.due.toISOString() : null };
    },
    decode: (json: any) => {
        if (typeof json?.title !== 'string' || !json.title) throw new Error('a todo needs a title');
        return { _id: json._id, title: json.title, due: json.due ? new Date(json.due) : null };
    }
};

interface Conversation {
    _id: number;
    title: string;
}
interface Message {
    _id: number;
    conversationId: number;
    text: string;
}

const plain = <T>(check: (json: any) => boolean): Codec<T> => ({
    encode: (value) => {
        if (!check(value)) throw new Error('invalid');
        return value;
    },
    decode: (json) => {
        if (!check(json)) throw new Error('invalid');
        return json as T;
    }
});

const todos: CollectionDeclaration<Todo> = { name: 'app.todo', codec: todoCodec, schema: { type: 'object' } };
const sessions: CollectionDeclaration = { name: 'auth.session', codec: plain((j) => typeof j?.token === 'string'), history: 'none' };
const conversations: CollectionDeclaration<Conversation> = { name: 'app.conversation', codec: plain((j) => typeof j?.title === 'string') };
const messages: CollectionDeclaration<Message> = {
    name: 'app.message',
    codec: plain((j) => typeof j?.text === 'string' && typeof j?.conversationId === 'number'),
    load: 'demand',
    parent: { field: 'conversationId', collection: 'app.conversation' }
};
const ALL = [todos, sessions, conversations, messages];

let nextId = 1000;
const newId = () => ++nextId;
const now = () => new Date('2026-12-04T10:00:00.000Z');
const owner = { by: 'owner', action: 'test.change' } as const;
const jarvis = { by: 'jarvis', action: 'test.tool', conversationId: 7 } as const;
const system = { by: 'system', action: 'test.system' } as const;

function open(storage: LedgerStorage | string, options: Partial<LedgerOptions> = {}): Promise<LedgerDB> {
    return LedgerDB.open({ storage, collections: ALL, newId, now, ...options });
}

const todo = (id: number, title: string, due: Date | null = null): Todo => ({ _id: id, title, due });

function lines(storage: MemoryStorage): string[] {
    return storage.data.toString('utf8').split('\n').filter(Boolean);
}

let dir: string;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-db-'));
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

// ─── The format ──────────────────────────────────────────────────────────────────────────────────────────────────────

describe('the line format', () => {
    it('ends every line with a CRC-32 of the bytes before it, and keeps it valid JSON', () => {
        const line = encodeLine({ c: 2, id: 5, v: 1, ch: 9, s: 1, r: { text: 'héllo' } });
        const text = line.toString('utf8');
        expect(text).toMatch(/^\{"c":2,"id":5,"v":1,"ch":9,"s":1,"r":\{"text":"héllo"\},"crc":"[0-9a-f]{8}"\}\n$/);
        expect(JSON.parse(text)).toMatchObject({ c: 2, r: { text: 'héllo' } });
        expect(decodeLine(line.subarray(0, -1))).toEqual({ fields: { c: 2, id: 5, v: 1, ch: 9, s: 1, r: { text: 'héllo' } } });
    });

    it('catches a changed byte, a cut line, and a line that is not JSON', () => {
        const line = encodeLine({ c: 2, id: 5, v: 1, ch: 9, r: { text: 'hello' } }).subarray(0, -1);
        const changed = Buffer.from(line.toString().replace('hello', 'jello'));
        expect(decodeLine(changed)).toEqual({ reason: 'its checksum does not match' });
        expect(decodeLine(line.subarray(0, line.length - 3))).toEqual({ reason: 'no checksum at its end' });
        expect(decodeLine(Buffer.from('not a line at all, but long enough'))).toEqual({ reason: 'no checksum at its end' });
    });

    it('starts the file with the format line, then a block per version and the change record last', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const start = lines(storage).length;
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk')));
        const all = lines(storage).map((line) => JSON.parse(line));
        expect(all[0]).toMatchObject({ format: 'ledger-db', version: 1 });
        expect(all[1]).toMatchObject({ c: 0, id: 2, v: 1, s: 1, r: { name: 'app.todo', history: 'forever', load: 'start', parent: null, version: 1, schema: { type: 'object' } } });
        const [block, change] = all.slice(start);
        expect(block).toEqual({ c: 2, id: 1, v: 1, ch: change.id, s: 1, r: { _id: 1, title: 'Buy milk', due: null }, crc: expect.any(String) });
        expect(change).toEqual({
            c: 1,
            id: change.id,
            v: 1,
            ch: change.id,
            r: { at: '2026-12-04T10:00:00.000Z', by: 'owner', action: 'test.change', records: [{ c: 2, id: 1, from: 0, to: 1 }] },
            crc: expect.any(String)
        });
        expect(Object.keys(block).at(-1)).toBe('crc');
    });

    it('refuses a file that is not a ledger, and writes nothing to it', async () => {
        const storage = new MemoryStorage(Buffer.from('{"version":1,"user":null}\n'));
        await expect(open(storage)).rejects.toMatchObject({ code: 'format' });
        expect(storage.data.toString()).toBe('{"version":1,"user":null}\n');
    });
});

// ─── Writing and reading ─────────────────────────────────────────────────────────────────────────────────────────────

describe('writing and reading', () => {
    it('writes a record and reads it back as its type, a copy each time', async () => {
        const db = await open(new MemoryStorage());
        const due = new Date('2026-12-05T08:00:00.000Z');
        const change = await db.change(jarvis, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk', due)));
        expect(change).toMatchObject({ by: 'jarvis', action: 'test.tool', conversationId: 7, records: [{ c: 2, id: 1, from: 0, to: 1 }] });

        const read = await db.get<Todo>('app.todo', 1);
        expect(read).toEqual(todo(1, 'Buy milk', due));
        expect(read!.due).toBeInstanceOf(Date);
        read!.title = 'changed';
        expect((await db.get<Todo>('app.todo', 1))!.title).toBe('Buy milk');
        expect(await db.all('app.todo')).toHaveLength(1);
        expect(db.ids('app.todo')).toEqual([1]);
        expect(await db.get('app.todo', 2)).toBeUndefined();
    });

    it("doesn't keep the caller's object: changing it after the put changes nothing", async () => {
        const db = await open(new MemoryStorage());
        const value = todo(1, 'Buy milk');
        await db.change(owner, (tx) => {
            tx.put('app.todo', 1, value);
            value.title = 'mutated';
        });
        expect((await db.get<Todo>('app.todo', 1))!.title).toBe('Buy milk');
    });

    it('writes nothing for a put equal to the record or a delete of a missing one', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk')));
        const size = storage.size();
        expect(await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk')))).toBeNull();
        expect(await db.change(owner, (tx) => tx.delete('app.todo', 99))).toBeNull();
        expect(storage.size()).toBe(size);
    });

    it('reads its own writes inside a change, and queues changes so none is lost', async () => {
        const db = await open(new MemoryStorage());
        await db.change(owner, (tx) => tx.put('app.conversation', 1, { _id: 1, title: '0' }));
        await Promise.all(
            Array.from({ length: 10 }, () =>
                db.change(owner, async (tx) => {
                    const conversation = await tx.get<Conversation>('app.conversation', 1);
                    await new Promise((resolve) => setTimeout(resolve, 1));
                    tx.put('app.conversation', 1, { ...conversation!, title: String(Number(conversation!.title) + 1) });
                    expect((await tx.get<Conversation>('app.conversation', 1))!.title).toBe(String(Number(conversation!.title) + 1));
                })
            )
        );
        expect((await db.get<Conversation>('app.conversation', 1))!.title).toBe('10');
    });

    it('tells a listener what changed', async () => {
        const events: unknown[] = [];
        const db = await open(new MemoryStorage(), { onChange: (event) => events.push(event) });
        const change = await db.change(owner, (tx) => {
            tx.put('app.todo', 1, todo(1, 'a'));
            tx.put('app.todo', 2, todo(2, 'b'));
        });
        await db.change(owner, (tx) => tx.delete('app.todo', 2));
        expect(events).toEqual([
            { change: change!.id, collection: 'app.todo', id: 1, from: 0, to: 1, deleted: false },
            { change: change!.id, collection: 'app.todo', id: 2, from: 0, to: 1, deleted: false },
            { change: expect.any(Number), collection: 'app.todo', id: 2, from: 1, to: 2, deleted: true }
        ]);
    });
});

describe('versions', () => {
    it('keeps every version, with the change that made it, and a delete as a version', async () => {
        const db = await open(new MemoryStorage());
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk')));
        await db.change(jarvis, (tx) => tx.put('app.todo', 1, todo(1, 'Buy oat milk')));
        await db.change(owner, (tx) => tx.delete('app.todo', 1));

        expect(await db.get('app.todo', 1)).toBeUndefined();
        expect(db.ids('app.todo')).toEqual([]);
        const history = await db.history<Todo>('app.todo', 1);
        expect(history.map((entry) => [entry.v, entry.value?.title ?? null, entry.change?.by])).toEqual([
            [1, 'Buy milk', 'owner'],
            [2, 'Buy oat milk', 'jarvis'],
            [3, null, 'owner']
        ]);
        expect(await db.version<Todo>('app.todo', 1, 2)).toEqual(todo(1, 'Buy oat milk'));
        expect(await db.version('app.todo', 1, 3)).toBeNull();
        expect(await db.version('app.todo', 1, 9)).toBeUndefined();

        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Back')));
        expect((await db.history('app.todo', 1)).map((entry) => entry.v)).toEqual([1, 2, 3, 4]);
    });

    it("keeps no old versions for a collection whose rule is 'none'", async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        for (const token of ['one', 'two', 'three']) await db.change(system, (tx) => tx.put('auth.session', 1, { token }));
        expect(await db.get('auth.session', 1)).toEqual({ token: 'three' });
        expect((await db.history('auth.session', 1)).map((entry) => entry.v)).toEqual([3]);
        expect(await db.version('auth.session', 1, 1)).toBeUndefined();

        expect(storage.data.toString()).toContain('"token":"one"');
        await db.compact();
        expect(storage.data.toString()).not.toContain('"token":"one"');
        expect(storage.data.toString()).not.toContain('"token":"two"');
        const reopened = await open(storage);
        expect(await reopened.get('auth.session', 1)).toEqual({ token: 'three' });
        expect((await reopened.history('auth.session', 1)).map((entry) => entry.v)).toEqual([3]);
    });
});

describe('a change of several records', () => {
    it('is written whole, or, when one record is invalid, not at all', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const before = Buffer.from(storage.data);
        const failed = db.change(owner, (tx) => {
            tx.put('app.todo', 1, todo(1, 'fine'));
            tx.put('app.todo', 2, todo(2, ''));
        });
        await expect(failed).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('app.todo 2 is not valid: a todo needs a title') });
        expect(storage.data.equals(before)).toBe(true);
        expect(await db.get('app.todo', 1)).toBeUndefined();

        await db.change(owner, (tx) => {
            tx.put('app.todo', 1, todo(1, 'one'));
            tx.put('app.todo', 2, todo(2, 'two'));
        });
        expect(db.ids('app.todo')).toEqual([1, 2]);
    });

    it('is not written when the callback throws', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const size = storage.size();
        await expect(
            db.change(owner, (tx) => {
                tx.put('app.todo', 1, todo(1, 'one'));
                throw new Error('changed my mind');
            })
        ).rejects.toThrow('changed my mind');
        expect(storage.size()).toBe(size);
    });
});

// ─── Crashes and damage ──────────────────────────────────────────────────────────────────────────────────────────────

describe('a crash', () => {
    it('at every byte of a write leaves the change before it, and the end cut back', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk')));
        const before = Buffer.from(storage.data);
        const beforeDump = await dump(before);
        await db.change(owner, (tx) => {
            tx.put('app.todo', 1, todo(1, 'Buy oat milk'));
            tx.put('app.todo', 2, todo(2, 'Call Zoe'));
            tx.put('app.conversation', 3, { _id: 3, title: 'Hi' });
        });
        const written = storage.data.subarray(before.length);

        for (let cut = 0; cut < written.length; cut++) {
            const crashed = new MemoryStorage(Buffer.concat([before, written.subarray(0, cut)]));
            const warn = vi.fn();
            const reopened = await open(crashed, { log: { warn } });
            expect(crashed.data.equals(before), `cut at ${cut}`).toBe(true);
            expect(await reopened.dump()).toEqual(beforeDump);
            expect((await reopened.get<Todo>('app.todo', 1))!.title).toBe('Buy milk');
            if (cut > 0) expect(warn).toHaveBeenCalledWith(expect.stringContaining('cut back'), { bytes: cut });
        }
        const whole = await open(new MemoryStorage(Buffer.concat([before, written])));
        expect(whole.ids('app.todo')).toEqual([1, 2]);
    });

    it('while the file is new leaves a file that opens', async () => {
        const storage = new MemoryStorage();
        await open(storage);
        const all = Buffer.from(storage.data);
        for (let cut = 0; cut < all.length; cut++) {
            const crashed = new MemoryStorage(all.subarray(0, cut));
            const db = await open(crashed);
            expect(db.collections().map((collection) => collection.name)).toEqual(['app.todo', 'auth.session', 'app.conversation', 'app.message']);
        }
    });

    it('mid-append, while running: the change fails, its bytes are taken back, and the next change works', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'one')));
        const before = Buffer.from(storage.data);
        storage.failAppendAfter = 30;
        await expect(db.change(owner, (tx) => tx.put('app.todo', 2, todo(2, 'two')))).rejects.toThrow('a crash after 30 bytes');
        expect(storage.data.equals(before)).toBe(true);
        expect(await db.get('app.todo', 2)).toBeUndefined();
        await db.change(owner, (tx) => tx.put('app.todo', 3, todo(3, 'three')));
        expect((await open(storage)).ids('app.todo')).toEqual([1, 3]);
    });

    it("mid-append, when the bytes can't be taken back: writes stop, and opening again cuts them", async () => {
        const storage = new MemoryStorage();
        const db = await open(storage, { log: { error: () => undefined } });
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'one')));
        storage.failAppendAfter = 30;
        storage.failTruncate = true;
        await expect(db.change(owner, (tx) => tx.put('app.todo', 2, todo(2, 'two')))).rejects.toThrow();
        await expect(db.change(owner, (tx) => tx.put('app.todo', 3, todo(3, 'three')))).rejects.toMatchObject({ code: 'broken' });
        storage.failTruncate = false;
        const reopened = await open(storage, { log: { warn: () => undefined } });
        expect(reopened.ids('app.todo')).toEqual([1]);
        await reopened.change(owner, (tx) => tx.put('app.todo', 3, todo(3, 'three')));
        expect(reopened.ids('app.todo')).toEqual([1, 3]);
    });
});

describe('damage in the middle', () => {
    it('is logged and left out, and nothing is cut', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'first')));
        await db.change(owner, (tx) => tx.put('app.todo', 2, todo(2, 'second')));
        await db.change(owner, (tx) => tx.put('app.todo', 3, todo(3, 'third')));
        const damaged = Buffer.from(storage.data.toString().replace('"second"', '"sec0nd"'));
        const size = damaged.length;
        const error = vi.fn();
        const reopened = await open(new MemoryStorage(damaged), { log: { error } });

        expect(reopened.ids('app.todo')).toEqual([1, 3]);
        expect(error).toHaveBeenCalledWith('Ledger DB: a damaged line was left out', expect.objectContaining({ reason: 'its checksum does not match' }));
        expect(reopened.damage()).toHaveLength(1);
        const report = await check(damaged);
        expect(report.damaged).toEqual([expect.objectContaining({ line: reopened.damage()[0].line })]);
        expect(report.unfinished).toBe(0);
        expect(size).toBe(damaged.length);
    });

    it("doesn't compact the damaged line away at open", async () => {
        const storage = new MemoryStorage();
        const db = await open(storage, { compactMinSize: 0 });
        for (let i = 0; i < 5; i++) await db.change(system, (tx) => tx.put('auth.session', 1, { token: `t${i}` }));
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'one')));
        await db.change(owner, (tx) => tx.put('app.todo', 2, todo(2, 'two')));
        const damaged = new MemoryStorage(Buffer.from(storage.data.toString().replace('"one"', '"0ne"')));
        const size = damaged.size();
        await open(damaged, { compactMinSize: 0, log: { error: () => undefined } });
        expect(damaged.size()).toBe(size);
    });

    it('in a change record leaves out the blocks it named', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'one')));
        await db.change({ by: 'owner', action: 'the.damaged' }, (tx) => tx.put('app.todo', 2, todo(2, 'two')));
        await db.change(owner, (tx) => tx.put('app.todo', 3, todo(3, 'three')));
        const damaged = new MemoryStorage(Buffer.from(storage.data.toString().replace('"the.damaged"', '"the.dameged"')));
        const warn = vi.fn();
        const reopened = await open(damaged, { log: { warn, error: () => undefined } });
        expect(reopened.ids('app.todo')).toEqual([1, 3]);
        expect(warn).toHaveBeenCalledWith('Ledger DB: lines no change names were left out', { count: 1 });
    });
});

// ─── Compaction ──────────────────────────────────────────────────────────────────────────────────────────────────────

describe('compaction', () => {
    it('keeps current records, the history the rules keep, and their changes; the state is the same after', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'v1')));
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'v2')));
        for (let i = 0; i < 20; i++) await db.change(system, (tx) => tx.put('auth.session', 5, { token: `t${i}` }));
        await db.change(system, (tx) => tx.put('auth.session', 6, { token: 'gone' }));
        await db.change(system, (tx) => tx.delete('auth.session', 6));
        const before = await db.dump();
        const size = storage.size();

        await db.compact();
        expect(storage.size()).toBeLessThan(size / 2);
        expect(db.stats()).toEqual({ size: storage.size(), wanted: storage.size() });
        expect(await db.dump()).toEqual(before);
        expect((await db.history<Todo>('app.todo', 1)).map((entry) => entry.value!.title)).toEqual(['v1', 'v2']);
        expect(storage.data.toString()).not.toContain('"gone"');
        expect(await (await open(storage)).dump()).toEqual(before);
    });

    it('runs at open when over a third of the file is not wanted', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        for (let i = 0; i < 20; i++) await db.change(system, (tx) => tx.put('auth.session', 5, { token: `t${i}` }));
        const size = storage.size();
        await open(storage, { compactMinSize: 1 << 20 });
        expect(storage.size()).toBe(size);
        await open(storage, { compactMinSize: 0 });
        expect(storage.size()).toBeLessThan(size / 2);
    });

    it('that crashes leaves the file as it was', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        for (let i = 0; i < 5; i++) await db.change(system, (tx) => tx.put('auth.session', 5, { token: `t${i}` }));
        const before = Buffer.from(storage.data);
        storage.failRewrite = true;
        await expect(db.compact()).rejects.toThrow('a crash during the rewrite');
        expect(storage.data.equals(before)).toBe(true);
        await db.change(system, (tx) => tx.put('auth.session', 5, { token: 'after' }));
        expect(await (await open(storage)).get('auth.session', 5)).toEqual({ token: 'after' });
    });

    it('in a file: a leftover .compact is deleted at open, and the file is mode 600', async () => {
        const file = path.join(dir, 'data', 'db.ledger');
        const db = await open(file);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'one')));
        await db.compact();
        await db.close();
        fs.writeFileSync(`${file}.compact`, 'half a compaction');
        const reopened = await open(file);
        expect(fs.existsSync(`${file}.compact`)).toBe(false);
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        expect((await reopened.get<Todo>('app.todo', 1))!.title).toBe('one');
        await reopened.close();
    });
});

// ─── Purge ───────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('purge', () => {
    it('forgets a record and every version of it: gone from queries, history and the file', async () => {
        const file = path.join(dir, 'db.ledger');
        const db = await open(file);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'my secret: 1234')));
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'my secret: 5678')));
        await db.change(owner, (tx) => tx.put('app.todo', 2, todo(2, 'keep me')));
        expect(fs.readFileSync(file, 'utf8')).toContain('my secret');

        const change = await db.purge(owner, [{ collection: 'app.todo', id: 1 }]);
        expect(change).toMatchObject({ by: 'owner', records: [], purged: [{ c: 2, id: 1 }] });
        expect(await db.get('app.todo', 1)).toBeUndefined();
        expect(await db.history('app.todo', 1)).toEqual([]);
        expect(db.ids('app.todo')).toEqual([2]);
        const text = fs.readFileSync(file, 'utf8');
        expect(text).not.toContain('my secret');
        expect(text).not.toContain('1234');
        expect(text).toContain('keep me');
        expect(db.listChanges().at(-1)).toMatchObject({ purged: [{ c: 2, id: 1 }] });
        await db.close();

        const reopened = await open(file);
        expect(reopened.ids('app.todo')).toEqual([2]);
        expect(await reopened.history('app.todo', 1)).toEqual([]);
        expect(reopened.listChanges().at(-1)).toMatchObject({ purged: [{ c: 2, id: 1 }] });
        await reopened.close();
    });

    it('that crashes before its compaction is finished at the next open', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'my secret')));
        storage.failRewrite = true;
        await expect(db.purge(owner, [{ collection: 'app.todo', id: 1 }])).rejects.toThrow();
        expect(storage.data.toString()).toContain('my secret');
        const reopened = await open(storage);
        expect(storage.data.toString()).not.toContain('my secret');
        expect(await reopened.get('app.todo', 1)).toBeUndefined();
    });

    it("can't be undone, and an earlier change of the record is gone with it", async () => {
        const db = await open(new MemoryStorage());
        const created = await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'x')));
        const purge = await db.purge(owner, [{ collection: 'app.todo', id: 1 }]);
        await expect(db.undo(purge.id, owner)).rejects.toMatchObject({ code: 'not-undoable' });
        await expect(db.undo(created!.id, owner)).rejects.toMatchObject({ code: 'not-found' }); // a change left with no record goes too
        expect(db.latestUndoable()).toBeNull();
    });

    it("refuses a record that isn't there, or one with children", async () => {
        const db = await open(new MemoryStorage());
        await expect(db.purge(owner, [{ collection: 'app.todo', id: 1 }])).rejects.toMatchObject({ code: 'not-found' });
        await db.change(owner, (tx) => {
            tx.put('app.conversation', 1, { _id: 1, title: 'c' });
            tx.put('app.message', 2, { _id: 2, conversationId: 1, text: 'm' });
        });
        await expect(db.purge(owner, [{ collection: 'app.conversation', id: 1 }])).rejects.toMatchObject({ code: 'children' });
        await db.purge(owner, [
            { collection: 'app.message', id: 2 },
            { collection: 'app.conversation', id: 1 }
        ]);
        expect(await db.children('app.message', 1)).toEqual([]);
    });
});

// ─── Undo ────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('undo and redo', () => {
    it('takes a change back as new versions, and redo is undoing the undo', async () => {
        const db = await open(new MemoryStorage());
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk')));
        const rename = await db.change(jarvis, (tx) => {
            tx.put('app.todo', 1, todo(1, 'Buy oat milk'));
            tx.put('app.todo', 2, todo(2, 'New'));
        });

        const undo = await db.undo(rename!.id, owner);
        expect(undo).toMatchObject({
            undoes: rename!.id,
            by: 'owner',
            records: [
                { c: 2, id: 1, from: 2, to: 3 },
                { c: 2, id: 2, from: 1, to: 2 }
            ]
        });
        expect((await db.get<Todo>('app.todo', 1))!.title).toBe('Buy milk');
        expect(await db.get('app.todo', 2)).toBeUndefined();
        expect((await db.history('app.todo', 1)).map((entry) => entry.v)).toEqual([1, 2, 3]);

        const redo = await db.undo(undo.id, owner);
        expect(redo.undoes).toBe(undo.id);
        expect((await db.get<Todo>('app.todo', 1))!.title).toBe('Buy oat milk');
        expect((await db.get<Todo>('app.todo', 2))!.title).toBe('New');
    });

    it('brings back a deleted record', async () => {
        const db = await open(new MemoryStorage());
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk')));
        const deleted = await db.change(owner, (tx) => tx.delete('app.todo', 1));
        await db.undo(deleted!.id, owner);
        expect((await db.get<Todo>('app.todo', 1))!.title).toBe('Buy milk');
    });

    it('is refused when a record has changed since, naming what changed it', async () => {
        const db = await open(new MemoryStorage());
        const first = await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'one')));
        await db.change({ by: 'jarvis', action: 'todo.rename' }, (tx) => tx.put('app.todo', 1, todo(1, 'two')));
        const refused = db.undo(first!.id, owner);
        await expect(refused).rejects.toBeInstanceOf(LedgerError);
        await expect(refused).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('by jarvis, todo.rename') });
        expect((await db.get<Todo>('app.todo', 1))!.title).toBe('two');
    });

    it("skips records in a collection that keeps no history, and is refused when that is all there is, or for collection 0's changes", async () => {
        const db = await open(new MemoryStorage());
        await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'one')));
        const mixed = await db.change(owner, (tx) => {
            tx.put('app.todo', 1, todo(1, 'two'));
            tx.put('auth.session', 2, { token: 'signed in' });
        });
        await db.change(system, (tx) => tx.put('auth.session', 2, { token: 'refreshed' })); // changed since: no matter, it is skipped
        expect(db.latestUndoable()!.id).toBe(mixed!.id);
        const undo = await db.undo(mixed!.id, owner);
        expect(undo.records).toEqual([{ c: 2, id: 1, from: 2, to: 3 }]);
        expect((await db.get<Todo>('app.todo', 1))!.title).toBe('one');
        expect(await db.get('auth.session', 2)).toEqual({ token: 'refreshed' });

        const session = await db.change(owner, (tx) => tx.put('auth.session', 3, { token: 't' }));
        await expect(db.undo(session!.id, owner)).rejects.toMatchObject({ code: 'not-undoable' });
        expect(db.latestUndoable()!.id).not.toBe(session!.id);
        await expect(db.undo(db.listChanges()[0].id, owner)).rejects.toMatchObject({ code: 'not-undoable' });
    });

    it("finds the latest undoable change: the owner's or Jarvis's, skipping the server's, and further back each undo", async () => {
        const db = await open(new MemoryStorage());
        expect(db.latestUndoable()).toBeNull(); // collection 0's change at open is by system
        const remind = await db.change(jarvis, (tx) => tx.put('app.todo', 1, todo(1, 'Call Zoe')));
        const milk = await db.change(owner, (tx) => tx.put('app.todo', 2, todo(2, 'Buy milk')));
        await db.change(system, (tx) => tx.put('app.todo', 1, todo(1, 'Call Zoe (fired)')));
        expect(db.latestUndoable()!.id).toBe(milk!.id);

        const undoMilk = await db.undo(db.latestUndoable()!.id, owner);
        expect(await db.get('app.todo', 2)).toBeUndefined();
        expect(db.latestUndoable()!.id).toBe(remind!.id); // the undo itself is skipped: undo again goes further back

        const redo = await db.undo(undoMilk.id, owner);
        expect(db.latestUndoable()!.id).toBe(redo.id); // a redo counts as the change it brought back
        await db.undo(redo.id, owner);
        expect(await db.get('app.todo', 2)).toBeUndefined();
        expect(db.latestUndoable()!.id).toBe(remind!.id);
    });
});

// ─── Collections loaded on demand, and parents ───────────────────────────────────────────────────────────────────────

describe('a collection loaded on demand', () => {
    it('holds only the index, and reads a body from the file each time', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        await db.change(owner, (tx) => {
            tx.put('app.conversation', 1, { _id: 1, title: 'Hi' });
            for (let i = 2; i < 6; i++) tx.put('app.message', i, { _id: i, conversationId: 1, text: `message ${i}` });
        });
        const reads = vi.spyOn(storage, 'readAt');
        const reopened = await open(storage);
        expect(reads).not.toHaveBeenCalled();
        expect(await reopened.get('app.message', 3)).toEqual({ _id: 3, conversationId: 1, text: 'message 3' });
        expect(reads).toHaveBeenCalledTimes(1);
        expect((await reopened.children<Message>('app.message', 1)).map((message) => message.text)).toEqual(['message 2', 'message 3', 'message 4', 'message 5']);
        expect(reopened.ids('app.message')).toEqual([2, 3, 4, 5]);

        await reopened.change(owner, (tx) => tx.put('app.message', 3, { _id: 3, conversationId: 1, text: 'edited' }));
        await reopened.compact();
        expect(await reopened.get('app.message', 3)).toEqual({ _id: 3, conversationId: 1, text: 'edited' });
        expect(await reopened.version('app.message', 3, 1)).toEqual({ _id: 3, conversationId: 1, text: 'message 3' });
    });
});

describe('the parent check', () => {
    it('refuses a record whose parent is missing, and a parent deleted before its children', async () => {
        const db = await open(new MemoryStorage());
        await expect(db.change(owner, (tx) => tx.put('app.message', 2, { _id: 2, conversationId: 1, text: 'orphan' }))).rejects.toMatchObject({ code: 'parent' });

        await db.change(owner, (tx) => {
            tx.put('app.message', 2, { _id: 2, conversationId: 1, text: 'hello' });
            tx.put('app.conversation', 1, { _id: 1, title: 'Hi' });
        });
        await expect(db.change(owner, (tx) => tx.delete('app.conversation', 1))).rejects.toMatchObject({ code: 'children', message: 'app.conversation 1 still has records in app.message' });
        await db.change(owner, (tx) => {
            tx.delete('app.conversation', 1);
            tx.delete('app.message', 2);
        });
        expect(db.ids('app.conversation')).toEqual([]);
    });

    it('refuses an undo that would bring back a child without its parent', async () => {
        const db = await open(new MemoryStorage());
        await db.change(owner, (tx) => {
            tx.put('app.conversation', 1, { _id: 1, title: 'Hi' });
            tx.put('app.message', 2, { _id: 2, conversationId: 1, text: 'hello' });
        });
        const deleteMessage = await db.change(owner, (tx) => tx.delete('app.message', 2));
        await db.change(owner, (tx) => tx.delete('app.conversation', 1));
        await expect(db.undo(deleteMessage!.id, owner)).rejects.toMatchObject({ code: 'parent' });
    });
});

// ─── Codecs and schemas ──────────────────────────────────────────────────────────────────────────────────────────────

describe('codecs', () => {
    it('a record that fails on read is logged and left out; a strict collection stops the open', async () => {
        const storage = new MemoryStorage();
        const lax = await open(storage, { collections: [{ name: 'app.todo', codec: plain(() => true), schema: { type: 'object' } }] });
        await lax.change(owner, (tx) => {
            tx.put('app.todo', 1, { _id: 1, title: 'fine', due: null });
            tx.put('app.todo', 2, { _id: 2, title: '', due: null });
        });
        const error = vi.fn();
        const db = await open(storage, { log: { error } });
        expect(db.ids('app.todo')).toEqual([1]);
        expect(error).toHaveBeenCalledWith("Ledger DB: a record can't be read, and is left out", expect.objectContaining({ collection: 'app.todo', id: 2, error: 'a todo needs a title' }));
        await expect(open(storage, { collections: [{ ...todos, strict: true }] })).rejects.toMatchObject({ code: 'damaged' });
        expect((await check(storage, { collections: [todos] })).invalid).toEqual([{ collection: 'app.todo', id: 2, v: 1, reason: 'a todo needs a title' }]);
    });
});

describe('a schema change', () => {
    const v1: CollectionDeclaration = { name: 'app.note', codec: plain((j) => typeof j?.body === 'string'), schema: { properties: { body: {} } } };
    const v2: CollectionDeclaration = {
        name: 'app.note',
        codec: plain((j) => typeof j?.text === 'string' && typeof j?.pinned === 'boolean'),
        version: 2,
        schema: { properties: { text: {}, pinned: {} } },
        migrations: { 2: (json) => ({ text: json.body, pinned: false }) }
    };

    it("is a new version of the collection's record, and the current records are migrated in one change by system", async () => {
        const storage = new MemoryStorage();
        const first = await open(storage, { collections: [v1] });
        await first.change(owner, (tx) => tx.put('app.note', 1, { body: 'old' }));
        await first.change(owner, (tx) => tx.put('app.note', 1, { body: 'newer' }));
        await first.change(owner, (tx) => tx.put('app.note', 2, { body: 'other' }));

        const db = await open(storage, { collections: [v2] });
        expect(await db.get('app.note', 1)).toEqual({ text: 'newer', pinned: false });
        const migration = db.listChanges().at(-1)!;
        expect(migration).toMatchObject({ by: 'system', action: 'ledger.collections' });
        expect(migration.records).toEqual([
            { c: 0, id: 2, from: 1, to: 2 },
            { c: 2, id: 1, from: 2, to: 3 },
            { c: 2, id: 2, from: 1, to: 2 }
        ]);
        expect(db.collections()).toEqual([expect.objectContaining({ n: 2, name: 'app.note', version: 2, schema: v2.schema })]);
        const written = lines(storage).map((line) => JSON.parse(line));
        expect(written.filter((line) => line.c === 2 && line.v === 3)).toEqual([expect.objectContaining({ s: 2, r: { text: 'newer', pinned: false } })]);
        const schemaHistory = (await dump(storage, { history: true })) as any;
        expect(schemaHistory.changes.flatMap((change: any) => change.blocks.filter((block: any) => block.c === 0).map((block: any) => block.r.version))).toEqual([1, 2]);

        // Old versions are migrated when read; reopening migrates nothing more.
        expect(await db.version('app.note', 1, 1)).toEqual({ text: 'old', pinned: false });
        const changes = db.listChanges().length;
        expect((await open(storage, { collections: [v2] })).listChanges()).toHaveLength(changes);
    });

    it('newer in the file than in the code stops the open before anything is written', async () => {
        const storage = new MemoryStorage();
        await open(storage, { collections: [v2] });
        const before = Buffer.from(storage.data);
        await expect(open(storage, { collections: [v1] })).rejects.toMatchObject({ code: 'newer', message: expect.stringContaining('app.note is at schema version 2') });
        expect(storage.data.equals(before)).toBe(true);
    });

    it("of a collection's rule or JSON Schema alone is a new version too, and an unchanged one writes nothing", async () => {
        const storage = new MemoryStorage();
        await open(storage, { collections: [v1] });
        const size = storage.size();
        await open(storage, { collections: [v1] });
        expect(storage.size()).toBe(size);
        const db = await open(storage, { collections: [{ ...v1, history: 'none' }] });
        expect(db.collections()[0].history).toBe('none');
        expect(db.listChanges()).toHaveLength(2);
    });
});

// ─── Dump, load, snapshot, reopen ────────────────────────────────────────────────────────────────────────────────────

async function sample(storage: LedgerStorage | string): Promise<LedgerDB> {
    const db = await open(storage);
    await db.change(owner, (tx) => tx.put('app.todo', 1, todo(1, 'Buy milk', new Date('2026-12-05T08:00:00.000Z'))));
    await db.change(jarvis, (tx) => tx.put('app.todo', 1, todo(1, 'Buy oat milk', new Date('2026-12-05T08:00:00.000Z'))));
    await db.change(owner, (tx) => {
        tx.put('app.conversation', 2, { _id: 2, title: 'Hi' });
        tx.put('app.message', 3, { _id: 3, conversationId: 2, text: 'Hello' });
    });
    await db.change(system, (tx) => tx.put('auth.session', 4, { token: 'first' }));
    await db.change(system, (tx) => tx.put('auth.session', 4, { token: 'abc' }));
    await db.change(owner, (tx) => tx.put('app.todo', 5, todo(5, 'Gone soon')));
    await db.change(owner, (tx) => tx.delete('app.todo', 5));
    return db;
}

describe('dump and load', () => {
    it('a plain dump is the current records by collection, and loads back as one change by system', async () => {
        const db = await sample(new MemoryStorage());
        const plainDump = await db.dump();
        expect(plainDump).toMatchObject({ format: 'ledger-db', version: 1, history: false });
        expect(plainDump.history === false && plainDump.collections.find((collection) => collection.name === 'app.todo')!.records).toEqual([
            { id: 1, v: 2, s: 1, record: { _id: 1, title: 'Buy oat milk', due: '2026-12-05T08:00:00.000Z' } }
        ]);

        const target = new MemoryStorage();
        expect(await load(JSON.parse(JSON.stringify(plainDump)), target, { collections: ALL, newId, now })).toEqual({ records: 4 });
        const loaded = await open(target);
        expect(await loaded.get('app.todo', 1)).toEqual(await db.get('app.todo', 1));
        expect(await loaded.children('app.message', 2)).toEqual([{ _id: 3, conversationId: 2, text: 'Hello' }]);
        expect((await loaded.history('app.todo', 1)).map((entry) => entry.v)).toEqual([1]);
        expect(loaded.listChanges().map((change) => change.action)).toEqual(['ledger.collections', 'ledger.load']);
        const records = (json: LedgerDump) => (json.history ? [] : json.collections.map((collection) => collection.records.map((record) => record.record)));
        expect(records(await loaded.dump())).toEqual(records(plainDump));
    });

    it('a dump with history loads back every change and version as they were', async () => {
        const db = await sample(new MemoryStorage());
        const historyDump = await db.dump({ history: true });
        const target = new MemoryStorage();
        await load(JSON.parse(JSON.stringify(historyDump)), target, { collections: ALL });
        const loaded = await open(target);
        expect(await loaded.dump({ history: true })).toEqual(historyDump);
        expect(loaded.listChanges()).toEqual(db.listChanges());
        expect(await loaded.history('app.todo', 1)).toEqual(await db.history('app.todo', 1));
        expect(await loaded.history('app.todo', 5)).toEqual(await db.history('app.todo', 5));
    });

    it('checks every record through its codec, and writes nothing when one fails', async () => {
        const db = await sample(new MemoryStorage());
        const historyDump = (await db.dump({ history: true })) as any;
        historyDump.changes[1].blocks[0].r.title = '';
        const target = new MemoryStorage();
        await expect(load(historyDump, target, { collections: ALL })).rejects.toMatchObject({ code: 'invalid' });
        expect(target.size()).toBe(0);

        const plainDump = (await db.dump()) as any;
        plainDump.collections[0].records[0].record.title = '';
        const plainTarget = new MemoryStorage();
        await expect(load(plainDump, plainTarget, { collections: ALL })).rejects.toMatchObject({ code: 'invalid' });
        expect(plainTarget.data.toString()).not.toContain('"Buy oat milk"');
        await expect(load(plainDump, new MemoryStorage(Buffer.from('x')))).rejects.toMatchObject({ code: 'exists' });
    });
});

describe('a snapshot', () => {
    it('is a compacted copy, taken in the write queue, that opens to the same state', async () => {
        const storage = new MemoryStorage();
        const db = await sample(storage);
        const target = new MemoryStorage();
        const writing = db.change(owner, (tx) => tx.put('app.todo', 9, todo(9, 'in line first')));
        await db.snapshot(target);
        await writing;
        const copy = await open(target);
        expect(await copy.dump()).toEqual(await db.dump());
        expect(await copy.history('app.todo', 1)).toEqual(await db.history('app.todo', 1));
        await expect(db.snapshot(target)).rejects.toMatchObject({ code: 'exists' });
    });

    it('to a file', async () => {
        const db = await sample(new MemoryStorage());
        const file = path.join(dir, 'backup', 'db.ledger');
        await db.snapshot(file);
        expect(await dump(file)).toEqual(await db.dump());
    });
});

describe('reopening', () => {
    it('gives the same state, from a file', async () => {
        const file = path.join(dir, 'db.ledger');
        const db = await sample(file);
        const state = { plain: await db.dump(), history: await db.dump({ history: true }), changes: db.listChanges(), undoable: db.latestUndoable() };
        await db.close();
        await expect(db.get('app.todo', 1)).resolves.toBeDefined(); // memory still answers
        await expect(db.change(owner, (tx) => tx.delete('app.todo', 1))).rejects.toMatchObject({ code: 'closed' });

        const reopened = await open(file);
        expect({ plain: await reopened.dump(), history: await reopened.dump({ history: true }), changes: reopened.listChanges(), undoable: reopened.latestUndoable() }).toEqual(state);
        expect(await reopened.get('app.message', 3)).toEqual({ _id: 3, conversationId: 2, text: 'Hello' });
        await reopened.close();
    });
});

// ─── Standalone ──────────────────────────────────────────────────────────────────────────────────────────────────────

describe('standalone', () => {
    it('opens and dumps a file with nothing but the package: no declarations, no codecs', async () => {
        const file = path.join(dir, 'moved', 'db.ledger');
        await (await sample(file)).close();
        const size = fs.statSync(file).size;

        const db = await LedgerDB.open({ storage: file });
        expect(db.collections().map((collection) => collection.name)).toEqual(['app.todo', 'auth.session', 'app.conversation', 'app.message']);
        const json = (await db.dump()) as any;
        expect(json.collections[0].records[0].record).toEqual({ _id: 1, title: 'Buy oat milk', due: '2026-12-05T08:00:00.000Z' });
        expect(await db.get('app.message', 3)).toEqual({ _id: 3, conversationId: 2, text: 'Hello' });
        await db.compact();
        await db.close();
        expect(fs.statSync(file).size).toBeLessThan(size); // the session's old version

        expect(await dump(file)).toEqual(json);
        const report = await check(file);
        expect(report).toMatchObject({ damaged: [], unfinished: 0, orphans: 0 });
        expect(report.collections.find((collection) => collection.name === 'app.todo')).toMatchObject({ records: 1, deleted: 1, versions: 4 });
    });

    it("imports only Node built-ins, and the package's own files", () => {
        for (const file of ['./ledger-db.ts', './format.ts']) {
            const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
            const imports = [...source.matchAll(/^(?:import|export) [\s\S]*? from '([^']+)';$/gm)].map((match) => match[1]);
            expect(imports.length).toBeGreaterThan(0);
            expect(imports.every((name) => name.startsWith('node:') || name === './format.ts')).toBe(true);
        }
    });
});

describe('check', () => {
    it('reports an unfinished change, and the space history takes by collection', async () => {
        const storage = new MemoryStorage();
        await sample(storage);
        const unfinished = Buffer.concat([storage.data, Buffer.from('{"c":2,"id":1,"v":3')]);
        const report = await check(unfinished);
        expect(report.unfinished).toBe(19);
        const todosReport = report.collections.find((collection) => collection.name === 'app.todo')!;
        expect(todosReport.historyBytes).toBeGreaterThan(0);
        expect(todosReport.currentBytes).toBeGreaterThan(0);
        expect(report.collections.find((collection) => collection.name === 'auth.session')).toMatchObject({ records: 1, versions: 1, historyBytes: 0 });
    });
});
