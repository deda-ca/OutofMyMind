import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dump, type HistoryDump, type PlainDump } from '@jarvis/ledger-db';
import { Database, changesBy } from '../src/db/index.ts';
import { createLogger } from '../src/utility/index.ts';
import { TODO_PRIORITIES, TODO_SORTS } from '@jarvis/shared';
import type { Agent, Conversation, ConversationMessage, CryptoKey, Memory, Session, Todo, TodoList, Transcript, TranscriptRow, User } from '../src/types/index.ts';
import type { ReadingRecord } from '../src/db/collections.ts';

let dir: string;
let file: string;
let db: Database;

const open = async () => {
    const opened = new Database(file, createLogger({ console: false }));
    await opened.connect();
    return opened;
};

/** Closes the database and opens it again from the file (one process holds the file at a time). */
const reopen = async () => {
    await db.disconnect();
    db = await open();
    return db;
};

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-db-'));
    file = path.join(dir, 'db.ledger');
    db = await open();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const user = (): User => ({
    _id: 1,
    email: 'Ada@Example.com',
    firstName: 'Ada',
    lastName: 'L',
    passwordSalt: 's',
    passwordHash: 'h',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    passwordChangedAt: new Date('2026-01-01T00:00:00Z'),
    lastLoginAt: null
});
const key = (id: number): CryptoKey => ({ _id: id, algorithm: 'RS256', publicKey: 'pub', privateKey: 'priv', createdAt: new Date('2026-01-02T00:00:00Z') });
const session = (id: number, expireAt = new Date(Date.now() + 60_000)): Session => ({
    _id: id,
    _userId: 1,
    hashId: `hash${id}`,
    ipAddress: '::1',
    userAgent: 'ua',
    createdAt: new Date('2026-01-03T00:00:00Z'),
    expireAt
});
const TODO_BASE = {
    createdAt: new Date('2026-01-05T00:00:00Z'),
    updatedAt: new Date('2026-01-05T00:00:00Z'),
    headingId: null,
    notes: '',
    steps: [],
    priority: TODO_PRIORITIES[0],
    due: null,
    pinned: false,
    master: 'auto' as const,
    done: false,
    doneAt: null,
    createdBy: { kind: 'screen' as const },
    stage: null,
    stageAt: null,
    stageNote: '',
    stageOrder: 0,
    estimate: null,
    order: null
};
const list = (id: number): TodoList => ({
    _id: id,
    name: `List ${id}`,
    icon: '',
    inMaster: true,
    sort: TODO_SORTS[0],
    headings: [],
    order: 0,
    createdAt: new Date('2026-01-04T00:00:00Z'),
    updatedAt: new Date('2026-01-04T00:00:00Z')
});
const todo = (id: number, listId: number): Todo => ({ ...TODO_BASE, _id: id, listId, title: `To-do ${id}` });
/** The current records, by collection, as the file has them (dates as ISO strings). */
const onDisk = async (): Promise<Record<string, Record<string, unknown>[]>> => {
    const plain = (await dump(file)) as PlainDump;
    return Object.fromEntries(plain.collections.map((collection) => [collection.name, collection.documents.map((item) => ({ _id: item.id, ...(item.doc as Record<string, unknown>) }))]));
};
const text = () => fs.readFileSync(file, 'utf8');
/** The changes in the file, each block with its collection's name and its record's id. */
const changes = async () => {
    const history = (await dump(file, { history: true })) as HistoryDump;
    const names = new Map<number, string>();
    for (const change of history.changes) for (const block of change.blocks) if (block.c === 0 && block.doc) names.set(block.i, (block.doc as { name: string }).name);
    return history.changes.map((change) => ({ ...change, blocks: change.blocks.map((block) => ({ ...block, collection: names.get(block.c), id: block.i })) }));
};
/** The actions of the changes written since the file was opened (the collections' own left out). */
const actions = async () => (await changes()).map((change) => (change.body as { meta?: { action?: string } }).meta?.action).filter((action) => action !== 'ledger.collections');

