import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonDB } from '../src/db/index.ts';
import { createLogger } from '../src/utility/index.ts';
import type { Agent, Conversation, ConversationMessage, CryptoKey, Reading, Session, User } from '../src/types/index.ts';

let dir: string;
let file: string;
let db: JsonDB;

const open = async () => {
    const opened = new JsonDB(file, createLogger({ console: false }));
    await opened.connect();
    return opened;
};

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-db-'));
    file = path.join(dir, 'db.json');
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
const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('the file', () => {
    it('is created, with nothing in it, when there is none', () => {
        expect(onDisk()).toEqual({
            version: 1,
            user: null,
            keys: [],
            sessions: [],
            ai: { engines: [], presets: [], audioPresets: [], voiceChoice: { model: null, voice: null, speed: 1, stt: null }, voiceClips: [], people: [], devices: [] },
            assistant: {
                agents: [],
                sharedPrompt: null,
                skills: [],
                toolStates: [],
                toolEffects: { read: true, write: true, destructive: true, external: true },
                toolProvidersOff: [],
                notifications: [],
                schedules: [],
                todoLists: [],
                todos: [],
                memories: [],
                scribe: { offUntil: null },
                scripts: [],
                scriptRuns: [],
                scriptRules: [],
                scriptFolders: [],
                lastConversation: null
            },
            modules: {},
            vault: { key: null, accounts: [], apiKeys: [] }
        });
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    });

    it('reads a file from before sessions were kept', async () => {
        await db.disconnect();
        fs.writeFileSync(file, JSON.stringify({ version: 1, user: null, keys: [] }));
        db = await open();
        expect(await db.auth.session.findAll()).toEqual([]);
    });

    it('moves the templates of a file from before they went into the instructions, and writes it', async () => {
        await db.disconnect();
        const at = '2026-01-01T00:00:00.000Z';
        const skill = { _id: 1, name: 'Shopping', icon: '', description: '', tools: [], alwaysLoad: false, createdAt: at, updatedAt: at };
        const skills = [
            { ...skill, instructions: 'Keep the list.\n', templates: [{ name: 'list.md', content: '# List\n```\ncode\n```\n' }] },
            { ...skill, _id: 2, name: 'Empty', instructions: '', templates: [{ name: 'a', content: 'b' }] },
            { ...skill, _id: 3, name: 'None', instructions: 'As is.' }
        ];
        fs.writeFileSync(file, JSON.stringify({ version: 1, user: null, keys: [], assistant: { agents: [], sharedPrompt: null, skills } }));
        db = await open();
        const found = await db.assistant.skill.findAll();
        expect(found.map((item) => item.instructions)).toEqual(['Keep the list.\n\nTemplate "list.md":\n````\n# List\n```\ncode\n```\n````', 'Template "a":\n```\nb\n```', 'As is.']);
        expect(found.every((item) => !('templates' in item))).toBe(true);
        expect(fs.readFileSync(file, 'utf8')).not.toContain('templates');
    });

    it('is left alone when it is damaged or not valid', async () => {
        await db.disconnect();
        for (const text of ['{ not json', JSON.stringify({ version: 2, user: null, keys: [] })]) {
            fs.writeFileSync(file, text);
            await expect(new JsonDB(file, createLogger({ console: false })).connect()).rejects.toThrow(/not valid/);
            expect(fs.readFileSync(file, 'utf8')).toBe(text);
        }
        fs.writeFileSync(file, JSON.stringify({ version: 1, user: null, keys: [] }));
        db = await open();
    });

    it('is written whole and in order when changed at once, with no temporary file left', async () => {
        await Promise.all(Array.from({ length: 20 }, (_, i) => db.auth.key.insertOne(key(i + 1))));
        expect(onDisk().keys.map((k: { _id: number }) => k._id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
        expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    });

    it('stores dates as ISO strings and restores them as Dates', async () => {
        await db.auth.user.insertOne(user());
        await db.auth.session.insertOne(session(1, new Date('2099-01-01T00:00:00Z')));
        expect(onDisk().user.createdAt).toBe('2026-01-01T00:00:00.000Z');
        expect(onDisk().sessions[0].expireAt).toBe('2099-01-01T00:00:00.000Z');
        await db.disconnect();
        db = await open();
        const restored = (await db.auth.user.findOne(1))!;
        expect(restored.createdAt).toBeInstanceOf(Date);
        expect(restored).toEqual(user());
        expect((await db.auth.session.findAll())[0]!.expireAt).toEqual(new Date('2099-01-01T00:00:00Z'));
    });

    it('refuses a file with a bad date, and leaves it', async () => {
        await db.disconnect();
        const text = JSON.stringify({ version: 1, user: null, keys: [{ _id: 1, algorithm: 'RS256', publicKey: 'p', privateKey: 'k', createdAt: 'yesterday' }] });
        fs.writeFileSync(file, text);
        await expect(new JsonDB(file, createLogger({ console: false })).connect()).rejects.toThrow(/not valid/);
        expect(fs.readFileSync(file, 'utf8')).toBe(text);
        fs.writeFileSync(file, JSON.stringify({ version: 1, user: null, keys: [] }));
        db = await open();
    });

    it('refuses a change that would make the data invalid, and changes nothing', async () => {
        const before = fs.readFileSync(file, 'utf8');
        await expect(db.auth.user.insertOne({ ...user(), email: '' })).rejects.toThrow();
        await expect(db.auth.key.insertOne({ ...key(1), createdAt: new Date('not a date') })).rejects.toThrow();
        expect(await db.auth.user.findAll()).toEqual([]);
        expect(await db.auth.key.findAll()).toEqual([]);
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
    });

    it('is not written by a query that changes nothing', async () => {
        await db.auth.session.insertOne(session(1));
        const before = fs.statSync(file).mtimeMs;
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(await db.auth.session.deleteOne(999)).toBe(false);
        expect(await db.auth.session.deleteExpired()).toBe(0);
        expect(await db.auth.session.deleteAllExcept(1)).toBe(0);
        expect(await db.auth.user.updateLastLoginAt(5, new Date())).toBe(false);
        expect(fs.statSync(file).mtimeMs).toBe(before);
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
        expect(onDisk().user.lastLoginAt).toBe('2026-05-05T05:05:05.000Z');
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
        expect(onDisk().sessions.map((s: { _id: number }) => s._id)).toEqual([3]);
    });

    it('survives a reopen', async () => {
        await db.auth.session.insertOne(session(1));
        await db.disconnect();
        db = await open();
        expect((await db.auth.session.findAll()).map((s) => s._id)).toEqual([1]);
    });
});

describe('ai.voiceChoice', () => {
    it('reads a choice saved before the speed and stt existed as speed 1 and no stt', async () => {
        await db.ai.voiceChoice.set({ model: null, voice: 'zoe', speed: 1, stt: null });
        await db.disconnect();
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        data.ai.voiceChoice = { model: null, voice: 'zoe' };
        fs.writeFileSync(file, JSON.stringify(data));
        const reopened = await open();
        expect(await reopened.ai.voiceChoice.get()).toEqual({ model: null, voice: 'zoe', speed: 1, stt: null });
        await reopened.disconnect();
        db = await open();
    });

    it('starts empty, is set, survives a reopen, and is not written when unchanged', async () => {
        expect(await db.ai.voiceChoice.get()).toEqual({ model: null, voice: null, speed: 1, stt: null });
        await db.ai.voiceChoice.set({ model: 'llama/Qwen3-TTS', voice: 'zoe', speed: 1.2, stt: 'audio/R2T2' });
        const before = fs.statSync(file).mtimeMs;
        await new Promise((resolve) => setTimeout(resolve, 20));
        await db.ai.voiceChoice.set({ model: 'llama/Qwen3-TTS', voice: 'zoe', speed: 1.2, stt: 'audio/R2T2' });
        expect(fs.statSync(file).mtimeMs).toBe(before);
        const reopened = await open();
        expect(await reopened.ai.voiceChoice.get()).toEqual({ model: 'llama/Qwen3-TTS', voice: 'zoe', speed: 1.2, stt: 'audio/R2T2' });
        await reopened.disconnect();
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
        const reopened = await open();
        expect(await reopened.ai.device.findAll()).toEqual([
            { _id: 1, kind: 'android', name: 'Kitchen', tokenHash: 'ab', app: '2.0.0', voiceTrained: false, createdAt: created, lastSeenAt: new Date('2026-12-04T11:00:00Z') }
        ]);
        await reopened.disconnect();
        expect(await db.ai.device.deleteOne(1)).toBe(true);
        expect(await db.ai.device.deleteOne(1)).toBe(false);
        expect(await db.ai.device.findAll()).toEqual([]);
    });
});

describe('assistant.lastConversation', () => {
    it('starts null (a file from before it too), is set, survives a reopen, and is not written when unchanged', async () => {
        expect(await db.assistant.lastConversation.get()).toBeNull();
        await db.assistant.lastConversation.set(42);
        const before = fs.statSync(file).mtimeMs;
        await new Promise((resolve) => setTimeout(resolve, 20));
        await db.assistant.lastConversation.set(42);
        expect(fs.statSync(file).mtimeMs).toBe(before);
        const reopened = await open();
        expect(await reopened.assistant.lastConversation.get()).toBe(42);
        await reopened.disconnect();

        await db.disconnect();
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        delete data.assistant.lastConversation;
        fs.writeFileSync(file, JSON.stringify(data));
        db = await open();
        expect(await db.assistant.lastConversation.get()).toBeNull();
    });
});

describe('modules', () => {
    it('keeps each module’s values by key, hands out copies, and survives a reopen', async () => {
        expect(await db.modules.get('web', 'usage')).toBeUndefined();
        await db.modules.set('web', 'usage', [{ provider: 'tavily', searches: 2 }]);
        await db.modules.set('browser', 'usage', 'other');
        const found = (await db.modules.get('web', 'usage')) as { searches: number }[];
        found[0]!.searches = 99;
        await db.disconnect();
        db = await open();
        expect(await db.modules.get('web', 'usage')).toEqual([{ provider: 'tavily', searches: 2 }]);
        expect(await db.modules.get('browser', 'usage')).toBe('other');
        await db.modules.set('web', 'usage', undefined);
        expect(await db.modules.get('web', 'usage')).toBeUndefined();
    });

    it('is not written when a value doesn’t change', async () => {
        await db.modules.set('web', 'usage', [1, 2]);
        const written = fs.statSync(file).mtimeMs;
        await new Promise((resolve) => setTimeout(resolve, 20));
        await db.modules.set('web', 'usage', [1, 2]);
        expect(fs.statSync(file).mtimeMs).toBe(written);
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

    it('reads the connected accounts from before it, and removes them once moved', async () => {
        const legacy = {
            id: 'ada-example-com',
            provider: 'google',
            email: 'ada@example.com',
            scopes: ['mail'],
            refreshToken: 'v1.a.b.c',
            connectedAt: '2026-12-03T10:00:00.000Z',
            usedAt: null,
            error: null
        };
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        await db.disconnect();
        fs.writeFileSync(file, JSON.stringify({ ...raw, accounts: { accounts: [legacy] } }));
        db = await open();
        expect(await db.vault.legacy.findAll()).toEqual([{ ...legacy, connectedAt: new Date(legacy.connectedAt) }]);
        await db.vault.legacy.deleteAll();
        await db.disconnect();
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).accounts).toBeUndefined();
        db = await open();
        expect(await db.vault.legacy.findAll()).toEqual([]);
    });
});

describe('assistant.conversation', () => {
    const conversationDir = () => path.join(dir, 'conversations');
    const conversationFile = (id: number) => path.join(conversationDir(), `${id}.json`);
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

    it('keeps each conversation in its own file, dates as ISO strings, and reads it back', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        const stored = JSON.parse(fs.readFileSync(conversationFile(100), 'utf8'));
        expect(stored.messages[0].createdAt).toBe('2026-11-30T14:00:00.000Z');
        expect((fs.statSync(conversationFile(100)).mode & 0o777).toString(8)).toBe('600');
        expect(onDisk()).not.toHaveProperty('conversations');

        const found = await db.assistant.conversation.findOne(100);
        expect(found?.messages[0]?.createdAt).toBeInstanceOf(Date);
        expect(found).toEqual(conversation(100));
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

    it('applies two changes made at once to one conversation, losing neither', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await Promise.all(Array.from({ length: 10 }, (_, i) => db.assistant.conversation.appendMessages(100, [message(200 + i, 'user', `m${i}`, i + 1)])));
        const found = await db.assistant.conversation.findOne(100);
        expect(found?.messages.map((m) => m._id)).toEqual([101, ...Array.from({ length: 10 }, (_, i) => 200 + i)]);
        expect(fs.existsSync(`${conversationFile(100)}.tmp`)).toBe(false);
    });

    it('answers false for a conversation that does not exist, and writes nothing', async () => {
        expect(await db.assistant.conversation.update(5, { title: 'x' })).toBe(false);
        expect(await db.assistant.conversation.appendMessages(5, [message(6, 'user', 'x', 0)])).toBe(false);
        expect(await db.assistant.conversation.deleteOne(5)).toBe(false);
        expect(fs.existsSync(conversationDir())).toBe(false);
    });

    it('refuses a taken id, and a change that would make it invalid', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await expect(db.assistant.conversation.insertOne(conversation(100))).rejects.toThrow(/already/);
        await expect(db.assistant.conversation.insertOne({ ...conversation(300), title: 'x'.repeat(121) })).rejects.toThrow();
        expect(fs.existsSync(conversationFile(300))).toBe(false);
        // A stored message may be as long as a reply (REPLY_MAX); a typed one is held to MESSAGE_MAX by the route.
        await expect(db.assistant.conversation.appendMessages(100, [message(102, 'assistant', 'x'.repeat(200_001), 1)])).rejects.toThrow();
        expect((await db.assistant.conversation.findOne(100))?.messages).toHaveLength(1);
    });

    it('hands out copies', async () => {
        const original = conversation(100);
        await db.assistant.conversation.insertOne(original);
        original.messages[0]!.text = 'changed outside';
        const found = await db.assistant.conversation.findOne(100);
        found!.title = 'changed too';
        (await db.assistant.conversation.findAllSummaries())[0]!.title = 'and this';
        expect(await db.assistant.conversation.findOne(100)).toMatchObject({ title: '', messages: [{ text: 'Hello there' }] });
        expect((await db.assistant.conversation.findAllSummaries())[0]!.title).toBe('');
    });

    it('deletes a conversation with its file', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await db.assistant.conversation.insertOne(conversation(200));
        expect(await db.assistant.conversation.deleteOne(100)).toBe(true);
        expect(fs.existsSync(conversationFile(100))).toBe(false);
        expect(await db.assistant.conversation.findOne(100)).toBeNull();
        expect((await db.assistant.conversation.findAllSummaries()).map((s) => s._id)).toEqual([200]);
    });

    it('rebuilds the summaries on a reopen', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await db.assistant.conversation.update(100, { title: 'Kept' });
        await db.disconnect();
        db = await open();
        expect(await db.assistant.conversation.findAllSummaries()).toEqual([expect.objectContaining({ _id: 100, title: 'Kept', messageCount: 1 })]);
    });

    it('leaves out a damaged or mismatched file, leaves it as it is, and still starts', async () => {
        await db.assistant.conversation.insertOne(conversation(100));
        await db.disconnect();
        fs.writeFileSync(conversationFile(200), '{ not json');
        fs.writeFileSync(conversationFile(300), JSON.stringify({ _id: 300, title: '' }));
        fs.writeFileSync(conversationFile(400), fs.readFileSync(conversationFile(100)));
        fs.writeFileSync(path.join(conversationDir(), 'notes.txt'), 'ignored');
        fs.writeFileSync(`${conversationFile(500)}.tmp`, 'ignored');
        db = await open();
        expect((await db.assistant.conversation.findAllSummaries()).map((s) => s._id)).toEqual([100]);
        expect(await db.assistant.conversation.update(200, { title: 'x' })).toBe(false);
        expect(fs.readFileSync(conversationFile(200), 'utf8')).toBe('{ not json');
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

        const reopened = await open();
        const agents = await reopened.assistant.agent.findAll();
        expect(agents.map((item) => [item._id, item.name, item.model, item.isDefault])).toEqual([
            [2, 'Chef', undefined, true],
            [3, 'Agent 3', 'llama/r', false]
        ]);
        expect('model' in agents[0]!).toBe(false);
        expect(agents[0]!.createdAt).toEqual(new Date('2026-01-04T00:00:00Z'));
        expect(await reopened.assistant.sharedPrompt.get()).toBe('Be brief.');
        await reopened.disconnect();
    });

    it('hands out copies, and refuses an invalid agent', async () => {
        await db.assistant.agent.insertOne(agent(1));
        (await db.assistant.agent.findAll())[0]!.name = 'changed';
        expect((await db.assistant.agent.findOne(1))!.name).toBe('Agent 1');
        await expect(db.assistant.agent.insertOne(agent(2, { name: '' }))).rejects.toThrow();
        expect(await db.assistant.agent.findOne(2)).toBeNull();
    });
});

