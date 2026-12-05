import type { PluginStore, PluginVault, VaultAccount } from '@jarvis/plugin';

import { ContactsChoicesSchema, type ContactsAccount, type ContactsChoices } from './types.ts';

// Contacts' accounts (docs/contacts.md, Accounts): the Vault's that may be used for contacts and have a CardDAV address
// (docs/vault.md), each with Contacts' choice for it (which address books), kept in its store by the account's id.
// Unlike Mail's and Calendar's, there are none in the config file: Contacts came after the Vault.

/** The store's key for the choices, by the Vault's account id. */
const CHOICES_KEY = 'choices';

export interface ContactsAccountsDeps {
    vault: PluginVault;
    store: PluginStore;
}

export class ContactsAccounts {
    private readonly deps: ContactsAccountsDeps;
    private vaultAccounts: VaultAccount[] = [];
    private choices: ContactsChoices = {};

    constructor(deps: ContactsAccountsDeps) {
        this.deps = deps;
    }

    /** Reads the Vault's accounts and Contacts' choices again. */
    public async refresh(): Promise<void> {
        this.vaultAccounts = await this.deps.vault.accounts('contacts');
        this.choices = await this.read();
    }

    /** Every account Contacts uses now. */
    public list(): ContactsAccount[] {
        return this.vaultAccounts.flatMap((account): ContactsAccount[] => {
            if (!account.servers.carddav) return [];
            return [{ id: account.id, url: account.servers.carddav, user: account.user ?? account.email, signIn: account.signIn, books: [...(this.choices[account.id]?.books ?? [])] }];
        });
    }

    /** The address books chosen for one of the Vault's accounts (empty: all). */
    public booksOf(id: string): string[] {
        return [...(this.choices[id]?.books ?? [])];
    }

    /** Sets them. */
    public async choose(id: string, books: string[]): Promise<void> {
        const choices = await this.read();
        choices[id] = { books };
        await this.deps.store.set(CHOICES_KEY, choices);
        this.choices = choices;
    }

    private async read(): Promise<ContactsChoices> {
        const parsed = ContactsChoicesSchema.safeParse((await this.deps.store.get(CHOICES_KEY)) ?? {});
        return parsed.success ? parsed.data : {};
    }
}