describe('the file', () => {
    it('is created, a Ledger DB file with every collection and no records, mode 600', async () => {
        const plain = (await dump(file)) as PlainDump;
        expect(plain.format).toBe('ledger-db');
        expect(plain.collections.map((collection) => collection.name)).toEqual(
            expect.arrayContaining(['auth.user', 'auth.session', 'assistant.todo', 'assistant.todoList', 'vault.account', 'settings', 'state', 'plugin.value'])
        );
        expect(plain.collections.every((collection) => collection.documents.length === 0)).toBe(true);
        expect(plain.collections.find((collection) => collection.name === 'assistant.todo')).toMatchObject({ history: 'forever', parent: { field: 'listId', collection: 'assistant.todoList' } });
        expect(plain.collections.find((collection) => collection.name === 'auth.session')).toMatchObject({ history: 'none' });
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    });

    it('is left alone when it is damaged', async () => {
        await db.disconnect();
        const garbage = '{ not a ledger\n';
        fs.writeFileSync(file, garbage);
        await expect(new Database(file, createLogger({ console: false })).connect()).rejects.toThrow(/could not be opened.*left as is/);
        expect(fs.readFileSync(file, 'utf8')).toBe(garbage);
        fs.rmSync(file);
        db = await open();
    });

    it('keeps every change made at once, in order', async () => {
        await Promise.all(Array.from({ length: 20 }, (_, i) => db.auth.key.insertOne(key(i + 1))));
        expect((await onDisk())['auth.key']!.map((item) => item._id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    });

    it('stores dates as ISO strings and restores them as Dates', async () => {
        await db.auth.user.insertOne(user());
        await db.auth.session.insertOne(session(1, new Date('2099-01-01T00:00:00Z')));
        expect((await onDisk())['auth.user']![0]!.createdAt).toBe('2026-01-01T00:00:00.000Z');
        expect((await onDisk())['auth.session']![0]!.expireAt).toBe('2099-01-01T00:00:00.000Z');
        await reopen();
        const restored = (await db.auth.user.findOne(1))!;
        expect(restored.createdAt).toBeInstanceOf(Date);
        expect(restored).toEqual(user());
        expect((await db.auth.session.findAll())[0]!.expireAt).toEqual(new Date('2099-01-01T00:00:00Z'));
    });

    it('refuses a change that would make the data invalid, and changes nothing', async () => {
        const before = text();
        await expect(db.auth.user.insertOne({ ...user(), email: '' })).rejects.toThrow();
        await expect(db.auth.key.insertOne({ ...key(1), createdAt: new Date('not a date') })).rejects.toThrow();
        expect(await db.auth.user.findAll()).toEqual([]);
        expect(await db.auth.key.findAll()).toEqual([]);
        expect(text()).toBe(before);
    });

    it('is not written by a query that changes nothing', async () => {
        await db.auth.session.insertOne(session(1));
        const before = text();
        expect(await db.auth.session.deleteOne(999)).toBe(false);
        expect(await db.auth.session.deleteExpired()).toBe(0);
        expect(await db.auth.session.deleteAllExcept(1)).toBe(0);
        expect(await db.auth.user.updateLastLoginAt(5, new Date())).toBe(false);
        await db.assistant.toolEffects.set({ read: true, write: true, destructive: true, external: true });
        await db.assistant.toolProvider.setOff('web', false);
        expect(text()).toBe(before);
    });

    it('writes several records changed together as one change, with who made it and the query', async () => {
        await db.assistant.todoList.insertOne(list(1), [todo(11, 1), todo(12, 1)]);
        await changesBy({ by: 'jarvis', conversationId: 77 }, () => db.assistant.todoList.deleteOne(1));
        expect(await db.assistant.todo.findAll()).toEqual([]);
        const history = { changes: await changes() };
        const metas = history.changes.map((change) => (change.body as { meta?: Record<string, unknown> }).meta).filter((meta) => meta?.action !== 'ledger.collections');
        expect(metas).toEqual([
            { by: 'system', action: 'assistant.todoList.insertOne' },
            { by: 'jarvis', conversationId: 77, action: 'assistant.todoList.deleteOne' }
        ]);
        // The delete: the list and both its to-dos, in the one change.
        expect(history.changes.at(-1)!.blocks.filter((block) => block.doc === null)).toHaveLength(3);
    });
});

describe('auth.user', () => {
    it('inserts and finds the user, by id and by email in any case', async () => {
        expect(await db.auth.user.findAll()).toEqual([]);
        await db.auth.user.insertOne(user());
        expect(await db.auth.user.findOne(1)).toEqual(user());
        expect((await db.auth.user.findOneByEmail('ada@example.COM'))?._id).toBe(1);
        expect(await db.auth.user.findOne(2)).toBeNull();
        expect(await db.auth.user.findOneByEmail('other@example.com')).toBeNull();
    });

    it('has only one user', async () => {
        await db.auth.user.insertOne(user());
        await expect(db.auth.user.insertOne({ ...user(), _id: 2 })).rejects.toThrow(/user already/);
    });

    it('replaces everything but the id and the creation date', async () => {
        await db.auth.user.insertOne(user());
        expect(await db.auth.user.replaceOne({ ...user(), firstName: 'Grace', createdAt: new Date('2000-01-01') })).toBe(true);
        expect(await db.auth.user.findOne(1)).toMatchObject({ firstName: 'Grace', createdAt: new Date('2026-01-01T00:00:00Z') });
        expect(await db.auth.user.replaceOne({ ...user(), _id: 7 })).toBe(false);
    });

    it('sets the last login', async () => {
        await db.auth.user.insertOne(user());
        const at = new Date('2026-05-05T05:05:05Z');
        expect(await db.auth.user.updateLastLoginAt(1, at)).toBe(true);
        expect((await db.auth.user.findOne(1))?.lastLoginAt).toEqual(at);
        expect((await onDisk())['auth.user']![0]!.lastLoginAt).toBe('2026-05-05T05:05:05.000Z');
    });

    it('hands out copies', async () => {
        await db.auth.user.insertOne(user());
        const found = (await db.auth.user.findOne(1))!;
        found.firstName = 'Changed';
        found.createdAt.setFullYear(1999);
        expect(await db.auth.user.findOne(1)).toEqual(user());
    });
});

describe('auth.key', () => {
    it('inserts and finds keys, dates intact', async () => {
        await db.auth.key.insertOne(key(1));
        await db.auth.key.insertOne(key(2));
        expect(await db.auth.key.findAll()).toEqual([key(1), key(2)]);
    });
});

describe('auth.session', () => {
    it('finds the sessions that have not expired', async () => {
        await db.auth.session.insertOne(session(1));
        await db.auth.session.insertOne(session(2, new Date(Date.now() - 1000)));
        expect((await db.auth.session.findAll()).map((s) => s._id)).toEqual([1]);
    });

    it('deletes one, all but one, and the expired', async () => {
        for (const id of [1, 2, 3]) await db.auth.session.insertOne(session(id));
        await db.auth.session.insertOne(session(4, new Date(Date.now() - 1000)));
        expect(await db.auth.session.deleteExpired()).toBe(1);
        expect(await db.auth.session.deleteOne(2)).toBe(true);
        expect(await db.auth.session.deleteAllExcept(3)).toBe(1);
        expect((await onDisk())['auth.session']!.map((item) => item._id)).toEqual([3]);
    });

    it('survives a reopen', async () => {
        await db.auth.session.insertOne(session(1));
        await db.disconnect();
        db = await open();
        expect((await db.auth.session.findAll()).map((s) => s._id)).toEqual([1]);
    });
});

describe('ai.voiceChoice', () => {
    it('starts empty, is set, survives a reopen, and is not written when unchanged', async () => {
        expect(await db.ai.voiceChoice.get()).toEqual({ model: null, voice: null, speed: 1, stt: null });
        await db.ai.voiceChoice.set({ model: 'llama/Qwen3-TTS', voice: 'zoe', speed: 1.2, stt: 'audio/R2T2' });
        const before = text();
        await db.ai.voiceChoice.set({ model: 'llama/Qwen3-TTS', voice: 'zoe', speed: 1.2, stt: 'audio/R2T2' });
        expect(text()).toBe(before);
        const reopened = await reopen();
        expect(await reopened.ai.voiceChoice.get()).toEqual({ model: 'llama/Qwen3-TTS', voice: 'zoe', speed: 1.2, stt: 'audio/R2T2' });
    });
});

describe('ai.device', () => {
    it('adds, renames, notes when seen, deletes, hands out copies, and survives a reopen', async () => {
        const created = new Date('2026-12-04T10:00:00Z');
        await db.ai.device.insertOne({ _id: 1, kind: 'android', name: 'Pixel 6', tokenHash: 'ab', app: null, voiceTrained: false, createdAt: created, lastSeenAt: null });
        const copy = (await db.ai.device.findOne(1))!;
        copy.name = 'Changed';
        expect((await db.ai.device.findOne(1))!.name).toBe('Pixel 6');
        expect(await db.ai.device.updateName(1, 'Kitchen')).toBe(true);
        expect(await db.ai.device.updateSeen(1, new Date('2026-12-04T11:00:00Z'), '2.0.0')).toBe(true);
        expect(await db.ai.device.updateName(2, 'Nobody')).toBe(false);
        const reopened = await reopen();
        expect(await reopened.ai.device.findAll()).toEqual([
            { _id: 1, kind: 'android', name: 'Kitchen', tokenHash: 'ab', app: '2.0.0', voiceTrained: false, createdAt: created, lastSeenAt: new Date('2026-12-04T11:00:00Z') }
        ]);
        expect(await db.ai.device.deleteOne(1)).toBe(true);
        expect(await db.ai.device.deleteOne(1)).toBe(false);
        expect(await db.ai.device.findAll()).toEqual([]);
    });
});

describe('assistant.lastConversation', () => {
    it('starts null, is set, survives a reopen, and is not written when unchanged', async () => {
        expect(await db.assistant.lastConversation.get()).toBeNull();
        await db.assistant.lastConversation.set(42);
        const before = text();
        await db.assistant.lastConversation.set(42);
        expect(text()).toBe(before);
        const reopened = await reopen();
        expect(await reopened.assistant.lastConversation.get()).toBe(42);
        await db.assistant.lastConversation.set(null);
        expect(await db.assistant.lastConversation.get()).toBeNull();
    });
});

describe('plugins', () => {
    it('keeps each plugin’s values by key, hands out copies, and survives a reopen', async () => {
        expect(await db.plugins.get('web', 'usage')).toBeUndefined();
        await db.plugins.set('web', 'usage', [{ provider: 'tavily', searches: 2 }]);
        await db.plugins.set('browser', 'usage', 'other');
        const found = (await db.plugins.get('web', 'usage')) as { searches: number }[];
        found[0]!.searches = 99;
        await db.disconnect();
        db = await open();
        expect(await db.plugins.get('web', 'usage')).toEqual([{ provider: 'tavily', searches: 2 }]);
        expect(await db.plugins.get('browser', 'usage')).toBe('other');
        await db.plugins.set('web', 'usage', undefined);
        expect(await db.plugins.get('web', 'usage')).toBeUndefined();
    });

    it('is not written when a value doesn’t change', async () => {
        await db.plugins.set('web', 'usage', [1, 2]);
        const written = text();
        await db.plugins.set('web', 'usage', [1, 2]);
        expect(text()).toBe(written);
    });
});

describe('vault', () => {
    const account = () => ({
        id: 'gmail',
        name: 'Gmail',
        email: 'ada@example.com',
        fromName: null,
        user: null,
        provider: 'gmail' as const,
        servers: { imap: { host: 'imap.gmail.com', port: 993, security: 'tls' as const }, smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' as const }, caldav: null, carddav: null },
        uses: ['mail' as const],
        signIn: { type: 'password' as const, password: 'v1.a.b.c' },
        createdAt: new Date('2026-12-03T10:00:00Z'),
        updatedAt: new Date('2026-12-03T10:00:00Z'),
        usedAt: null,
        deletedAt: null,
        history: []
    });

    it('keeps the key and the accounts; adds, replaces, sets usedAt; hands out copies; survives a reopen', async () => {
        expect(await db.vault.key.get()).toBeNull();
        await db.vault.key.set({ wrapped: 'v1.k.e.y', passphrase: null, createdAt: new Date('2026-12-03T10:00:00Z') });
        await db.vault.account.insertOne(account());
        await expect(db.vault.account.insertOne(account())).rejects.toThrow(/already/);
        expect(await db.vault.account.replaceOne({ ...account(), uses: ['mail', 'calendar'] })).toBe(true);
        const found = (await db.vault.account.findAll())[0]!;
        found.email = 'changed';
        expect(await db.vault.account.updateUsedAt('gmail', new Date('2026-12-03T11:00:00Z'))).toBe(true);
        expect(await db.vault.account.updateUsedAt('nobody', new Date())).toBe(false);
        await db.disconnect();
        db = await open();
        expect(await db.vault.account.findAll()).toEqual([{ ...account(), uses: ['mail', 'calendar'], usedAt: new Date('2026-12-03T11:00:00Z') }]);
        expect(await db.vault.key.get()).toEqual({ wrapped: 'v1.k.e.y', passphrase: null, createdAt: new Date('2026-12-03T10:00:00Z') });
        expect(await db.vault.reset({ wrapped: 'v1.n.e.w', passphrase: null, createdAt: new Date('2026-12-03T12:00:00Z') })).toBe(1);
        expect(await db.vault.account.findOne('gmail')).toBeNull();
    });
});

describe('assistant.conversation', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 14, minute));
    const message = (id: number, role: 'user' | 'assistant', text: string, minute: number): ConversationMessage => ({ _id: id, role, text, createdAt: at(minute) });
    const conversation = (id: number, messages: ConversationMessage[] = [message(id + 1, 'user', 'Hello there', 0)]): Conversation => ({
        _id: id,
        title: '',
        pinned: false,
        createdAt: at(0),
        updatedAt: messages.at(-1)?.createdAt ?? at(0),
        messages
    });
    const blocks = async () => (await changes()).at(-1)!.blocks;

    it('keeps a conversation and each message as records, in one change, and reads it back', async () => {
        await db.assistant.conversation.insertOne(conversation(100, [message(101, 'user', 'Hello there', 0), message(102, 'assistant', 'Hi', 1)]));
        expect((await blocks()).map((block) => block.collection)).toEqual(['assistant.conversation', 'assistant.message', 'assistant.message']);
        expect(text()).toContain('"text":"Hello there"');

        const found = await db.assistant.conversation.findOne(100);
        expect(found?.messages[0]?.createdAt).toBeInstanceOf(Date);
        expect(found).toEqual(conversation(100, [message(101, 'user', 'Hello there', 0), message(102, 'assistant', 'Hi', 1)]));
        expect(await db.assistant.conversation.findOne(999)).toBeNull();
    });

    it('lists summaries: count, first user message as the preview, cut and on one line', async () => {
        const long = 'word '.repeat(60);
        await db.assistant.conversation.insertOne(conversation(100, [message(101, 'assistant', 'Hi', 0), message(102, 'user', `Line one\n\n${long}`, 1)]));
        const [summary] = await db.assistant.conversation.findAllSummaries();
        expect(summary).toMatchObject({ _id: 100, title: '', pinned: false, messageCount: 2 });
        expect(summary!.preview.startsWith('Line one word word')).toBe(true);
        expect(summary!.preview).toHaveLength(120);
        expect(summary!.preview.endsWith('…')).toBe(true);
    });

    it('appends messages, moves updatedAt to the last, and renames and pins', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        expect(await db.assistant.conversation.appendMessages(100, [message(102, 'user', 'More', 5), message(103, 'assistant', 'Sure', 6)])).toBe(true);
        expect(await db.assistant.conversation.update(100, { title: 'Chat', pinned: true })).toBe(true);
        const found = await db.assistant.conversation.findOne(100);
        expect(found?.messages.map((m) => m._id)).toEqual([101, 102, 103]);
        expect(found?.updatedAt).toEqual(at(6));
        expect(found).toMatchObject({ title: 'Chat', pinned: true });
        expect((await db.assistant.conversation.findAllSummaries())[0]).toMatchObject({ title: 'Chat', pinned: true, messageCount: 3, updatedAt: at(6) });
    });

    it('writes only the new message: not the conversation, nor the others', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await db.assistant.conversation.appendMessages(100, [message(102, 'assistant', 'Sure', 5)]);
        expect((await blocks()).map((block) => [block.collection, block.id])).toEqual([['assistant.message', 102]]);
        expect(await actions()).toEqual(['assistant.conversation.insertOne', 'assistant.conversation.appendMessages']);
        // A rename that changes nothing writes nothing.
        await db.assistant.conversation.update(100, { title: '' });
        expect(await actions()).toHaveLength(2);
    });

    it('keeps the order messages were added in, not their ids or times: a message said during a reply, saved after it', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await db.assistant.conversation.appendMessages(100, [message(300, 'assistant', 'Reply', 3)]);
        await db.assistant.conversation.appendMessages(100, [message(200, 'user', 'Said while it wrote', 2)]);
        const order = async () => (await db.assistant.conversation.findOne(100))?.messages.map((m) => m._id);
        expect(await order()).toEqual([101, 300, 200]);
        await reopen();
        expect(await order()).toEqual([101, 300, 200]);
        expect((await db.assistant.conversation.findAllSummaries())[0]).toMatchObject({ messageCount: 3, updatedAt: at(3) });
    });

    it('puts a reply written again in the place of the stopped one, in one change', async () => {
        await db.assistant.conversation.insertOne(conversation(100, [message(101, 'user', 'Hi', 0), message(102, 'assistant', 'Half', 1), message(103, 'user', 'Later', 2)]));
        expect(await db.assistant.conversation.replaceMessage(100, 102, message(104, 'assistant', 'Whole', 3))).toBe(true);
        expect((await blocks()).map((block) => [block.id, block.doc === null])).toEqual([
            [102, true],
            [104, false]
        ]);
        const found = await db.assistant.conversation.findOne(100);
        expect(found?.messages.map((m) => [m._id, m.text])).toEqual([
            [101, 'Hi'],
            [104, 'Whole'],
            [103, 'Later']
        ]);
        expect(found?.updatedAt).toEqual(at(3));
        expect((await db.assistant.conversation.findAllSummaries())[0]!.messageCount).toBe(3);
        // The same id, replaced in place.
        expect(await db.assistant.conversation.replaceMessage(100, 104, message(104, 'assistant', 'Again', 4))).toBe(true);
        expect((await db.assistant.conversation.findOne(100))?.messages[1]).toMatchObject({ _id: 104, text: 'Again' });
        // Another conversation's message, or none.
        await db.assistant.conversation.insertOne(conversation(200));
        expect(await db.assistant.conversation.replaceMessage(200, 103, message(105, 'assistant', 'x', 5))).toBe(false);
        expect(await db.assistant.conversation.replaceMessage(100, 999, message(106, 'assistant', 'x', 5))).toBe(false);
    });

    it('applies changes made at once to one conversation, losing none, each in its place', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await Promise.all(Array.from({ length: 10 }, (_, i) => db.assistant.conversation.appendMessages(100, [message(200 + i, 'user', `m${i}`, i + 1)])));
        expect((await db.assistant.conversation.findOne(100))?.messages.map((m) => m._id)).toEqual([101, ...Array.from({ length: 10 }, (_, i) => 200 + i)]);
        await reopen();
        await db.assistant.conversation.appendMessages(100, [message(300, 'user', 'last', 30)]);
        expect((await db.assistant.conversation.findOne(100))?.messages.at(-1)?._id).toBe(300);
    });

    it('answers false for a conversation that does not exist, and writes nothing', async () => {
        const before = text();
        expect(await db.assistant.conversation.update(5, { title: 'x' })).toBe(false);
        expect(await db.assistant.conversation.appendMessages(5, [message(6, 'user', 'x', 0)])).toBe(false);
        expect(await db.assistant.conversation.appendMessages(5, [])).toBe(false);
        expect(await db.assistant.conversation.deleteOne(5)).toBe(false);
        expect(text()).toBe(before);
    });

    it('refuses a taken id, and a change that would make it invalid', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await expect(db.assistant.conversation.insertOne(conversation(100))).rejects.toThrow(/already/);
        await expect(db.assistant.conversation.insertOne({ ...conversation(300), title: 'x'.repeat(121) })).rejects.toThrow();
        expect(await db.assistant.conversation.findOne(300)).toBeNull();
        // A stored message may be as long as a reply (REPLY_MAX); a typed one is held to MESSAGE_MAX by the route.
        await expect(db.assistant.conversation.appendMessages(100, [message(102, 'assistant', 'x'.repeat(200_001), 1)])).rejects.toThrow();
        expect((await db.assistant.conversation.findOne(100))?.messages).toHaveLength(1);
        // The count wasn't moved by the refused message.
        await db.assistant.conversation.appendMessages(100, [message(103, 'assistant', 'ok', 2)]);
        expect((await db.assistant.conversation.findAllSummaries())[0]!.messageCount).toBe(2);
        expect((await db.assistant.conversation.findOne(100))?.messages.map((m) => m._id)).toEqual([101, 103]);
    });

    it('hands out copies', async () => {
        const original = conversation(100);
        await db.assistant.conversation.insertOne(original);
        original.messages[0]!.text = 'changed outside';
        const found = await db.assistant.conversation.findOne(100);
        found!.title = 'changed too';
        found!.messages[0]!.text = 'and here';
        (await db.assistant.conversation.findAllSummaries())[0]!.title = 'and this';
        expect(await db.assistant.conversation.findOne(100)).toMatchObject({ title: '', messages: [{ text: 'Hello there' }] });
        expect((await db.assistant.conversation.findAllSummaries())[0]!.title).toBe('');
    });

    it('deletes a conversation with its messages, in one change', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await db.assistant.conversation.insertOne(conversation(200));
        expect(await db.assistant.conversation.deleteOne(100)).toBe(true);
        expect((await blocks()).map((block) => [block.collection, block.id, block.doc]).sort()).toEqual([
            ['assistant.conversation', 100, null],
            ['assistant.message', 101, null]
        ]);
        expect(await db.assistant.conversation.findOne(100)).toBeNull();
        expect((await db.assistant.conversation.findAllSummaries()).map((s) => s._id)).toEqual([200]);
        await reopen();
        expect((await db.assistant.conversation.findAllSummaries()).map((s) => s._id)).toEqual([200]);
    });

    it('rebuilds the summaries on a reopen', async () => {
        await db.assistant.conversation.insertOne(conversation(100, [message(101, 'assistant', 'Hi', 0), message(102, 'user', 'First from you', 1)]));
        await db.assistant.conversation.update(100, { title: 'Kept' });
        await reopen();
        expect(await db.assistant.conversation.findAllSummaries()).toEqual([
            { _id: 100, title: 'Kept', pinned: false, createdAt: at(0), updatedAt: at(1), messageCount: 2, preview: 'First from you' }
        ]);
    });
});

