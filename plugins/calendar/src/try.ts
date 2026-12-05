import type { AccountCheck, PluginLogger, VaultAccount, VaultSecrets } from '@jarvis/plugin';

import { CalDav } from './caldav.ts';

// Trying an account before the Vault saves it (docs/vault.md, Adding an account): Calendar finds its calendars, changing
// nothing, and names them; or says in words what failed.

export async function tryCalendar(account: VaultAccount, vault: VaultSecrets, logger: PluginLogger, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<AccountCheck[]> {
    const url = account.servers.caldav;
    if (!url) return [{ server: 'caldav', ok: false, key: 'plugin.calendar.tryNoServer', params: {} }];
    const dav = new CalDav({ id: account.id, url, user: account.user ?? account.email, signIn: account.signIn, vault, logger, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
    try {
        const found = await dav.calendars(signal);
        return [{ server: 'caldav', ok: true, key: 'plugin.calendar.tryCalendars', params: { count: found.length, calendars: found.map((calendar) => calendar.displayName).join(', ') || '—' } }];
    } catch (error) {
        return [{ server: 'caldav', ok: false, key: 'plugin.calendar.tryFailed', params: { error: (error as Error).message } }];
    }
}
