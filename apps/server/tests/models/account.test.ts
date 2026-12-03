import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AccountFailure, type SignInWindow } from '@jarvis/module';
import { Accounts, accountId, challengeOf, emailFromIdToken, type GoogleEndpoints } from '../../src/accounts/index.ts';
import { JsonDB } from '../../src/db/index.ts';
import { AccountModel } from '../../src/models/account.ts';
import type { AccountScope } from '../../src/types/index.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// Connected accounts (docs/accounts.md, Building it): the sign-in, the code exchange, refreshing, Google refusing a
// refresh token, and disconnecting, against a fake Google token endpoint on 127.0.0.1.

const quiet = createLogger({ console: false });

/** An ID token as Google's token endpoint sends it (its signature isn't checked: it comes straight from Google). */
function idToken(email: string): string {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${part({ alg: 'RS256' })}.${part({ email, email_verified: true })}.signature`;
}

/** The fake Google: what it was sent, and how it answers. */
const google = {
    /** Each form posted, by path. */
    posts: [] as { path: string; form: Record<string, string> }[],
    /** The refresh tokens it refuses (`invalid_grant`). */
    refused: new Set<string>(),
    /** The code it takes, and the PKCE challenge it must match. */
    code: 'the-code',
    challenge: '',
    email: 'Ada@Example.com',
    scope: 'openid https://www.googleapis.com/auth/userinfo.email https://mail.google.com/',
    issued: 0,
    /** Answers this long after a refresh (to see two callers share one). */
    delayMs: 0,
    down: false
};

let server: http.Server;
let endpoints: GoogleEndpoints;

beforeAll(async () => {
    server = http.createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            const form = Object.fromEntries(new URLSearchParams(body));
            const url = new URL(request.url ?? '/', 'http://x');
            google.posts.push({ path: url.pathname, form });
            const answer = (status: number, json: object) => {
                response.writeHead(status, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify(json));
            };
            if (google.down) return request.socket.destroy();
            if (url.pathname === '/revoke') return answer(200, {});
            if (form.client_id !== 'client-id' || form.client_secret !== 'client-secret') return answer(401, { error: 'invalid_client' });
            if (form.grant_type === 'authorization_code') {
                if (form.code !== google.code || challengeOf(form.code_verifier ?? '') !== google.challenge) return answer(400, { error: 'invalid_grant', error_description: 'Bad code.' });
                return answer(200, { access_token: `access-${++google.issued}`, expires_in: 3599, refresh_token: 'refresh-1', scope: google.scope, id_token: idToken(google.email) });
            }
            if (form.grant_type === 'refresh_token') {
                if (google.refused.has(form.refresh_token ?? '')) return answer(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
                setTimeout(() => answer(200, { access_token: `access-${++google.issued}`, expires_in: 3599, scope: google.scope }), google.delayMs);
                return;
            }
            answer(400, { error: 'unsupported_grant_type' });
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const base = `http://127.0.0.1:${port}`;
    endpoints = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: `${base}/token`, revoke: `${base}/revoke` };
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
});

let dir: string;
let db: JsonDB;
let accounts: Accounts;
let model: AccountModel;
let notified: string[];
let changes: number;
let scopes: AccountScope[];
let page: ((url: string) => Promise<SignInWindow | null>) | null;

function makeAccounts(secret = crypto.randomBytes(32).toString('hex')): Accounts {
    return new Accounts({
        logger: quiet,
        db,
        secret,
        google: { clientId: 'client-id', clientSecret: 'client-secret' },
        endpoints,
        notify: async (text) => void notified.push(text),
        onChange: () => void changes++
    });
}

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-account-'));
    db = new JsonDB(path.join(dir, 'db.json'), quiet);
    await db.connect();
    Object.assign(google, { posts: [], refused: new Set(), challenge: '', email: 'Ada@Example.com', issued: 0, delayMs: 0, down: false });
    notified = [];
    changes = 0;
    scopes = ['mail'];
    page = null;
    accounts = makeAccounts();
    model = new AccountModel({ logger: quiet, accounts, modules: () => ({ accountScopes: () => scopes, signInPage: () => page }), onChange: () => void changes++ });
});

