import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { LedgerDB } from '@jarvis/ledger-db';
import { ledgerFile, startTestServer, storedRecords, type TestServer } from './helpers.ts';
import { COLLECTIONS, Sessions } from '../src/db/collections.ts';
import { MAX_SESSIONS } from '../src/models/auth-sessions.ts';
import { buildConfig } from '../src/config.ts';
import { Server } from '../src/server.ts';
import { AuthSessions } from '../src/models/auth-sessions.ts';

let t: TestServer;
afterEach(async () => {
    await t?.close();
});

const json = { 'Content-Type': 'application/json' };

/** Signs in and returns the session cookie (`NAME=value`), as a browser would send it back. `from`: the address a proxy forwards. */
async function signIn(password = t.password, email = t.email, from?: string): Promise<{ res: Response; cookie: string }> {
    const headers = from ? { ...json, 'X-Forwarded-For': from } : json;
    const res = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers, body: JSON.stringify({ email, password }) });
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    return { res, cookie };
}

/** An access token for the session. */
async function token(cookie: string): Promise<string> {
    const res = await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } });
    return ((await res.json()) as { jwt: string }).jwt;
}

describe('the user', () => {
    it('is created from the config, with the password in .admin-password and a hash in the database', async () => {
        t = await startTestServer();
        expect(t.password.length).toBeGreaterThanOrEqual(20);
        expect(fs.statSync(path.join(t.dir, 'system', 'secrets', '.admin-password')).mode & 0o777).toBe(0o600);
        const db = await storedRecords(t.dir);
        expect(db['auth.user']).toEqual([expect.objectContaining({ email: t.email, firstName: 'Ada', lastName: 'Lovelace' })]);
        expect(fs.readFileSync(ledgerFile(t.dir), 'utf8')).not.toContain(t.password);
        expect(db['auth.key']).toHaveLength(1);
        expect(fs.statSync(ledgerFile(t.dir)).mode & 0o777).toBe(0o600);
    });
});

describe('sign-in', () => {
    it('signs in with the right password and sets an HttpOnly cookie', async () => {
        t = await startTestServer();
        const { res, cookie } = await signIn();
        expect(res.status).toBe(200);
        expect(((await res.json()) as { profile: { email: string } }).profile.email).toBe(t.email);
        expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/i);
        expect(cookie).toMatch(/^JARVIS_SID=/);
    });

    it('gives a wrong password and a wrong email the same answer', async () => {
        t = await startTestServer();
        const wrongPassword = await signIn('not the password');
        const wrongEmail = await signIn(t.password, 'someone@example.com');
        for (const { res } of [wrongPassword, wrongEmail]) {
            expect(res.status).toBe(401);
            expect(await res.json()).toMatchObject({ key: 'api.auth.invalidCredentials' });
        }
    });

    it('locks after too many wrong passwords, even for the right one', async () => {
        t = await startTestServer({ auth: { user: { email: 'admin@example.com' }, password: { maxTries: 3 } } });
        await signIn('bad');
        await signIn('bad');
        const third = await signIn('bad');
        expect(third.res.status).toBe(429);
        expect((await signIn()).res.status).toBe(429);
    });
});

