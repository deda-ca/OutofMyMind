import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonDB } from '../src/db/index.ts';
import { createLogger } from '../src/utility/index.ts';
import type { CryptoKey, Session, User } from '../src/types/index.ts';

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

const user = (): User => ({ _id: 1, email: 'Ada@Example.com', firstName: 'Ada', lastName: 'L', passwordSalt: 's', passwordHash: 'h', createdAt: new Date('2026-01-01T00:00:00Z'), passwordChangedAt: new Date('2026-01-01T00:00:00Z'), lastLoginAt: null });
const key = (id: number): CryptoKey => ({ _id: id, algorithm: 'RS256', publicKey: 'pub', privateKey: 'priv', createdAt: new Date('2026-01-02T00:00:00Z') });
const session = (id: number, expireAt = new Date(Date.now() + 60_000)): Session => ({ _id: id, _userId: 1, hashId: `hash${id}`, ipAddress: '::1', userAgent: 'ua', createdAt: new Date('2026-01-03T00:00:00Z'), expireAt });
const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('the file', () => {
    it('is created, with nothing in it, when there is none', () => {
        expect(onDisk()).toEqual({ version: 1, user: null, keys: [], sessions: [] });
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    });

    it('reads a file from before sessions were kept', async () => {
        await db.disconnect();
        fs.writeFileSync(file, JSON.stringify({ version: 1, user: null, keys: [] }));
        db = await open();
        expect(await db.auth.session.findAll()).toEqual([]);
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