describe('assistant.transcript', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));
    const transcript = (id: number, extra: Partial<Transcript> = {}): Transcript => ({
        _id: id,
        kind: 'day',
        date: '2026-12-01',
        title: null,
        startedAt: at(0),
        endedAt: at(0),
        lines: 0,
        people: [],
        open: false,
        minutes: null,
        deletedAt: null,
        history: [{ at: at(0), action: 'created', by: 'jarvis' }],
        ...extra
    });
    const line = (n: number, minute: number): TranscriptRow => ({
        type: 'line',
        line: n,
        at: at(minute),
        speaker: { who: 'owner', person: null, score: null, sure: true },
        text: `Line ${n}`,
        recording: null,
        use: 'context'
    });
    const collections = async () => (await changes()).at(-1)!.blocks.map((block) => block.collection);

    it('keeps a transcript, its rows in order, and its counts with each line in one change', async () => {
        await db.assistant.transcript.insertOne(transcript(10));
        await db.assistant.transcript.append(10, line(1, 1), transcript(10, { lines: 1, endedAt: at(1) }));
        await db.assistant.transcript.append(10, { type: 'mark', at: at(2), mark: 'off' });
        await db.assistant.transcript.append(10, line(2, 3), transcript(10, { lines: 2, endedAt: at(3), people: [7] }));
        expect(await collections()).toEqual(['assistant.transcriptRow', 'assistant.transcriptTally']);
        await reopen();
        expect(await db.assistant.transcript.findOne(10)).toEqual(transcript(10, { lines: 2, endedAt: at(3), people: [7] }));
        expect(await db.assistant.transcript.rows(10)).toEqual({ rows: [line(1, 1), { type: 'mark', at: at(2), mark: 'off' }, line(2, 3)], bad: 0 });
        expect(await db.assistant.transcript.rows(99)).toEqual({ rows: [], bad: 0 });
    });

    it('lists every transcript oldest first, and writes only the parts a change changes', async () => {
        await db.assistant.transcript.insertOne(transcript(20));
        await db.assistant.transcript.insertOne(transcript(10, { kind: 'meeting', title: 'Plans', open: true }));
        expect((await db.assistant.transcript.findAll()).map((item) => item._id)).toEqual([10, 20]);
        expect(await db.assistant.transcript.replaceOne(transcript(20, { lines: 4 }))).toBe(true);
        expect(await collections()).toEqual(['assistant.transcriptTally']);
        expect(await db.assistant.transcript.replaceOne(transcript(10, { kind: 'meeting', title: 'Renamed', open: true }))).toBe(true);
        expect(await collections()).toEqual(['assistant.transcript']);
        expect(await db.assistant.transcript.replaceOne(transcript(99))).toBe(false);
        await expect(db.assistant.transcript.insertOne(transcript(10))).rejects.toThrow(/already/);
        expect(await db.assistant.transcript.findOne(10)).toMatchObject({ title: 'Renamed', lines: 0 });
    });

    it('refuses a row for a transcript that is not there', async () => {
        await expect(db.assistant.transcript.append(99, line(1, 1))).rejects.toThrow();
    });
});