describe('the lock, behind a proxy (trustProxy: 1)', () => {
    const behindProxy = (password: Record<string, unknown>) => startTestServer({ trustProxy: 1, auth: { user: { email: 'admin@example.com' }, password } });

    it('locks the address that sent the wrong passwords; another still signs in, and a session keeps working', async () => {
        t = await behindProxy({ maxTries: 2 });
        const { cookie } = await signIn(t.password, t.email, '198.51.100.7');
        await signIn('bad', t.email, '203.0.113.1');
        const second = await signIn('bad', t.email, '203.0.113.1');
        expect(second.res.status).toBe(429);
        expect(await second.res.json()).toMatchObject({ key: 'api.auth.accountLocked' });
        // The right password from the locked address isn't even checked.
        expect((await signIn(t.password, t.email, '203.0.113.1')).res.status).toBe(429);
        // Another address signs in, and a session already signed in still gets its tokens.
        expect((await signIn(t.password, t.email, '203.0.113.2')).res.status).toBe(200);
        expect((await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).status).toBe(200);
    });

    it('locks every address after maxTriesAll wrong passwords from all of them', async () => {
        t = await behindProxy({ maxTries: 3, maxTriesAll: 4 });
        for (const from of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) expect((await signIn('bad', t.email, from)).res.status).toBe(401);
        expect((await signIn('bad', t.email, '203.0.113.4')).res.status).toBe(429);
        expect((await signIn(t.password, t.email, '203.0.113.5')).res.status).toBe(429);
    });

    it('counts a wrong current password on PUT /auth/password toward the address', async () => {
        t = await behindProxy({ maxTries: 2 });
        const jwt = await token((await signIn(t.password, t.email, '203.0.113.1')).cookie);
        const change = () =>
            fetch(`${t.url}/auth/password`, {
                method: 'PUT',
                headers: { ...json, Authorization: `Bearer ${jwt}`, 'X-Forwarded-For': '203.0.113.1' },
                body: JSON.stringify({ currentPassword: 'wrong', newPassword: 'a brand new password' })
            });
        expect((await change()).status).toBe(403);
        expect((await change()).status).toBe(429);
        expect((await signIn(t.password, t.email, '203.0.113.1')).res.status).toBe(429);
        expect((await signIn(t.password, t.email, '203.0.113.2')).res.status).toBe(200);
    });

    it('lets the address sign in again once lockTimeout has passed', async () => {
        t = await behindProxy({ maxTries: 2, lockTimeout: '15min' });
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            await signIn('bad', t.email, '203.0.113.1');
            expect((await signIn('bad', t.email, '203.0.113.1')).res.status).toBe(429);
            vi.setSystemTime(Date.now() + 15 * 60_000 - 1000);
            expect((await signIn(t.password, t.email, '203.0.113.1')).res.status).toBe(429);
            vi.setSystemTime(Date.now() + 1000);
            expect((await signIn(t.password, t.email, '203.0.113.1')).res.status).toBe(200);
        } finally {
            vi.useRealTimers();
        }
    });

    it('takes the address from the socket, not X-Forwarded-For, when trustProxy is off', async () => {
        t = await startTestServer({ trustProxy: false, auth: { user: { email: 'admin@example.com' }, password: { maxTries: 2 } } });
        await signIn('bad', t.email, '203.0.113.1');
        await signIn('bad', t.email, '203.0.113.2');
        // Both came from this machine's address: it is locked, whatever the header claims.
        expect((await signIn(t.password, t.email, '203.0.113.3')).res.status).toBe(429);
    });
});

describe('the sign-in rate limit', () => {
    const limited = (trustProxy: number | false) => startTestServer({ trustProxy, rateLimit: { auth: { limit: 2, window: '15min' } } });

    it('counts by the forwarded address with trustProxy: 1', async () => {
        t = await limited(1);
        await signIn('bad', t.email, '203.0.113.1');
        await signIn('bad', t.email, '203.0.113.1');
        const third = await signIn('bad', t.email, '203.0.113.1');
        expect(third.res.status).toBe(429);
        expect(await third.res.json()).toMatchObject({ key: 'api.error.tooManyRequests' });
        expect((await signIn(t.password, t.email, '203.0.113.2')).res.status).toBe(200);
    });

    it('counts by the socket address with trustProxy off', async () => {
        t = await limited(false);
        await signIn('bad', t.email, '203.0.113.1');
        await signIn('bad', t.email, '203.0.113.2');
        const third = await signIn(t.password, t.email, '203.0.113.3');
        expect(third.res.status).toBe(429);
        expect(await third.res.json()).toMatchObject({ key: 'api.error.tooManyRequests' });
    });
});

