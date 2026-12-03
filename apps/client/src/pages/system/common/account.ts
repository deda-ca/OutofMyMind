import type { AccountListView, AccountScope, ScreenContext } from '@jarvis/api';
import { t } from '../../../i18n/index.ts';

// System → Accounts (docs/accounts.md): what the page says, kept out of the .vue file so it is tested.

/** A scope's name on the screen. */
export function scopeName(scope: AccountScope): string {
    return scope === 'mail' ? t('system.account.scopeMail') : t('system.account.scopeCalendar');
}

/** What an account allows, as a line. */
export function scopesLine(scopes: readonly AccountScope[]): string {
    return scopes.length ? t('system.account.scopes', { scopes: scopes.map(scopeName).join(', ') }) : t('system.account.noScopes');
}

/** What Connect asks for now (the scopes of the modules that are on). */
export function asksLine(scopes: readonly AccountScope[]): string {
    return scopes.length ? t('system.account.asks', { scopes: scopes.map(scopeName).join(', ') }) : t('system.account.asksNothing');
}

/** What the bubble is told the page shows: the accounts by address, never a token (the page has none). */
export function accountScreen(view: AccountListView): ScreenContext {
    const lines = view.accounts.map((account) => `${account.email}: ${scopesLine(account.scopes)}${account.error ? ` (${t('system.account.errorInvalidGrant')})` : ''}`);
    return { app: 'account', title: t('menu.item.account'), view: (lines.length ? lines.join('\n') : t('system.account.empty')).slice(0, 2000) };
}
