import { describe, expect, test } from 'vitest';
import type { VaultAccountView, VaultDiscovery, VaultView } from '@jarvis/api';
import { checkLine, emptyForm, formFromAccount, formFromDiscovery, inputOf, usesLine, vaultScreen } from '../src/pages/system/common/vault.ts';

const account: VaultAccountView = {
    id: 'ada',
    name: 'Ada',
    email: 'ada@example.com',
    fromName: null,
    user: null,
    provider: 'other',
    servers: { imap: { host: 'imap.example.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.example.com', port: 465, security: 'tls' }, caldav: null, carddav: null },
    uses: ['mail'],
    signIn: 'password',
    needsReconnect: false,
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
    usedAt: null,
    deletedAt: null,
    history: []
};

describe('System → Vault', () => {
    test('says what an account is for', () => {
        expect(usesLine(['mail', 'calendar'])).toBe('For Mail, Calendar');
        expect(usesLine([])).toBe('For nothing yet');
    });

    test('shows a check with its module, in the module’s words when the catalog has them', () => {
        expect(checkLine({ module: { id: 'mail', name: 'Mail', icon: '📧' }, server: 'imap.example.com', ok: true, key: 'not.a.key', params: {} })).toBe('📧 Mail: not.a.key');
        expect(checkLine({ module: null, server: '', ok: false, key: 'system.vault.tryError', params: { error: 'refused' } })).toBe('refused');
    });

    test('tells the bubble the accounts, and nothing when locked', () => {
        const view: VaultView = {
            state: { locked: false, passphrase: false, lockAfter: null, lockedOutUntil: null },
            accounts: [account],
            deleted: [],
            importable: [],
            ignored: [],
            google: false,
            signIn: null
        };
        expect(vaultScreen(view)).toEqual({ app: 'vault', title: 'Vault', view: 'Ada <ada@example.com>: For Mail' });
        expect(vaultScreen({ ...view, state: { ...view.state, locked: true } }).view).toBe('The Vault is locked');
        expect(vaultScreen({ ...view, accounts: [] }).view).toBe('No account yet.');
    });

    test('fills the form from what was found, and sends only what is typed', () => {
        const found: VaultDiscovery = {
            email: 'ada@example.com',
            source: 'autoconfig',
            provider: 'other',
            hostedBy: null,
            servers: { imap: { host: 'imap.example.com', port: 993, security: 'tls' }, smtp: null, caldav: 'https://dav.example.com/', carddav: null },
            uses: ['mail', 'calendar'],
            user: 'ada@example.com',
            signIns: ['password'],
            appPasswordUrl: null,
            askIspdb: false
        };
        const form = formFromDiscovery({ ...emptyForm(), email: 'ada@example.com' }, found);
        expect(form).toMatchObject({ name: 'ada', user: '', mail: true, calendar: true, caldav: 'https://dav.example.com/' });
        expect(inputOf({ ...form, password: 'secret' })).toEqual({
            name: 'ada',
            email: 'ada@example.com',
            fromName: null,
            user: null,
            provider: 'other',
            servers: { imap: { host: 'imap.example.com', port: 993, security: 'tls' }, smtp: null, caldav: 'https://dav.example.com/', carddav: null },
            uses: ['mail', 'calendar'],
            password: 'secret'
        });
        // Contacts ticked: its CardDAV address is sent with it.
        expect(inputOf({ ...form, contacts: true, carddav: ' https://dav.example.com/card/ ' })).toMatchObject({
            servers: { carddav: 'https://dav.example.com/card/' },
            uses: ['mail', 'calendar', 'contacts']
        });
        // A saved account: its password not sent unless one is typed; a use unticked drops its servers.
        const saved = inputOf({ ...formFromAccount(account), calendar: true, caldav: '' });
        expect(saved).not.toHaveProperty('password');
        expect(saved.uses).toEqual(['mail', 'calendar']);
        expect(inputOf({ ...formFromAccount(account), mail: false }).servers.imap).toBeNull();
    });
});