describe('profile and tokens', () => {
    it('needs the cookie for the profile', async () => {
        t = await startTestServer();
        expect((await fetch(`${t.url}/auth/profile`)).status).toBe(401);
        const { cookie } = await signIn();
        const res = await fetch(`${t.url}/auth/profile`, { headers: { Cookie: cookie } });
        expect(await res.json()).toMatchObject({ email: t.email, firstName: 'Ada' });
    });

    it('protects the routes with an access token', async () => {
        t = await startTestServer();
        expect((await fetch(`${t.url}/system/info`)).status).toBe(401);
        expect((await fetch(`${t.url}/system/info`, { headers: { Authorization: 'Bearer nonsense' } })).status).toBe(401);
        const { cookie } = await signIn();
        const res = await fetch(`${t.url}/system/info`, { headers: { Authorization: `Bearer ${await token(cookie)}` } });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ name: 'jarvis' });
    });

    it('refuses a forged cookie', async () => {
        t = await startTestServer();
        expect((await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: 'JARVIS_SID=abc.def' } })).status).toBe(401);
    });

    it('ends a session from another user agent', async () => {
        t = await startTestServer();
        const { cookie } = await signIn();
        const res = await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie, 'User-Agent': 'something-else' } });
        expect(res.status).toBe(401);
        expect((await fetch(`${t.url}/auth/profile`, { headers: { Cookie: cookie } })).status).toBe(401);
    });

    it('stops honoring a token once its session is signed out', async () => {
        t = await startTestServer();
        const { cookie } = await signIn();
        const jwt = await token(cookie);
        await fetch(`${t.url}/auth/sign-out`, { method: 'DELETE', headers: { Cookie: cookie } });
        expect((await fetch(`${t.url}/system/info`, { headers: { Authorization: `Bearer ${jwt}` } })).status).toBe(401);
        expect((await fetch(`${t.url}/auth/profile`, { headers: { Cookie: cookie } })).status).toBe(401);
    });
});

describe('changing the password', () => {
    async function change(jwt: string, currentPassword: string, newPassword: string) {
        return fetch(`${t.url}/auth/password`, { method: 'PUT', headers: { ...json, Authorization: `Bearer ${jwt}` }, body: JSON.stringify({ currentPassword, newPassword }) });
    }

    it('sets the new password, keeps this session and ends the others', async () => {
        t = await startTestServer();
        const mine = (await signIn()).cookie;
        const other = (await signIn()).cookie;
        const res = await change(await token(mine), t.password, 'a brand new password');
        expect(res.status).toBe(200);

        expect((await fetch(`${t.url}/auth/profile`, { headers: { Cookie: mine } })).status).toBe(200);
        expect((await fetch(`${t.url}/auth/profile`, { headers: { Cookie: other } })).status).toBe(401);
        expect((await signIn()).res.status).toBe(401);
        expect((await signIn('a brand new password')).res.status).toBe(200);
    });

    it('needs the current password and a long enough new one', async () => {
        t = await startTestServer();
        const jwt = await token((await signIn()).cookie);
        const wrong = await change(jwt, 'wrong', 'a brand new password');
        expect(wrong.status).toBe(403);
        expect(await wrong.json()).toMatchObject({ key: 'api.auth.wrongPassword' });
        const short = await change(jwt, t.password, 'short');
        expect(short.status).toBe(400);
        expect(await short.json()).toMatchObject({ key: 'api.error.validation' });
    });
});