describe('assistant.agent', () => {
    const agent = (id: number, extra: Partial<Agent> = {}): Agent => ({
        _id: id,
        name: `Agent ${id}`,
        icon: '',
        description: '',
        prompt: '',
        skills: [],
        builtIn: false,
        isDefault: false,
        createdAt: new Date('2026-01-04T00:00:00Z'),
        updatedAt: new Date('2026-01-04T00:00:00Z'),
        ...extra
    });

    it('adds, changes, moves the default, deletes, and keeps it all across a reopen', async () => {
        expect(await db.assistant.agent.findAll()).toEqual([]);
        expect(await db.assistant.sharedPrompt.get()).toBeNull();
        await db.assistant.agent.insertOne(agent(1, { isDefault: true, builtIn: true }));
        await db.assistant.agent.insertOne(agent(2, { model: 'llama/q' }));
        await db.assistant.agent.insertOne(agent(3));
        await expect(db.assistant.agent.insertOne(agent(3))).rejects.toThrow(/already/);

        expect(await db.assistant.agent.update(2, { name: 'Chef', model: null })).toBe(true);
        expect(await db.assistant.agent.update(3, { model: 'llama/r' })).toBe(true);
        expect(await db.assistant.agent.update(9, { name: 'x' })).toBe(false);
        expect(await db.assistant.agent.setDefault(2)).toBe(true);
        expect(await db.assistant.agent.setDefault(9)).toBe(false);
        expect(await db.assistant.agent.deleteOne(1)).toBe(true);
        expect(await db.assistant.agent.deleteOne(1)).toBe(false);
        await db.assistant.sharedPrompt.set('Be brief.');

        const reopened = await reopen();
        const agents = await reopened.assistant.agent.findAll();
        expect(agents.map((item) => [item._id, item.name, item.model, item.isDefault])).toEqual([
            [2, 'Chef', undefined, true],
            [3, 'Agent 3', 'llama/r', false]
        ]);
        expect('model' in agents[0]!).toBe(false);
        expect(agents[0]!.createdAt).toEqual(new Date('2026-01-04T00:00:00Z'));
        expect(await reopened.assistant.sharedPrompt.get()).toBe('Be brief.');
    });

    it('hands out copies, and refuses an invalid agent', async () => {
        await db.assistant.agent.insertOne(agent(1));
        (await db.assistant.agent.findAll())[0]!.name = 'changed';
        expect((await db.assistant.agent.findOne(1))!.name).toBe('Agent 1');
        await expect(db.assistant.agent.insertOne(agent(2, { name: '' }))).rejects.toThrow();
        expect(await db.assistant.agent.findOne(2)).toBeNull();
    });
});

