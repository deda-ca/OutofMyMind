import { supersededBy, type ModuleStore, type ModuleVault, type VaultAccount } from '@jarvis/module';

import { MailChoicesSchema, resolveAccount, type MailAccount, type MailChoices, type MailSettings } from './types.ts';

// Mail's accounts (docs/mail.md, Accounts): the Vault's that may be used for mail (docs/vault.md), each with Mail's own
// choice for it (watch), and those still written in the config file whose address isn't in the Vault yet. An entry of
// the config file whose address is in the Vault is ignored, and the Tools screen says to delete it; its id still finds
// the Vault's account, so the email ids it gave stay good.

/** The store's key for the choices, by the Vault's account id. */
const CHOICES_KEY = 'choices';

export interface MailAccountsDeps {
    settings: () => MailSettings;
    vault: ModuleVault;
    store: ModuleStore;
}

/** A config file entry the Vault's account took the place of. */
export interface IgnoredEntry {
    id: string;
    address: string;
    by: string;
}

export class MailAccounts {
    private readonly deps: MailAccountsDeps;
    /** The Vault's mail accounts, as last read (`refresh`: on start, and on `vault.changed`). */
    private vaultAccounts: VaultAccount[] = [];
    private choices: MailChoices = {};

    constructor(deps: MailAccountsDeps) {
        this.deps = deps;
    }

    /** Reads the Vault's accounts and Mail's choices again. */
    public async refresh(): Promise<void> {
        this.vaultAccounts = await this.deps.vault.accounts('mail');
        const parsed = MailChoicesSchema.safeParse((await this.deps.store.get(CHOICES_KEY)) ?? {});
        this.choices = parsed.success ? parsed.data : {};
    }

    /** Every account Mail uses now: the Vault's first, then the config file's not taken over. */
    public list(): MailAccount[] {
        const entries = this.deps.settings().accounts;
        const fromVault = this.vaultAccounts.flatMap((account) => {
            if (!account.servers.imap || !account.servers.smtp) return [];
            const taken = entries.find((entry) => this.byOf(entry)?.id === account.id);
            const watch = this.choices[account.id]?.watch ?? taken?.watch ?? true;
            return [
                {
                    id: account.id,
                    address: account.email,
                    ...(account.fromName ? { name: account.fromName } : taken?.name ? { name: taken.name } : {}),
                    ...(account.user ? { user: account.user } : {}),
                    imap: { ...account.servers.imap },
                    smtp: { ...account.servers.smtp },
                    auth: { vault: account.signIn },
                    watch
                } satisfies MailAccount
            ];
        });
        const ids = new Set(fromVault.map((account) => account.id));
        const fromConfig = entries.filter((entry) => !this.byOf(entry) && !ids.has(entry.id)).map(resolveAccount);
        return [...fromVault, ...fromConfig];
    }

    /** The Vault's account for an id the model gave: its own, or that of a config entry it took over. */
    public aliasOf(id: string): string {
        const entry = this.deps.settings().accounts.find((item) => item.id === id);
        return (entry && this.byOf(entry)?.id) ?? id;
    }

    /** The config file's entries ignored now, and the account that took each over. */
    public ignored(): IgnoredEntry[] {
        return this.deps.settings().accounts.flatMap((entry) => {
            const by = this.byOf(entry);
            return by ? [{ id: entry.id, address: entry.address, by: by.name }] : [];
        });
    }

    /** Whether the account is the Vault's (it waits while the Vault is locked). */
    public isVault(account: MailAccount): boolean {
        return 'vault' in account.auth;
    }

    /** Mail's choice for one of the Vault's accounts. */
    public watchOf(id: string): boolean {
        return this.list().find((account) => account.id === id)?.watch ?? true;
    }

    /** Sets whether the Vault's account is watched. */
    public async setWatch(id: string, watch: boolean): Promise<void> {
        const parsed = MailChoicesSchema.safeParse((await this.deps.store.get(CHOICES_KEY)) ?? {});
        const choices = parsed.success ? parsed.data : {};
        choices[id] = { watch };
        await this.deps.store.set(CHOICES_KEY, choices);
        this.choices = choices;
    }

    private byOf(entry: MailSettings['accounts'][number]): VaultAccount | null {
        return supersededBy({ addresses: [entry.address, entry.user], account: 'account' in entry.auth ? entry.auth.account : null }, this.vaultAccounts);
    }
}