describe('restarting', () => {
    /** A second server on the same data folder, started as `Server.start()` would. */
    async function restart(firstName = 'Ada', lastName = 'Lovelace') {
        const config = buildConfig({ env: 'test', tls: false, log: { output: [] }, auth: { user: { email: t.email, firstName, lastName } } }, { baseDir: t.dir });
        // One process holds the database at a time: the first server lets go of it, as a stopped one would.
        await t.server.db.disconnect();
        const again = new Server({ config });
        await again.db.connect();
        await again.model.auth.start();
        return {
            again,
            stop: async () => {
                again.model.auth.stop();
                again.removeProcessErrorHandlers?.();
                await again.db.disconnect();
                await again.logger.$shutdown();
            }
        };
    }

    /** The session id a browser would send: the cookie's value. */
    const sessionIdOf = (cookie: string) => decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));

    it('keeps the user, the key and the sign-ins', async () => {
        t = await startTestServer();
        const keys = await t.server.db.auth.key.findAll();
        const user = (await t.server.db.auth.user.findAll())[0]!;
        const { cookie } = await signIn();
        const bearer = `Bearer ${await token(cookie)}`;
        expect((await t.server.model.auth.authenticate(bearer)).userId).toBe(user._id);

        const { again, stop } = await restart();
        // Nothing is created again: the same user, the same key, the same password.
        expect((await again.db.auth.key.findAll()).map((key) => key._id)).toEqual(keys.map((key) => key._id));
        expect((await again.db.auth.user.findAll())[0]!._id).toBe(user._id);
        // The sign-in survived: the cookie still names a session, and the token (signed by the same key) still works.
        expect(again.model.auth.sessions.size).toBe(1);
        expect((await again.model.auth.profile(sessionIdOf(cookie))).email).toBe(t.email);
        expect((await again.model.auth.authenticate(bearer)).userId).toBe(user._id);
        expect((await again.model.auth.refresh(sessionIdOf(cookie), 'node')).jwt.split('.')).toHaveLength(3);
        await stop();
    });

    it('does not bring back a session that was ended', async () => {
        t = await startTestServer();
        const { cookie } = await signIn();
        await fetch(`${t.url}/auth/sign-out`, { method: 'DELETE', headers: { Cookie: cookie } });
        const { again, stop } = await restart();
        expect(again.model.auth.sessions.size).toBe(0);
        await expect(again.model.auth.profile(sessionIdOf(cookie))).rejects.toMatchObject({ key: 'api.auth.notSignedIn' });
        await stop();
    });

    it('drops a session that expired while the server was off, and writes that', async () => {
        t = await startTestServer();
        await signIn();
        // The session expires while the server is off: set by hand, through the ledger.
        await t.server.db.disconnect();
        const ledger = await LedgerDB.open({ storage: ledgerFile(t.dir), collections: COLLECTIONS, checkIdTime: false });
        const [stored] = await ledger.collection(Sessions).find();
        await ledger.collection(Sessions).updateOne(stored!._id, { expireAt: new Date(Date.now() - 1000) });
        await ledger.close();

        const { again, stop } = await restart();
        expect(again.model.auth.sessions.size).toBe(0);
        expect((await storedRecords(t.dir))['auth.session']).toEqual([]);
        await stop();
    });

    it('keeps only the newest sessions, in memory and in the file', async () => {
        t = await startTestServer();
        const { sessions } = t.server.model.auth;
        const userId = (await t.server.db.auth.user.findAll())[0]!._id;
        const first = await sessions.create(userId, '127.0.0.1', 'node');
        for (let i = 1; i < MAX_SESSIONS + 5; i++) await sessions.create(userId, '127.0.0.1', 'node');
        expect(sessions.size).toBe(MAX_SESSIONS);
        expect(sessions.get(first.sessionId)).toBeNull();
        expect((await storedRecords(t.dir))['auth.session']).toHaveLength(MAX_SESSIONS);
    });

    it('stores a hash of the session id, never the id', async () => {
        t = await startTestServer();
        const { cookie } = await signIn();
        const text = fs.readFileSync(ledgerFile(t.dir), 'utf8');
        expect(text).not.toContain(sessionIdOf(cookie));
        expect(text).toContain(AuthSessions.hashToken(sessionIdOf(cookie)));
    });

    it('applies a changed name from the config', async () => {
        t = await startTestServer();
        const { again, stop } = await restart('Grace', 'Hopper');
        expect((await again.db.auth.user.findAll())[0]).toMatchObject({ firstName: 'Grace', lastName: 'Hopper' });
        await stop();
    });
});
