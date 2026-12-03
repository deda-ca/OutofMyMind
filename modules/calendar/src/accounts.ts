import { supersededBy, type ModuleStore, type ModuleVault, type VaultAccount } from '@jarvis/module';

import { CalendarChoicesSchema, type CalendarAccount, type CalendarAccountEntry, type CalendarChoices, type CalendarSettings } from './types.ts';

// Calendar's accounts (docs/calendar.md, Accounts): the Vault's that may be used for calendars (docs/vault.md), each with
// Calendar's choices for it (which calendars, which remind), and those still written in the config file whose address
// isn't in the Vault yet. An entry of the config file the Vault took over is ignored (the Tools screen says to delete
// it); its id still names the Vault's account, so `default` and the event ids it gave stay good.

/** The store's key for the choices, by the Vault's account id. */
const CHOICES_KEY = 'choices';

export interface CalendarAccountsDeps {
    settings: () => CalendarSettings;
    vault: ModuleVault;
    store: ModuleStore;
}

export class CalendarAccounts {
    private readonly deps: CalendarAccountsDeps;
    private vaultAccounts: VaultAccount[] = [];
    private choices: CalendarChoices = {};

    constructor(deps: CalendarAccountsDeps) {
        this.deps = deps;
    }

    /** Reads the Vault's accounts and Calendar's choices again. */
    public async refresh(): Promise<void> {
        this.vaultAccounts = await this.deps.vault.accounts('calendar');
        const parsed = CalendarChoicesSchema.safeParse((await this.deps.store.get(CHOICES_KEY)) ?? {});
        this.choices = parsed.success ? parsed.data : {};
    }

    /** Every account Calendar uses now: the Vault's first, then the config file's not taken over. */
    public list(): CalendarAccount[] {
        const entries = this.deps.settings().accounts;
        const fromVault = this.vaultAccounts.flatMap((account): CalendarAccount[] => {
            if (!account.servers.caldav) return [];
            const taken = entries.find((entry) => this.byOf(entry)?.id === account.id);
            const chosen = this.choices[account.id] ?? { calendars: taken?.calendars ?? [], remind: taken?.remind ?? [] };
            return [
                { id: account.id, url: account.servers.caldav, user: account.user ?? account.email, auth: { vault: account.signIn }, calendars: [...chosen.calendars], remind: [...chosen.remind] }
            ];
        });
        const ids = new Set(fromVault.map((account) => account.id));
        return [...fromVault, ...entries.filter((entry) => !this.byOf(entry) && !ids.has(entry.id))];
    }

    /** The Vault's account an id names: its own, or that of a config entry it took over. */
    public aliasOf(id: string): string {
        const entry = this.deps.settings().accounts.find((item) => item.id === id);
        return (entry && this.byOf(entry)?.id) ?? id;
    }

    /** The config file's entries ignored now, and the account that took each over. */
    public ignored(): { id: string; by: string }[] {
        return this.deps.settings().accounts.flatMap((entry) => {
            const by = this.byOf(entry);
            return by ? [{ id: entry.id, by: by.name }] : [];
        });
    }

    /** Calendar's choices for one of the Vault's accounts, as it uses them now. */
    public choicesOf(id: string): { calendars: string[]; remind: string[] } {
        const account = this.list().find((item) => item.id === id);
        return { calendars: account?.calendars ?? [], remind: account?.remind ?? [] };
    }

    /** Sets them. */
    public async choose(id: string, choice: { calendars?: string[]; remind?: string[] }): Promise<void> {
        const parsed = CalendarChoicesSchema.safeParse((await this.deps.store.get(CHOICES_KEY)) ?? {});
        const choices = parsed.success ? parsed.data : {};
        const now = choices[id] ?? this.choicesOf(id);
        choices[id] = { calendars: choice.calendars ?? now.calendars, remind: choice.remind ?? now.remind };
        await this.deps.store.set(CHOICES_KEY, choices);
        this.choices = choices;
    }

    private byOf(entry: CalendarAccountEntry): VaultAccount | null {
        return supersededBy({ addresses: [entry.user], account: 'account' in entry.auth ? entry.auth.account : null }, this.vaultAccounts);
    }
}
