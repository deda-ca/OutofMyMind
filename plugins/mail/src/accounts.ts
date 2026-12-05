import type { PluginStore, PluginVault, VaultAccount } from '@jarvis/plugin';

import { mailAccountOf } from './try.ts';
import { MailChoicesSchema, type MailAccount, type MailChoices } from './types.ts';

// Mail's accounts (docs/mail.md, Accounts): the Vault's that may be used for mail (docs/vault.md), each with Mail's own
// choice for it (watch).

/** The store's key for the choices, by the Vault's account id. */
const CHOICES_KEY = 'choices';

export interface MailAccountsDeps {
    vault: PluginVault;
    store: PluginStore;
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

    /** Every account Mail uses now: the Vault's with both an IMAP and an SMTP server. */
    public list(): MailAccount[] {
        return this.vaultAccounts.flatMap((account) => mailAccountOf(account, this.choices[account.id]?.watch ?? true) ?? []);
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
}