describe('assistant.memory', () => {
    const at = new Date('2026-12-01T10:00:00Z');
    const memory = (id: number, extra: Partial<Memory> = {}): Memory => ({
        _id: id,
        text: 'My wife is Lisa.',
        kind: 'fact',
        topic: '',
        mode: 'recall',
        agents: [],
        until: null,
        enabled: true,
        source: { by: 'user' },
        deletedAt: null,
        createdAt: at,
        updatedAt: at,
        ...extra
    });

    it('keeps each change as a version, read back as its history with who made it, when and what it did', async () => {
        await changesBy({ by: 'jarvis', conversationId: 5 }, () => db.assistant.memory.insertOne(memory(1)));
        await changesBy({ by: 'owner' }, () => db.assistant.memory.replaceOne(memory(1, { text: 'My wife is Liza.' })));
        const deletedAt = new Date('2026-12-02T10:00:00Z');
        expect(await changesBy({ by: 'owner' }, () => db.assistant.memory.setDeleted(1, deletedAt))).toBe(true);
        expect(await db.assistant.memory.findOne(1)).toMatchObject({ deletedAt, updatedAt: deletedAt });
        await changesBy({ by: 'owner' }, () => db.assistant.memory.restoreOne(memory(1, { text: 'My wife is Liza.' })));
        expect(await db.assistant.memory.setDeleted(9, deletedAt)).toBe(false);

        const history = await (await reopen()).assistant.memory.history(1);
        expect(history.map((entry) => [entry.version, entry.action, entry.by, entry.text, entry.deleted])).toEqual([
            [1, 'created', 'jarvis', 'My wife is Lisa.', false],
            [2, 'changed', 'user', 'My wife is Liza.', false],
            [3, 'deleted', 'user', 'My wife is Liza.', true],
            [4, 'restored', 'user', 'My wife is Liza.', false]
        ]);
        expect(history[0]!.conversationId).toBe(5);
        expect(history[1]!.conversationId).toBeUndefined();
        expect(history.every((entry) => entry.at instanceof Date)).toBe(true);
        expect('history' in (await db.assistant.memory.findOne(1))!).toBe(false);
        expect(await db.assistant.memory.history(9)).toEqual([]);
        // Ordinary changes, one record each, named by the query: undo will take them back like any other.
        expect((await actions()).filter((action) => action?.startsWith('assistant.memory.'))).toEqual([
            'assistant.memory.insertOne',
            'assistant.memory.replaceOne',
            'assistant.memory.setDeleted',
            'assistant.memory.restoreOne'
        ]);
    });

    it('a deleted agent is taken off its memories in the same change, a new version of each', async () => {
        await db.assistant.agent.insertOne({ _id: 3, name: 'A', icon: '', description: '', prompt: '', skills: [], builtIn: false, isDefault: false, createdAt: at, updatedAt: at });
        await db.assistant.memory.insertOne(memory(1, { agents: [3] }));
        await changesBy({ by: 'owner' }, () => db.assistant.agent.deleteOne(3));
        expect(await db.assistant.memory.findOne(1)).toMatchObject({ agents: [], enabled: false });
        expect((await db.assistant.memory.history(1)).map((entry) => [entry.action, entry.by, entry.enabled])).toEqual([
            ['created', 'user', true],
            ['changed', 'user', false]
        ]);
        const last = (await changes()).at(-1)!;
        expect(last.blocks.map((block) => block.collection)).toEqual(['assistant.agent', 'assistant.memory']);
    });
});

