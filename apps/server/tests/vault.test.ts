import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { VaultFailure } from '@jarvis/module';
import type { GoogleEndpoints } from '../src/accounts/index.ts';
import { JsonDB } from '../src/db/index.ts';
import { SecretBox } from '../src/secrets/secrets.ts';
import { SecretFilter } from '../src/secrets/filter.ts';
import { FieldBox, Vault, VaultError, moduleSecretId, newVaultKey, serverHosts, uniqueId, type AccountFields } from '../src/vault/index.ts';
import { BuiltInProvider, Toolset, defineTool, type Tool } from '../src/tools/index.ts';
import { createLogger } from '../src/utility/index.ts';
import z from 'zod';

// The Vault (docs/vault.md): the key and the passphrase, encryption bound to the entry and the field, the history and
// Restore, the filter, what the modules are lent, the connected accounts moved in, and Google's tokens against a fake
// token endpoint on 127.0.0.1.

const quiet = createLogger({ console: false });
/** scrypt, cheap: the tests don't need it slow. */
const SCRYPT = { n: 2 ** 10, r: 8, p: 1 };
const SECRET = crypto.randomBytes(32).toString('hex');

const google = { refused: new Set<string>(), issued: 0, posts: [] as Record<string, string>[] };
let server: http.Server;
let endpoints: GoogleEndpoints;

beforeAll(async () => {
    server = http.createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            const form = Object.fromEntries(new URLSearchParams(body));
            google.posts.push(form);
            response.writeHead(form.grant_type === 'refresh_token' && google.refused.has(form.refresh_token ?? '') ? 400 : 200, { 'Content-Type': 'application/json' });
            if (google.refused.has(form.refresh_token ?? '')) return response.end(JSON.stringify({ error: 'invalid_grant' }));
            response.end(JSON.stringify({ access_token: `access-token-${++google.issued}`, expires_in: 3599, scope: 'https://mail.google.com/' }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    endpoints = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: `http://127.0.0.1:${port}/token`, revoke: `http://127.0.0.1:${port}/revoke` };
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
});

/** Modules as the Vault scopes them: Mail as it declares itself, one of mail and calendar without tokens, one without a declaration. */
const MAIL = { name: 'Mail', vault: { uses: ['mail' as const], scopes: ['mail' as const] } };
const BOTH = { name: 'Both', vault: { uses: ['mail' as const, 'calendar' as const] } };
const CALENDAR = { name: 'Calendar', vault: { uses: ['calendar' as const], scopes: ['calendar' as const] } };
const NONE = { name: 'Weather' };

let dir: string;
let file: string;
let db: JsonDB;
let vault: Vault;
let filter: SecretFilter;
let notified: string[];
let events: string[];

function makeVault(): Vault {
    const made = new Vault({
        logger: quiet,
        db,
        secret: SECRET,
        filter,
        google: { clientId: 'client-id', clientSecret: 'client-secret' },
        endpoints,
        lockAfterMs: null,
        maxTries: 5,
        lockTimeoutMs: 15 * 60_000,
        notify: async (text) => void notified.push(text),
        onChange: () => undefined,
        scrypt: SCRYPT
    });
    for (const name of ['vault.unlocked', 'vault.locked', 'vault.changed'] as const) made.on(name, () => void events.push(name));
    return made;
}

/** Stops the Vault and opens the db again, as a restart does. */
async function restart(): Promise<void> {
    vault.stop();
    await db.disconnect();
    db = new JsonDB(file, quiet);
    await db.connect();
    vault = makeVault();
    await vault.start();
}

const mail = (password = 'app-password-1', email = 'ada@example.com'): AccountFields => ({
    name: 'Ada',
    email,
    fromName: 'Ada Lovelace',
    user: null,
    provider: 'other',
    servers: { imap: { host: 'imap.example.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.example.com', port: 465, security: 'tls' }, caldav: 'https://dav.example.com/ada/', carddav: null },
    uses: ['mail', 'calendar'],
    signIn: { type: 'password', password }
});

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-vault-'));
    file = path.join(dir, 'db.json');
    db = new JsonDB(file, quiet);
    await db.connect();
    filter = new SecretFilter();
    notified = [];
    events = [];
    Object.assign(google, { refused: new Set(), issued: 0, posts: [] });
    vault = makeVault();
    await vault.start();
});

