import type { AccountCheck, ModuleLogger, VaultAccount, VaultSecrets } from '@jarvis/module';

import { CalDav } from './caldav.ts';

// Trying an account before the Vault saves it (docs/vault.md, Adding an account): Calendar finds its calendars, changing
// nothing, and names them; or says in words what failed.

export async function tryCalendar(account: VaultAccount, vault: VaultSecrets, logger: ModuleLogger, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<AccountCheck[]> {
    const url = account.servers.caldav;
    if (!url) return [{ server: 'caldav', ok: false, key: 'module.calendar.tryNoServer', params: {} }];
    const dav = new CalDav({ id: account.id, url, user: account.user ?? account.email, auth: { vault: account.signIn }, vault, logger, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
    try {
        const found = await dav.calendars(signal);
        return [{ server: 'caldav', ok: true, key: 'module.calendar.tryCalendars', params: { count: found.length, calendars: found.map((calendar) => calendar.displayName).join(', ') || '—' } }];
    } catch (error) {
        return [{ server: 'caldav', ok: false, key: 'module.calendar.tryFailed', params: { error: (error as Error).message } }];
    }
}