afterEach(async () => {
    model.stop();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** Starts a sign-in, and takes the challenge from Google's page as the fake Google would. */
async function connect(account?: string) {
    const started = await model.connect({ provider: 'google', ...(account ? { account } : {}) });
    const url = new URL(started.url);
    google.challenge = url.searchParams.get('code_challenge')!;
    const view = await model.list();
    return { started, url, state: url.searchParams.get('state')!, redirect: url.searchParams.get('redirect_uri')!, signIn: view.signIn! };
}

/** The redirect Google sends the browser to, to the sign-in's listener. */
async function redirect(to: string, params: Record<string, string>): Promise<{ status: number; text: string }> {
    const response = await fetch(`${to}?${new URLSearchParams(params)}`);
    return { status: response.status, text: await response.text() };
}

describe('Connecting a Google account', () => {
    it('asks Google for the modules’ scopes, offline and with consent, with PKCE; the redirect connects it, the token encrypted', async () => {
        scopes = ['mail', 'calendar'];
        const { started, url, state, redirect: to } = await connect();
        expect(started.opened).toBe(false);
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
            client_id: 'client-id',
            response_type: 'code',
            access_type: 'offline',
            prompt: 'consent',
            code_challenge_method: 'S256',
            scope: 'openid email https://mail.google.com/ https://www.googleapis.com/auth/calendar'
        });
        expect(to).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
        // Someone else's request to the listener is refused, and it keeps waiting.
        expect((await redirect(to, { state: 'other', code: google.code })).status).toBe(400);
        const done = await redirect(to, { state, code: google.code, scope: google.scope });
        expect(done).toMatchObject({ status: 200, text: expect.stringContaining('Connected') });

        const view = await model.list();
        expect(view.signIn).toBeNull();
        expect(view.accounts).toEqual([expect.objectContaining({ id: 'ada-example-com', email: 'ada@example.com', scopes: ['mail'], error: null, usedAt: null })]);
        // The refresh token isn't in the file as it is.
        const file = fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
        expect(file).not.toContain('refresh-1');
        expect((await db.accounts.account.findOne('ada-example-com'))!.refreshToken).toMatch(/^v1\./);
        // The access token from the exchange is lent, without asking Google again.
        expect(await accounts.token('ada-example-com', 'mail')).toBe('access-1');
        expect(google.posts.filter((post) => post.form.grant_type === 'refresh_token')).toEqual([]);
        // The listener is closed.
        await expect(fetch(to)).rejects.toThrow();
    });

    it('finishes from a pasted address, whose state must match', async () => {
        const { state, signIn, redirect: to } = await connect();
        await expect(model.finish(signIn.id, 'not an address')).rejects.toMatchObject({ key: 'api.account.badAddress' });
        await expect(model.finish(signIn.id, `${to}?state=wrong&code=${google.code}`)).rejects.toMatchObject({ key: 'api.account.stateMismatch' });
        // Still waiting after those.
        expect((await model.list()).signIn?.id).toBe(signIn.id);
        await model.finish(signIn.id, `${to}?state=${state}&code=${google.code}&scope=x`);
        expect((await model.list()).accounts.map((account) => account.id)).toEqual(['ada-example-com']);
        // Done: the same address again is too late.
        await expect(model.finish(signIn.id, `${to}?state=${state}&code=${google.code}`)).rejects.toMatchObject({ key: 'api.account.signInExpired' });
    });

    it('says Cancel at Google was pressed, and a code Google won’t swap', async () => {
        let { state, signIn, redirect: to } = await connect();
        await expect(model.finish(signIn.id, `${to}?state=${state}&error=access_denied`)).rejects.toMatchObject({ key: 'api.account.refused' });
        expect((await model.list()).signIn).toBeNull();
        ({ state, signIn, redirect: to } = await connect());
        await expect(model.finish(signIn.id, `${to}?state=${state}&code=stolen`)).rejects.toMatchObject({ key: 'api.account.exchangeFailed' });
        expect((await model.list()).accounts).toEqual([]);
    });

    it('takes one sign-in at a time: a new one cancels the one waiting; Cancel ends it', async () => {
        const first = await connect();
        const second = await connect();
        await expect(model.finish(first.signIn.id, `${first.redirect}?state=${first.state}&code=x`)).rejects.toMatchObject({ key: 'api.account.signInExpired' });
        await expect(fetch(first.redirect)).rejects.toThrow();
        model.cancel(second.signIn.id);
        expect((await model.list()).signIn).toBeNull();
        expect(() => model.cancel(second.signIn.id)).toThrow(AppError);
    });

    it('expires a sign-in nobody finished', async () => {
        model = new AccountModel({ logger: quiet, accounts, modules: () => ({ accountScopes: () => scopes, signInPage: () => null }), onChange: () => undefined, signInTimeoutMs: 50 });
        const { redirect: to } = await connect();
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect((await model.list()).signIn).toBeNull();
        await expect(fetch(to)).rejects.toThrow();
    });

    it('opens Google’s page in the module offering it (the Browser), and closes it once connected', async () => {
        const opened: string[] = [];
        let closed = 0;
        page = async (url) => {
            opened.push(url);
            return { close: async () => void closed++ };
        };
        const { started, state, redirect: to } = await connect();
        expect(started.opened).toBe(true);
        expect(opened).toEqual([started.url]);
        await redirect(to, { state, code: google.code });
        expect(closed).toBe(1);
        // Without a screen, the module says no: the screen opens it.
        page = async () => null;
        expect((await connect()).started.opened).toBe(false);
    });

    it('needs accounts.google', async () => {
        accounts.setGoogle(null);
        await expect(model.connect({ provider: 'google' })).rejects.toMatchObject({ key: 'api.account.notSetUp' });
        expect((await model.list()).providers).toEqual({ google: false });
    });

    it('connecting again keeps the account’s scopes and hints its address; the same address replaces it', async () => {
        let flow = await connect();
        await model.finish(flow.signIn.id, `${flow.redirect}?state=${flow.state}&code=${google.code}`);
        await db.accounts.account.updateError('ada-example-com', 'invalidGrant');
        scopes = ['calendar'];
        google.scope = 'openid https://mail.google.com/ https://www.googleapis.com/auth/calendar';
        flow = await connect('ada-example-com');
        expect(flow.url.searchParams.get('scope')).toBe('openid email https://mail.google.com/ https://www.googleapis.com/auth/calendar');
        expect(flow.url.searchParams.get('login_hint')).toBe('ada@example.com');
        expect(flow.signIn.account).toBe('ada-example-com');
        await model.finish(flow.signIn.id, `${flow.redirect}?state=${flow.state}&code=${google.code}`);
        expect((await model.list()).accounts).toEqual([expect.objectContaining({ id: 'ada-example-com', scopes: ['mail', 'calendar'], error: null })]);
        await expect(model.connect({ provider: 'google', account: 'nobody' })).rejects.toMatchObject({ key: 'api.account.notFound' });
        google.scope = 'openid https://www.googleapis.com/auth/userinfo.email https://mail.google.com/';
    });
});

