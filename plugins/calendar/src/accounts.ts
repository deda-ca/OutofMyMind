import type { PluginStore, PluginVault, VaultAccount } from '@jarvis/plugin';

import { CalendarChoicesSchema, type CalendarAccount, type CalendarChoices } from './types.ts';

// Calendar's accounts (docs/calendar.md, Accounts): the Vault's that may be used for calendars (docs/vault.md), each with
// Calendar's choices for it (which calendars, which remind).

/** The store's key for the choices, by the Vault's account id. */
const CHOICES_KEY = 'choices';

export interface CalendarAccountsDeps {
    vault: PluginVault;
    store: PluginStore;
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

    /** Every account Calendar uses now: the Vault's with a CalDAV server. */
    public list(): CalendarAccount[] {
        return this.vaultAccounts.flatMap((account): CalendarAccount[] => {
            if (!account.servers.caldav) return [];
            const chosen = this.choices[account.id] ?? { calendars: [], remind: [] };
            return [{ id: account.id, url: account.servers.caldav, user: account.user ?? account.email, signIn: account.signIn, calendars: [...chosen.calendars], remind: [...chosen.remind] }];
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
}
