import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import type { VaultAccountPage, VaultImported, VaultSaved, VaultView } from '../src/types/index.ts';

// System → Vault through the API (docs/vault.md): the lock, the passphrase, the accounts, Import from the config file.
// Mail and Calendar are off here, so a try only notes them; trying against fake servers is in the modules' tests.

let t: TestServer | null = null;

afterEach(async () => {
    await t?.close();
    t = null;
});

async function signedIn(settings: Record<string, unknown> = {}) {
    t = await startTestServer(settings);
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    const headers = { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' };
    const server = t;
    const call = async <T>(method: string, route: string, body?: unknown): Promise<{ status: number; body: T }> => {
        const response = await fetch(`${server.url}${route}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: response.status, body: (await response.json()) as T };
    };
    return { t: server, call };
}

const account = {
    name: 'Ada',
    email: 'ada@example.com',
    servers: { imap: null, smtp: null, caldav: 'https://dav.example.com/ada/' },
    uses: ['calendar'],
    password: 'calendar-app-password'
};

describe('System → Vault', () => {
    it('needs signing in', async () => {
        t = await startTestServer();
        expect((await fetch(`${t.url}/system/vault`)).status).toBe(401);
    });

    it('adds an account (a module that is off noted, not failed), shows it without its secret, deletes and restores it', async () => {
        const { t, call } = await signedIn();
        const added = await call<VaultSaved>('POST', '/system/vault/account', account);
        expect(added.status).toBe(200);
        expect(added.body.id).toBe('ada');
        expect(added.body.tried).toMatchObject({ ok: true, checks: [{ key: 'system.vault.tryModuleOff', params: { use: 'calendar' } }] });

        const view = await call<VaultView>('GET', '/system/vault');
        expect(view.body).toMatchObject({
            state: { locked: false, passphrase: false },
            accounts: [{ id: 'ada', email: 'ada@example.com', uses: ['calendar'], signIn: 'password' }],
            importable: [],
            ignored: []
        });
        const page = await call<VaultAccountPage>('GET', '/system/vault/ada');
        expect(page.body.account.name).toBe('Ada');
        expect(JSON.stringify(view.body) + JSON.stringify(page.body)).not.toContain('calendar-app-password');
        // Nor in the database, as written.
        expect(JSON.stringify(await t.server.db.vault.account.findOne('ada'))).not.toContain('calendar-app-password');

        expect((await call('POST', '/system/vault/account', { ...account, name: 'Other' })).body).toMatchObject({ key: 'api.vault.duplicateEmail' });
        expect((await call('POST', '/system/vault/account', { ...account, email: 'b@example.com', name: 'B', servers: { imap: null, smtp: null, caldav: null } })).body).toMatchObject({
            key: 'api.vault.noCalendarServer'
        });
        expect((await call('POST', '/system/vault/account', { ...account, email: 'b@example.com', name: 'B', password: undefined })).body).toMatchObject({ key: 'api.vault.passwordMissing' });

        // A change without a password keeps it, and keeps the version before.
        expect((await call<VaultSaved>('PUT', '/system/vault/account/ada', { ...account, password: undefined, name: 'Ada work' })).body.id).toBe('ada');
        expect(await t.server.model.vault.vault.password('ada', 'dav.example.com')).toBe('calendar-app-password');
        expect((await call<VaultAccountPage>('GET', '/system/vault/ada')).body.account.history).toEqual([{ version: 0, at: expect.any(String), why: 'changed' }]);
        expect((await call('POST', '/system/vault/ada/restore', { version: 0 })).status).toBe(200);
        expect((await call<VaultAccountPage>('GET', '/system/vault/ada')).body.account.name).toBe('Ada');

        expect((await call('DELETE', '/system/vault/ada')).status).toBe(200);
        expect((await call<VaultView>('GET', '/system/vault')).body).toMatchObject({ accounts: [], deleted: [{ id: 'ada' }] });
        expect((await call('POST', '/system/vault/ada/restore', {})).status).toBe(200);
        expect((await call<VaultView>('GET', '/system/vault')).body.accounts).toHaveLength(1);
        expect((await call('GET', '/system/vault/nobody')).status).toBe(404);
    });

    // scrypt at its real cost: each passphrase takes about half a second.
    it('sets a passphrase, locks, refuses while locked, unlocks, and waits after 5 wrong tries', { timeout: 60_000 }, async () => {
        const { call } = await signedIn();
        await call('POST', '/system/vault/account', account);
        expect((await call('PUT', '/system/vault/passphrase', { passphrase: 'short' })).body).toMatchObject({ key: 'api.vault.weakPassphrase' });
        expect((await call('POST', '/system/vault/lock')).body).toMatchObject({ key: 'api.vault.noPassphrase' });
        expect((await call('PUT', '/system/vault/passphrase', { passphrase: 'correct horse battery' })).status).toBe(200);
        expect((await call('POST', '/system/vault/lock')).status).toBe(200);

        const locked = await call<VaultView>('GET', '/system/vault');
        expect(locked.body.state).toMatchObject({ locked: true, passphrase: true });
        expect(locked.body.accounts.map((item) => item.id)).toEqual(['ada']);
        const refused = await call('POST', '/system/vault/account', { ...account, email: 'b@example.com', name: 'B' });
        expect(refused).toMatchObject({ status: 423, body: { key: 'api.vault.locked' } });

        expect((await call('POST', '/system/vault/unlock', { passphrase: 'wrong passphrase' })).body).toMatchObject({ key: 'api.vault.wrongPassphrase' });
        expect((await call('POST', '/system/vault/unlock', { passphrase: 'correct horse battery' })).status).toBe(200);
        expect((await call<VaultView>('GET', '/system/vault')).body.state.locked).toBe(false);

        // Changing it needs the one now; then removing it.
        expect((await call('PUT', '/system/vault/passphrase', { passphrase: 'another long passphrase' })).body).toMatchObject({ key: 'api.vault.currentNeeded' });
        expect((await call('PUT', '/system/vault/passphrase', { current: 'correct horse battery', passphrase: 'another long passphrase' })).status).toBe(200);
        expect((await call('DELETE', '/system/vault/passphrase', { current: 'another long passphrase' })).status).toBe(200);

        await call('PUT', '/system/vault/passphrase', { passphrase: 'correct horse battery' });
        await call('POST', '/system/vault/lock');
        for (let i = 0; i < 4; i++) await call('POST', '/system/vault/unlock', { passphrase: `wrong ${i}` });
        expect(await call('POST', '/system/vault/unlock', { passphrase: 'wrong 5' })).toMatchObject({ status: 429, body: { key: 'api.vault.tooManyTries' } });
        expect((await call<VaultView>('GET', '/system/vault')).body.state.lockedOutUntil).toEqual(expect.any(String));

        // Reset, for a forgotten passphrase: everything gone, open again.
        expect((await call('POST', '/system/vault/reset', { confirm: 'nope' })).status).toBe(400);
        expect((await call<{ deleted: number }>('POST', '/system/vault/reset', { confirm: 'reset' })).body.deleted).toBe(1);
        expect((await call<VaultView>('GET', '/system/vault')).body).toMatchObject({ state: { locked: false, passphrase: false }, accounts: [], deleted: [] });
    });

    it('imports the config file’s accounts by address, then says which entries to delete', async () => {
        const { call } = await signedIn({
            modules: {
                mail: { enabled: false, accounts: [{ id: 'gmail', preset: 'gmail', address: 'ada@gmail.com', auth: { password: 'the-app-password' } }] },
                calendar: { enabled: false, accounts: [{ id: 'google', preset: 'google', user: 'ada@gmail.com', auth: { password: 'the-app-password' } }] }
            }
        });
        const before = await call<VaultView>('GET', '/system/vault');
        expect(before.body.importable).toEqual([{ email: 'ada@gmail.com', name: 'gmail', uses: ['calendar', 'mail'], from: ['mail.gmail', 'calendar.google'], signIn: 'password' }]);
        expect(before.body.ignored).toEqual([]);

        const imported = await call<{ imported: VaultImported[] }>('POST', '/system/vault/account/import', {});
        expect(imported.body.imported).toEqual([{ email: 'ada@gmail.com', id: 'gmail', tried: expect.objectContaining({ ok: true }), error: null }]);
        const after = await call<VaultView>('GET', '/system/vault');
        expect(after.body.accounts).toMatchObject([{ id: 'gmail', provider: 'gmail', servers: { caldav: 'https://www.google.com/calendar/dav/ada%40gmail.com/user/' } }]);
        expect(after.body.importable).toEqual([]);
        expect(after.body.ignored).toEqual(['modules.mail.accounts: gmail (ada@gmail.com) → gmail', 'modules.calendar.accounts: google (ada@gmail.com) → gmail']);
        expect((await call('POST', '/system/vault/account/import', {})).body).toMatchObject({ key: 'api.vault.nothingToImport' });
    });

    it('offers Sign in with Google only when accounts.google is set up', async () => {
        const { call } = await signedIn();
        expect((await call<VaultView>('GET', '/system/vault')).body.google).toBe(false);
        expect((await call('POST', '/system/vault/account/google', { uses: ['mail'] })).body).toMatchObject({ key: 'api.vault.googleNotSetUp' });
    });
});
