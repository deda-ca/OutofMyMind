import type { AccountCheck, PluginLogger, VaultAccount, VaultSecrets } from '@jarvis/plugin';

import { describeBook } from './books.ts';
import { CardDav } from './carddav.ts';

// Trying an account before the Vault saves it (docs/vault.md, Adding an account): Contacts finds its address books and
// counts their contacts, changing nothing, and names them; or says what failed, with the server's own answer (its HTTP
// status and message), so a refusal is clear on the screen.

export async function tryContacts(account: VaultAccount, vault: VaultSecrets, logger: PluginLogger, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<AccountCheck[]> {
    const url = account.servers.carddav;
    if (!url) return [{ server: 'carddav', ok: false, key: 'plugin.contacts.tryNoServer', params: {} }];
    const dav = new CardDav({ id: account.id, url, user: account.user ?? account.email, signIn: account.signIn, vault, logger, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
    try {
        const found = await dav.books(signal);
        const described = await Promise.all(found.map(async (book) => describeBook({ ...book, account: account.id, name: book.displayName }, (await dav.list(book.url, signal)).length)));
        return [{ server: 'carddav', ok: true, key: 'plugin.contacts.tryBooks', params: { count: found.length, books: described.join(', ') || '—' } }];
    } catch (error) {
        logger.warn({ account: account.id, url, reason: (error as Error).message }, 'Trying an account for Contacts failed.');
        return [{ server: 'carddav', ok: false, key: 'plugin.contacts.tryFailed', params: { error: (error as Error).message } }];
    }
}
