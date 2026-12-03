import { describe, expect, test } from 'vitest';
import type { AccountListView } from '@jarvis/api';
import { accountScreen, asksLine, scopesLine } from '../src/pages/system/common/account.ts';

describe('System → Accounts', () => {
    test('says what an account allows, and what Connect asks for', () => {
        expect(scopesLine(['mail', 'calendar'])).toBe('Allows: Mail, Calendar');
        expect(scopesLine([])).toContain('Allows nothing yet');
        expect(asksLine(['calendar'])).toBe('Connect asks for: Calendar.');
        expect(asksLine([])).toContain('Connect only signs in');
    });

    test('tells the bubble the accounts by address, and which need connecting again', () => {
        const view: AccountListView = {
            accounts: [
                { id: 'ada-example-com', provider: 'google', email: 'ada@example.com', scopes: ['mail'], connectedAt: '2026-12-03T10:00:00.000Z', usedAt: null, error: 'invalidGrant', modules: [] }
            ],
            providers: { google: true },
            scopes: ['mail'],
            signIn: null
        };
        expect(accountScreen(view)).toEqual({ app: 'account', title: 'Accounts', view: 'ada@example.com: Allows: Mail (Google no longer accepts Jarvis’s access: connect it again.)' });
        expect(accountScreen({ ...view, accounts: [] }).view).toBe('No account is connected.');
    });
});
