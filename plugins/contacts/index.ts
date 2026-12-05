import { definePlugin } from '@jarvis/plugin';

import { ContactsSettingsSchema } from './src/types.ts';

// 📇 Contacts (docs/contacts.md), a plugin (docs/plugins.md). This file stays light: tsdav and the rest are imported only
// when it is on.

export default definePlugin({
    id: 'contacts',
    name: 'Contacts',
    icon: '📇',
    description:
        'Your address books over CardDAV, from the accounts on System → Vault with Contacts ticked (Google, iCloud, Fastmail, any server): finding a contact by name, email or number, reading one, and adding, changing and deleting contacts, each asked first (docs/contacts.md).',
    enabledByDefault: false,
    setup: 'Needs an account in the Vault with Contacts ticked (often the mail account: add contacts to its uses when adding it): turn Contacts on first (plugins.contacts.enabled), then vault__add_account. default names the address book new contacts go in. It works when settings__check plugins.contacts finds the address books.',
    settings: ContactsSettingsSchema,
    // Its accounts, and a password or a Google token for them (docs/vault.md).
    vault: { uses: ['contacts'], scopes: ['contacts'] },
    async create(host) {
        const { ContactsAccounts } = await import('./src/accounts.ts');
        const { AddressBooks } = await import('./src/books.ts');
        const { ContactsProvider } = await import('./src/provider.ts');
        const { ContactsStore } = await import('./src/store.ts');
        const { tryContacts } = await import('./src/try.ts');
        const accounts = new ContactsAccounts({ vault: host.vault, store: host.store });
        await accounts.refresh();
        const books = new AddressBooks({ settings: host.settings, accounts, vault: host.vault, logger: host.logger, changed: host.changed });
        // The address books are looked up now, so the instructions name them from the first reply.
        books.refresh().catch(() => undefined);
        // The Vault's accounts read again when one is added, changed or deleted, or it is unlocked; while it is locked,
        // they wait (their lookups fail at once, without the network).
        const again = () =>
            void accounts
                .refresh()
                .then(() => books.refresh())
                .catch((error: unknown) => host.logger.warn({ error }, `Contacts couldn’t take the Vault’s change: ${(error as Error).message}`));
        host.events.on('vault.changed', again);
        host.events.on('vault.unlocked', again);
        host.events.on('vault.locked', () => host.changed());
        return {
            provider: new ContactsProvider({ logger: host.logger, settings: host.settings, books, store: new ContactsStore(host.store) }),
            accounts: {
                try: (account, secrets, signal) => tryContacts(account, secrets, host.logger, signal),
                choices: async (account) => {
                    if (!account.servers.carddav) return [];
                    const chosen = accounts.booksOf(account.id);
                    const found = await books.available(account.id, AbortSignal.timeout(30_000)).catch(() => null);
                    const options = [...new Set([...(found ?? []), ...chosen])];
                    return [{ key: 'books', label: 'plugin.contacts.choiceBooks', kind: 'set', value: chosen, options, noneMeans: 'plugin.contacts.choiceBooksAll' }];
                },
                choose: async (account, values) => {
                    if (!Array.isArray(values.books)) return;
                    await accounts.choose(
                        account.id,
                        values.books.filter((item): item is string => typeof item === 'string')
                    );
                    await books.refresh();
                }
            }
        };
    }
});