describe('ai.engine', () => {
    it('records a run per engine, replaces it, forgets it, and keeps it across a reopen', async () => {
        const startedAt = new Date('2026-11-30T12:00:00Z');
        await db.ai.engine.upsertOne({ id: 'basalt', pid: 100, startTime: '42', spec: 'a', startedAt });
        await db.ai.engine.upsertOne({ id: 'llama', pid: 200, startTime: null, spec: 'b', startedAt });
        await db.ai.engine.upsertOne({ id: 'basalt', pid: 300, startTime: '43', spec: 'c', startedAt });
        const reopened = await open();
        expect(await reopened.ai.engine.findAll()).toEqual([
            { id: 'llama', pid: 200, startTime: null, spec: 'b', startedAt },
            { id: 'basalt', pid: 300, startTime: '43', spec: 'c', startedAt }
        ]);
        expect(await db.ai.engine.deleteOne('llama')).toBe(true);
        expect(await db.ai.engine.deleteOne('llama')).toBe(false);
        expect((await db.ai.engine.findAll()).map((run) => run.id)).toEqual(['basalt']);
        await reopened.disconnect();
    });
});

describe('app.reading', () => {
    const readingFile = (id: number) => path.join(dir, 'readings', `${id}.json`);
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 14, minute));
    const reading = (id: number, text = 'First line.\nSecond line.'): Reading => ({ _id: id, title: '', text, sentence: 0, createdAt: at(0), updatedAt: at(0) });

    it('keeps each text in its own file, lists summaries, and survives a reopen', async () => {
        await db.app.reading.insertOne(reading(100, `Start  of\n\nthe text ${'word '.repeat(60)}`));
        expect((fs.statSync(readingFile(100)).mode & 0o777).toString(8)).toBe('600');
        const [summary] = await db.app.reading.findAllSummaries();
        expect(summary).toMatchObject({ _id: 100, title: '', updatedAt: at(0) });
        expect(summary!.preview.startsWith('Start of the text word')).toBe(true);
        expect(summary!.preview).toHaveLength(120);
        await db.disconnect();
        db = await open();
        expect(await db.app.reading.findOne(100)).toEqual(reading(100, `Start  of\n\nthe text ${'word '.repeat(60)}`));
    });

    it('changes only the fields given, and answers false for a missing text', async () => {
        await db.app.reading.insertOne(reading(100));
        expect(await db.app.reading.update(100, { sentence: 3, title: undefined })).toBe(true);
        expect(await db.app.reading.findOne(100)).toMatchObject({ sentence: 3, title: '', text: 'First line.\nSecond line.' });
        expect(await db.app.reading.update(5, { sentence: 1 })).toBe(false);
        expect(await db.app.reading.deleteOne(100)).toBe(true);
        expect(fs.existsSync(readingFile(100))).toBe(false);
        expect(await db.app.reading.deleteOne(100)).toBe(false);
    });

    it('refuses a taken id, and an invalid change', async () => {
        await db.app.reading.insertOne(reading(100));
        await expect(db.app.reading.insertOne(reading(100))).rejects.toThrow(/already/);
        await expect(db.app.reading.update(100, { sentence: -1 })).rejects.toThrow();
        expect((await db.app.reading.findOne(100))?.sentence).toBe(0);
    });
});