describe('Lending tokens', () => {
    async function connected(): Promise<void> {
        const flow = await connect();
        await model.finish(flow.signIn.id, `${flow.redirect}?state=${flow.state}&code=${google.code}`);
    }

    it('refreshes a minute before expiry, one refresh at a time; fresh asks again', async () => {
        // A restart: nothing in memory, the refresh token decrypted from the file with the same key encryption secret.
        const secret = crypto.randomBytes(32).toString('hex');
        await makeAccounts(secret).save({ refreshToken: 'refresh-1', accessToken: 'unused', expiresIn: 1, email: 'ada@example.com', scopes: ['mail'] });
        google.delayMs = 50;
        const lent = makeAccounts(secret).forModule({ id: 'mail', name: 'Mail', icon: '📧' });
        const [one, two] = await Promise.all([lent.token('ada-example-com', 'mail'), lent.token('ada-example-com', 'mail')]);
        expect(one).toBe(two);
        expect(google.posts.filter((post) => post.form.grant_type === 'refresh_token')).toHaveLength(1);
        expect(google.posts.at(-1)!.form.refresh_token).toBe('refresh-1');
        const before = google.issued;
        expect(await lent.token('ada-example-com', 'mail', { fresh: true })).toBe(`access-${before + 1}`);
        expect(await lent.get('ada-example-com')).toEqual({ id: 'ada-example-com', provider: 'google', email: 'ada@example.com', scopes: ['mail'], needsReconnect: false });
        expect((await db.accounts.account.findOne('ada-example-com'))!.usedAt).toBeInstanceOf(Date);
    });

    it('fails in words: no such account, a scope it isn’t allowed, Google unreachable', async () => {
        await connected();
        const lent = accounts.forModule({ id: 'calendar', name: 'Calendar', icon: '📅' });
        await expect(lent.token('nobody', 'mail')).rejects.toMatchObject({ reason: 'notFound' });
        await expect(lent.token('ada-example-com', 'calendar')).rejects.toMatchObject({ reason: 'scope', message: expect.stringContaining('Calendar module on') });
        google.down = true;
        const failure = await lent.token('ada-example-com', 'mail', { fresh: true }).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(AccountFailure);
        expect(failure).toMatchObject({ reason: 'unreachable' });
        // The account is fine.
        expect((await model.list()).accounts[0]!.error).toBeNull();
        // Who asked, for the screen.
        expect((await model.list()).accounts[0]!.modules).toEqual([{ id: 'calendar', name: 'Calendar', icon: '📅' }]);
    });

    it('marks the account when Google refuses the refresh token (invalid_grant), and tells the owner once', async () => {
        await connected();
        google.refused.add('refresh-1');
        const before = changes;
        await expect(accounts.token('ada-example-com', 'mail', { fresh: true })).rejects.toMatchObject({ reason: 'reconnect' });
        await expect(accounts.token('ada-example-com', 'mail', { fresh: true })).rejects.toMatchObject({ reason: 'reconnect' });
        expect((await model.list()).accounts[0]!.error).toBe('invalidGrant');
        expect(notified).toEqual([expect.stringContaining('ada@example.com')]);
        expect(changes).toBeGreaterThan(before);
        // Asked once: the second call didn't go to Google.
        expect(google.posts.filter((post) => post.form.grant_type === 'refresh_token')).toHaveLength(1);
    });

    it('never logs a token', async () => {
        const lines: string[] = [];
        const logger = createLogger({ console: false });
        const spy =
            (level: string) =>
            (...args: unknown[]) =>
                void lines.push(`${level} ${JSON.stringify(args)}`);
        const logged = Object.assign(Object.create(logger) as typeof logger, { info: spy('info'), debug: spy('debug'), warn: spy('warn'), error: spy('error') });
        accounts = new Accounts({
            logger: logged,
            db,
            secret: crypto.randomBytes(32).toString('hex'),
            google: { clientId: 'client-id', clientSecret: 'client-secret' },
            endpoints,
            notify: async () => undefined,
            onChange: () => undefined
        });
        model = new AccountModel({ logger: logged, accounts, modules: () => ({ accountScopes: () => scopes, signInPage: () => null }), onChange: () => undefined });
        await connected();
        await accounts.token('ada-example-com', 'mail', { fresh: true });
        google.refused.add('refresh-1');
        await accounts.token('ada-example-com', 'mail', { fresh: true }).catch(() => undefined);
        await model.disconnect('ada-example-com');
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.join('\n')).not.toMatch(/refresh-1|access-\d|the-code|client-secret/);
    });

    it('disconnects: revokes at Google, then deletes', async () => {
        await connected();
        expect(await model.disconnect('ada-example-com')).toEqual({ revoked: true });
        expect(google.posts.at(-1)).toEqual({ path: '/revoke', form: { token: 'refresh-1' } });
        expect((await model.list()).accounts).toEqual([]);
        await expect(model.disconnect('ada-example-com')).rejects.toMatchObject({ key: 'api.account.notFound' });
        await expect(accounts.token('ada-example-com', 'mail')).rejects.toMatchObject({ reason: 'notFound' });
    });

    it('disconnects when Google can’t be reached, saying it wasn’t revoked', async () => {
        await connected();
        google.down = true;
        expect(await model.disconnect('ada-example-com')).toEqual({ revoked: false });
        expect((await model.list()).accounts).toEqual([]);
    });

    it('can’t read a token encrypted with another key: it needs connecting again', async () => {
        await connected();
        const other = makeAccounts();
        await expect(other.token('ada-example-com', 'mail', { fresh: true })).rejects.toMatchObject({ reason: 'reconnect' });
    });
});

describe('helpers', () => {
    it('makes the id from the address, and reads only a verified address from the ID token', () => {
        expect(accountId('Charbel@Gmail.com')).toBe('charbel-gmail-com');
        expect(emailFromIdToken(idToken('A@B.c'))).toBe('a@b.c');
        const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
        expect(emailFromIdToken(`x.${part({ email: 'a@b.c', email_verified: false })}.y`)).toBeNull();
        expect(emailFromIdToken('garbage')).toBeNull();
    });
});