describe('ai.engine', () => {
    it('records a run per engine, replaces it, forgets it, and keeps it across a reopen', async () => {
        const startedAt = new Date('2026-11-30T12:00:00Z');
        await db.ai.engine.upsertOne({ id: 'basalt', pid: 100, startTime: '42', spec: 'a', startedAt });
        await db.ai.engine.upsertOne({ id: 'llama', pid: 200, startTime: null, spec: 'b', startedAt });
        await db.ai.engine.upsertOne({ id: 'basalt', pid: 300, startTime: '43', spec: 'c', startedAt });
        const reopened = await reopen();
        expect(await reopened.ai.engine.findAll()).toEqual([
            { id: 'basalt', pid: 300, startTime: '43', spec: 'c', startedAt },
            { id: 'llama', pid: 200, startTime: null, spec: 'b', startedAt }
        ]);
        expect(await db.ai.engine.deleteOne('llama')).toBe(true);
        expect(await db.ai.engine.deleteOne('llama')).toBe(false);
        expect((await db.ai.engine.findAll()).map((run) => run.id)).toEqual(['basalt']);
    });
});

describe('app.reading', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 14, minute));
    const reading = (id: number, text = 'First line.\nSecond line.'): ReadingRecord => ({ _id: id, title: '', text, createdAt: at(0), updatedAt: at(0) });

    it('keeps each text as a record, lists summaries, and survives a reopen', async () => {
        await db.app.reading.insertOne(reading(100, `Start  of\n\nthe text ${'word '.repeat(60)}`));
        const [summary] = await db.app.reading.findAllSummaries();
        expect(summary).toMatchObject({ _id: 100, title: '', updatedAt: at(0) });
        expect(summary!.preview.startsWith('Start of the text word')).toBe(true);
        expect(summary!.preview).toHaveLength(120);
        await reopen();
        expect(await db.app.reading.findAllSummaries()).toEqual([summary]);
        expect(await db.app.reading.findOne(100)).toEqual(reading(100, `Start  of\n\nthe text ${'word '.repeat(60)}`));
    });

    it('changes only the fields given, writes nothing for no change, and answers false for a missing text', async () => {
        await db.app.reading.insertOne(reading(100));
        const before = text();
        expect(await db.app.reading.update(100, { title: undefined })).toBe(true);
        expect(text()).toBe(before);
        expect(await db.app.reading.update(100, { title: 'Named', pinned: true })).toBe(true);
        expect(await db.app.reading.findOne(100)).toMatchObject({ title: 'Named', pinned: true, text: 'First line.\nSecond line.' });
        expect((await db.app.reading.findAllSummaries())[0]).toMatchObject({ title: 'Named', pinned: true });
        expect(await db.app.reading.update(5, { title: 'x' })).toBe(false);
        expect(await db.app.reading.deleteOne(100)).toBe(true);
        expect(await db.app.reading.findAllSummaries()).toEqual([]);
        expect(await db.app.reading.deleteOne(100)).toBe(false);
    });

    it('refuses a taken id, and an invalid change', async () => {
        await db.app.reading.insertOne(reading(100));
        await expect(db.app.reading.insertOne(reading(100))).rejects.toThrow(/already/);
        await expect(db.app.reading.update(100, { title: 'x'.repeat(121) })).rejects.toThrow();
        expect((await db.app.reading.findOne(100))?.title).toBe('');
    });
});