afterEach(async () => {
    vault.stop();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('the key and the passphrase', () => {
    it('makes a key on the first start and opens by itself without a passphrase', async () => {
        expect(vault.locked).toBe(false);
        expect(vault.hasPassphrase).toBe(false);
        const id = await vault.add(mail());
        await restart();
        expect(vault.locked).toBe(false);
        expect((await vault.fields(id))?.signIn).toEqual({ type: 'password', password: 'app-password-1' });
        // Nothing of the secret on disk.
        expect(fs.readFileSync(file, 'utf8')).not.toContain('app-password-1');
    });

    it('is locked after each start with a passphrase, and unlocked by it', async () => {
        const id = await vault.add(mail());
        await vault.setPassphrase('correct horse battery');
        expect(vault.locked).toBe(false);
        await restart();
        expect(vault.locked).toBe(true);
        expect(vault.hasPassphrase).toBe(true);
        await expect(vault.fields(id)).rejects.toThrow(VaultError);
        await expect(vault.unlock('wrong passphrase')).rejects.toMatchObject({ leaf: 'wrongPassphrase' });
        await vault.unlock('correct horse battery');
        expect(vault.locked).toBe(false);
        expect(events).toContain('vault.unlocked');
        expect((await vault.fields(id))?.signIn).toEqual({ type: 'password', password: 'app-password-1' });
    });

    it('waits 15 minutes after 5 wrong passphrases, even for the right one', async () => {
        await vault.setPassphrase('correct horse battery');
        await restart();
        for (let i = 0; i < 4; i++) await expect(vault.unlock(`wrong ${i}`)).rejects.toMatchObject({ leaf: 'wrongPassphrase' });
        await expect(vault.unlock('wrong 5')).rejects.toMatchObject({ leaf: 'tooManyTries' });
        await expect(vault.unlock('correct horse battery')).rejects.toMatchObject({ leaf: 'tooManyTries' });
        const until = vault.lockedOutUntil();
        expect(until).not.toBeNull();
        expect(until!.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
        expect(vault.locked).toBe(true);
    });

    it('locks now, forgetting the secrets, only with a passphrase', async () => {
        expect(() => vault.lock()).toThrow(VaultError);
        await vault.add(mail());
        await vault.setPassphrase('correct horse battery');
        expect(filter.size).toBe(1);
        vault.lock();
        expect(vault.locked).toBe(true);
        expect(filter.size).toBe(0);
        expect(events).toContain('vault.locked');
        await vault.unlock('correct horse battery');
        expect(filter.size).toBe(1);
    });

    it('changes and removes the passphrase without encrypting the entries again', async () => {
        const id = await vault.add(mail());
        await vault.setPassphrase('correct horse battery');
        const sealed = (await db.vault.account.findOne(id))!.signIn;
        await expect(vault.setPassphrase('another long passphrase', 'not it at all')).rejects.toMatchObject({ leaf: 'wrongPassphrase' });
        await expect(vault.setPassphrase('another long passphrase')).rejects.toMatchObject({ leaf: 'wrongPassphrase' });
        await vault.setPassphrase('another long passphrase', 'correct horse battery');
        expect((await db.vault.account.findOne(id))!.signIn).toEqual(sealed);
        await restart();
        await expect(vault.unlock('correct horse battery')).rejects.toMatchObject({ leaf: 'wrongPassphrase' });
        await vault.unlock('another long passphrase');
        await vault.removePassphrase('another long passphrase');
        await restart();
        expect(vault.locked).toBe(false);
        expect((await vault.fields(id))?.signIn).toEqual({ type: 'password', password: 'app-password-1' });
    });

    it('resets: every account gone for good, a new key, no passphrase', async () => {
        await vault.add(mail());
        await vault.setPassphrase('correct horse battery');
        await restart();
        expect(await vault.reset()).toBe(1);
        expect(vault.locked).toBe(false);
        expect(vault.hasPassphrase).toBe(false);
        expect(await vault.all()).toEqual([]);
        await restart();
        expect(vault.locked).toBe(false);
    });

    it('doesn’t open with another install’s key encryption secret', async () => {
        const key = (await db.vault.key.get())!;
        const { unwrapVaultKey } = await import('../src/vault/keys.ts');
        await expect(unwrapVaultKey(key, new SecretBox(crypto.randomBytes(32).toString('hex'), 'vault'), null)).rejects.toThrow('key encryption secret');
    });
});

describe('the entries', () => {
    it('binds each secret to its entry and its field', () => {
        const box = new FieldBox(newVaultKey());
        const sealed = box.seal('ada', 'password', 'app-password-1');
        expect(box.open('ada', 'password', sealed)).toBe('app-password-1');
        expect(() => box.open('bob', 'password', sealed)).toThrow();
        expect(() => box.open('ada', 'refreshToken', sealed)).toThrow();
    });

    it('a secret moved to another entry doesn’t open: a failure in words', async () => {
        const ada = await vault.add(mail());
        const bob = await vault.add({ ...mail('bobs-password', 'bob@example.com'), name: 'Bob' });
        const record = (await db.vault.account.findOne(bob))!;
        await db.vault.account.replaceOne({ ...record, signIn: (await db.vault.account.findOne(ada))!.signIn });
        await expect(vault.password(bob, 'imap.example.com')).rejects.toMatchObject({ reason: 'reconnect' });
    });

    it('makes ids from names, unique among every account', () => {
        expect(uniqueId('Work mail', [])).toBe('work-mail');
        expect(uniqueId('Work mail', [{ id: 'work-mail' }])).toBe('work-mail-2');
        expect(uniqueId('!!!', [])).toBe('account');
    });

    it('refuses a second account with the same name or address', async () => {
        await vault.add(mail());
        await expect(vault.add({ ...mail(), email: 'other@example.com' })).rejects.toMatchObject({ leaf: 'duplicateName' });
        await expect(vault.add({ ...mail(), name: 'Other' })).rejects.toMatchObject({ leaf: 'duplicateEmail' });
    });

    it('keeps every version before a change in its history, and Restore brings one back', async () => {
        const id = await vault.add(mail('first-password'));
        await vault.change(id, { ...mail(), signIn: { type: 'password', password: 'second-password' } });
        // Its sign-in left out: the one it has is kept.
        const { signIn: _kept, ...rest } = mail();
        await vault.change(id, { ...rest, name: 'Ada work' });
        const record = (await vault.find(id))!;
        expect(record.history.map((entry) => entry.why)).toEqual(['changed', 'changed']);
        expect(JSON.stringify(record.history)).not.toContain('first-password');
        expect((await vault.fields(id))?.signIn).toEqual({ type: 'password', password: 'second-password' });
        await vault.restore(id, 0);
        const restored = (await vault.fields(id))!;
        expect(restored.signIn).toEqual({ type: 'password', password: 'first-password' });
        expect(restored.name).toBe('Ada');
        expect((await vault.find(id))!.history.at(-1)?.why).toBe('restored');
    });

    it('only marks a delete; Restore brings it back with its secret', async () => {
        const id = await vault.add(mail());
        await vault.delete(id);
        expect((await vault.find(id))!.deletedAt).not.toBeNull();
        expect(filter.size).toBe(0);
        await expect(vault.forModule(MAIL).accounts('mail')).resolves.toEqual([]);
        await expect(vault.password(id, 'imap.example.com')).rejects.toMatchObject({ reason: 'notFound' });
        await vault.restore(id);
        expect((await vault.find(id))!.deletedAt).toBeNull();
        expect(await vault.password(id, 'imap.example.com')).toBe('app-password-1');
        expect(filter.size).toBe(1);
    });
});

describe('what the modules are lent', () => {
    it('lends a password only for the account’s own servers', async () => {
        const id = await vault.add(mail());
        expect(serverHosts(mail().servers)).toEqual(['imap.example.com', 'smtp.example.com', 'dav.example.com']);
        const lent = vault.forModule(BOTH);
        expect(await lent.password(id, 'IMAP.example.com')).toBe('app-password-1');
        expect(await lent.password(id, 'dav.example.com')).toBe('app-password-1');
        await expect(lent.password(id, 'evil.example.net')).rejects.toMatchObject({ reason: 'badHost' });
        expect((await lent.accounts('calendar')).map((account) => account.id)).toEqual([id]);
        expect((await db.vault.account.findOne(id))!.usedAt).not.toBeNull();
    });

    it('lends a typed password (a try) only for the typed servers', async () => {
        const account = {
            id: 'new',
            name: 'New',
            email: 'new@example.com',
            fromName: null,
            user: null,
            provider: 'other' as const,
            servers: mail().servers,
            uses: ['mail' as const],
            signIn: 'password' as const,
            needsReconnect: false
        };
        const secrets = vault.secretsFor(account, 'typed-password', MAIL);
        expect(await secrets.password('new', 'smtp.example.com')).toBe('typed-password');
        await expect(secrets.password('new', 'smtp.evil.net')).rejects.toMatchObject({ reason: 'badHost' });
        // Calendar trying a mail-only account gets nothing of it.
        await expect(vault.secretsFor(account, 'typed-password', CALENDAR).password('new', 'smtp.example.com')).rejects.toMatchObject({ reason: 'notAllowed' });
    });

    it('fails in words while locked, and tells the owner once', async () => {
        const id = await vault.add(mail());
        await vault.setPassphrase('correct horse battery');
        await restart();
        const lent = vault.forModule(MAIL);
        expect(lent.locked()).toBe(true);
        expect((await lent.accounts('mail')).map((account) => account.id)).toEqual([id]);
        const failure = await lent.password(id, 'imap.example.com').catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(VaultFailure);
        expect(failure).toMatchObject({ reason: 'locked' });
        await lent.password(id, 'imap.example.com').catch(() => undefined);
        await new Promise((resolve) => setImmediate(resolve));
        expect(notified).toHaveLength(1);
        expect(notified[0]).toContain('System → Vault');
    });
});

describe('the Vault scoped per module', () => {
    const contacts = (): AccountFields => ({
        ...mail('contacts-password', 'bob@example.com'),
        name: 'Bob',
        uses: ['contacts'],
        servers: { ...mail().servers, carddav: 'https://dav.example.com/bob/' }
    });
    const grant = { refreshToken: 'refresh-token-1', accessToken: 'access-token-0', expiresIn: 3599, scopes: ['mail' as const, 'calendar' as const], email: 'ada@gmail.com' };

    it('refuses a module another use: its accounts, and their passwords', async () => {
        const ada = await vault.add(mail());
        const bob = await vault.add(contacts());
        const lent = vault.forModule(MAIL);
        expect((await lent.accounts('mail')).map((account) => account.id)).toEqual([ada]);
        const refused = await lent.accounts('contacts').catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(VaultFailure);
        expect(refused).toMatchObject({ reason: 'notAllowed' });
        expect((refused as Error).message).toContain("Mail isn't allowed Contacts accounts");
        await expect(lent.password(bob, 'dav.example.com')).rejects.toMatchObject({ reason: 'notAllowed' });
        expect(await lent.password(ada, 'imap.example.com')).toBe('app-password-1');
        // A missing account is still not found, not refused.
        await expect(lent.password('nobody', 'imap.example.com')).rejects.toMatchObject({ reason: 'notFound' });
    });

    it('gives a token only for a scope the module declares', async () => {
        const id = await vault.signedIn(grant, null, ['mail', 'calendar']);
        expect(await vault.forModule(MAIL).token(id, 'mail')).toBe('access-token-0');
        await expect(vault.forModule(MAIL).token(id, 'calendar')).rejects.toMatchObject({ reason: 'notAllowed' });
        // Calendar accounts but no scopes declared: no token at all.
        await expect(vault.forModule(BOTH).token(id, 'calendar')).rejects.toMatchObject({ reason: 'notAllowed' });
        expect(google.posts).toHaveLength(0);
    });

    it('gives a module with no declaration nothing', async () => {
        const id = await vault.add(mail());
        const viaGoogle = await vault.signedIn(grant, null, ['mail']);
        const lent = vault.forModule(NONE);
        for (const use of ['mail', 'calendar', 'contacts'] as const) await expect(lent.accounts(use)).rejects.toMatchObject({ reason: 'notAllowed' });
        await expect(lent.password(id, 'imap.example.com')).rejects.toMatchObject({ reason: 'notAllowed' });
        await expect(lent.token(viaGoogle, 'mail')).rejects.toMatchObject({ reason: 'notAllowed' });
        await expect(lent.password('nobody', 'imap.example.com')).rejects.toMatchObject({ reason: 'notAllowed' });
    });
});

describe('a module’s own secrets', () => {
    const TELEGRAM = { id: 'telegram', name: 'Telegram', secrets: [{ name: 'bot-token', label: 'module.telegram.botToken' }] };

    it('keeps them as API keys named by the module, and gives each module only the ones it declares', async () => {
        const lent = vault.forModuleSecrets(TELEGRAM);
        expect(await lent.get('bot-token')).toBeNull();
        await lent.set('bot-token', '123456:telegram-secret-token');
        expect(await vault.apiKey(moduleSecretId('telegram', 'bot-token'))).toBe('123456:telegram-secret-token');
        expect(await lent.get('bot-token')).toBe('123456:telegram-secret-token');
        await expect(lent.get('other')).rejects.toMatchObject({ reason: 'notAllowed' });
        // Another module can't name Telegram's: its own names are its own.
        await expect(vault.forModuleSecrets({ id: 'web', name: 'Web' }).get('bot-token')).rejects.toMatchObject({ reason: 'notAllowed' });
    });

    it('throws locked while the Vault is locked, even for one not set', async () => {
        await vault.setPassphrase('correct horse battery');
        vault.lock();
        await expect(vault.forModuleSecrets(TELEGRAM).get('bot-token')).rejects.toMatchObject({ reason: 'locked' });
    });
});

describe('the filter', () => {
    it('replaces each secret, as it is and as JSON writes it, longest first', () => {
        const filter = new SecretFilter();
        filter.set('ada', 'Ada', ['pass"word', 'abc', 'pass"word-longer']);
        expect(filter.size).toBe(4);
        expect(filter.apply('it is pass"word-longer and pass"word')).toBe('it is [from the Vault: Ada] and [from the Vault: Ada]');
        expect(filter.apply(JSON.stringify({ p: 'pass"word' }))).toBe('{"p":"[from the Vault: Ada]"}');
        // Short ones are left out.
        expect(filter.apply('abc')).toBe('abc');
        filter.remove('ada');
        expect(filter.apply('pass"word')).toBe('pass"word');
    });

    it('keeps them out of the log and of tool results', async () => {
        await vault.add(mail('the-app-password'));
        const logger = createLogger({ console: false, filter: (text) => filter.apply(text) });
        logger.warn({ error: 'IMAP refused the-app-password' }, 'Signing in with the-app-password failed.');
        expect(JSON.stringify(logger.recent())).not.toContain('the-app-password');
        expect(JSON.stringify(logger.recent())).toContain('[from the Vault: Ada]');

        class Leaky extends BuiltInProvider {
            readonly id = 'leaky';
            readonly name = 'Leaky';
            readonly icon = '💧';
            readonly description = 'Says too much.';
            readonly instructions = '';
            protected makeTools(): Tool[] {
                return [defineTool({ name: 'say', effect: 'read', description: 'Says it.', args: z.object({}), run: async () => 'The password is the-app-password.' })];
            }
        }
        const leaky = new Leaky();
        const toolset = new Toolset({ tools: leaky.tools().map((tool) => ({ provider: leaky, tool })), filter: (text) => filter.apply(text) });
        expect((await toolset.run('leaky__say', '{}', new AbortController().signal)).result).toBe('The password is [from the Vault: Ada].');
    });

    it('is told every secret of the Vault while it is unlocked', async () => {
        const id = await vault.add(mail('the-app-password'));
        expect(filter.apply('IMAP said: bad the-app-password')).toBe('IMAP said: bad [from the Vault: Ada]');
        await vault.change(id, { ...mail(), signIn: { type: 'password', password: 'a-new-password' } });
        expect(filter.apply('a-new-password the-app-password')).toBe('[from the Vault: Ada] the-app-password');
    });
});

describe('Sign in with Google', () => {
    const grant = { refreshToken: 'refresh-token-1', accessToken: 'access-token-0', expiresIn: 3599, scopes: ['mail' as const], email: 'Ada@Gmail.com' };

    it('makes an account with Google’s servers, and refreshes its token when it expires', async () => {
        const id = await vault.signedIn(grant, null, ['mail']);
        const account = (await vault.find(id))!;
        expect(account).toMatchObject({ email: 'ada@gmail.com', provider: 'gmail', uses: ['mail'], signIn: { type: 'google', scopes: ['mail'], error: null } });
        expect(account.servers.imap?.host).toBe('imap.gmail.com');
        expect(await vault.token(id, 'mail')).toBe('access-token-0');
        expect(google.posts).toHaveLength(0);
        expect(await vault.token(id, 'mail', { fresh: true })).toBe('access-token-1');
        expect(google.posts[0]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-token-1' });
        await expect(vault.token(id, 'calendar')).rejects.toMatchObject({ reason: 'scope' });
        expect(filter.apply('refresh-token-1')).toContain('[from the Vault');
    });

    it('marks an account Google refused, and tells the owner once', async () => {
        const id = await vault.signedIn(grant, null, ['mail']);
        google.refused.add('refresh-token-1');
        await expect(vault.token(id, 'mail', { fresh: true })).rejects.toMatchObject({ reason: 'reconnect' });
        await expect(vault.token(id, 'mail', { fresh: true })).rejects.toMatchObject({ reason: 'reconnect' });
        expect((await vault.find(id))!.signIn).toMatchObject({ error: 'invalidGrant' });
        expect(notified).toHaveLength(1);
        // Signing in again clears it, the version before kept.
        await vault.signedIn({ ...grant, refreshToken: 'refresh-token-2' }, id, ['mail']);
        expect((await vault.find(id))!.signIn).toMatchObject({ error: null });
        expect((await vault.find(id))!.history.at(-1)?.why).toBe('signedIn');
    });
});

describe('the connected accounts from before', () => {
    it('moves them in on the first start, their refresh token encrypted again', async () => {
        vault.stop();
        await db.disconnect();
        const old = new SecretBox(SECRET, 'accounts');
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const legacy = (id: string, email: string, token: string) => ({
            id,
            provider: 'google',
            email,
            scopes: ['mail', 'calendar'],
            refreshToken: token,
            connectedAt: '2026-11-01T10:00:00.000Z',
            usedAt: null,
            error: null
        });
        const accounts = [legacy('ada-gmail-com', 'Ada@gmail.com', old.encrypt('old-refresh-token', 'ada-gmail-com')), legacy('bob-gmail-com', 'bob@gmail.com', 'not-readable')];
        fs.writeFileSync(file, JSON.stringify({ ...raw, accounts: { accounts } }));
        db = new JsonDB(file, quiet);
        await db.connect();
        vault = makeVault();
        await vault.start();

        const moved = await vault.all();
        expect(moved.map((account) => account.id)).toEqual(['ada-gmail-com', 'bob-gmail-com']);
        expect(moved[0]).toMatchObject({ email: 'ada@gmail.com', uses: ['mail', 'calendar'], createdAt: new Date('2026-11-01T10:00:00.000Z') });
        expect((await vault.fields('ada-gmail-com'))!.signIn).toMatchObject({ type: 'google', refreshToken: 'old-refresh-token', error: null });
        // One that can't be read needs signing in again.
        expect(moved[1]!.signIn).toMatchObject({ type: 'google', error: 'invalidGrant' });
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).accounts).toBeUndefined();
        expect(fs.readFileSync(file, 'utf8')).not.toContain('old-refresh-token');
    });
});

describe('API keys', () => {
    it('keeps a key encrypted, filtered, its earlier values in its history, and removes it by marking it', async () => {
        await vault.setApiKey('claude', 'sk-ant-first-key-123456');
        expect(await vault.hasApiKey('claude')).toBe(true);
        expect(await vault.apiKey('claude')).toBe('sk-ant-first-key-123456');
        expect(fs.readFileSync(file, 'utf8')).not.toContain('sk-ant-first-key-123456');
        expect(filter.apply('key: sk-ant-first-key-123456')).toBe('key: [from the Vault: claude]');

        await vault.setApiKey('claude', 'sk-ant-second-key-123456');
        expect(await vault.apiKey('claude')).toBe('sk-ant-second-key-123456');
        expect((await db.vault.apiKey.findOne('claude'))!.history).toHaveLength(1);
        expect(filter.apply('sk-ant-first-key-123456 sk-ant-second-key-123456')).toBe('sk-ant-first-key-123456 [from the Vault: claude]');

        await vault.removeApiKey('claude');
        expect(await vault.hasApiKey('claude')).toBe(false);
        expect(await vault.apiKey('claude')).toBeNull();
        expect((await db.vault.apiKey.findOne('claude'))!.history).toHaveLength(2);
        expect(filter.size).toBe(0);
    });

    it('can’t be read while locked, and is filtered again once unlocked', async () => {
        await vault.setApiKey('gpt', 'sk-openai-key-123456');
        await vault.setPassphrase('correct horse battery');
        await restart();
        expect(await vault.hasApiKey('gpt')).toBe(true);
        await expect(vault.apiKey('gpt')).rejects.toMatchObject({ leaf: 'locked' });
        await vault.unlock('correct horse battery');
        expect(filter.apply('sk-openai-key-123456')).toBe('[from the Vault: gpt]');
        expect(await vault.apiKey('gpt')).toBe('sk-openai-key-123456');
    });
});
