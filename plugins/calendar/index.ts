import { definePlugin } from '@jarvis/plugin';

import { CalendarSettingsSchema } from './src/types.ts';

// 📅 Calendar (docs/calendar.md), a plugin (docs/plugins.md). This file stays light: tsdav, ical.js and the rest are
// imported only when it is on.

export default definePlugin({
    id: 'calendar',
    name: 'Calendar',
    icon: '📅',
    description:
        'Your calendars over CalDAV, from the accounts on System → Vault (Google, iCloud, Fastmail, any server): what’s on, finding an event, free time, adding, moving and deleting events (deleting asks), and reminders before events (docs/calendar.md).',
    enabledByDefault: false,
    setup: 'Needs an account in the Vault with Calendar ticked (often the mail account: add calendar to its uses when adding it): turn Calendar on first (plugins.calendar.enabled), then vault__add_account. default names the calendar new events go in; reminders come before events as their defaults. It works when settings__check plugins.calendar lists the calendars.',
    settings: CalendarSettingsSchema,
    // Its accounts, and a password or a Google token for them (docs/vault.md).
    vault: { uses: ['calendar'], scopes: ['calendar'] },
    async create(host) {
        const { CalendarAccounts } = await import('./src/accounts.ts');
        const { Calendars } = await import('./src/calendars.ts');
        const { CalendarProvider } = await import('./src/provider.ts');
        const { CalendarStore } = await import('./src/store.ts');
        const { Reminders } = await import('./src/reminders.ts');
        const { tryCalendar } = await import('./src/try.ts');
        const accounts = new CalendarAccounts({ vault: host.vault, store: host.store });
        await accounts.refresh();
        const calendars = new Calendars({ settings: host.settings, accounts, vault: host.vault, logger: host.logger, changed: host.changed });
        const store = new CalendarStore(host.store);
        const reminders = new Reminders({ calendars, settings: host.settings, store, notify: host.notify, logger: host.logger });
        // The calendars are looked up now, so the instructions name them from the first reply; then the reminders start.
        calendars.refresh().catch(() => undefined);
        reminders.start();
        // The Vault's accounts read again when one is added, changed or deleted, or it is unlocked: their calendars looked
        // up again and the reminders fetched. While it is locked, they wait (their lookups fail at once, without the network).
        const again = () =>
            void accounts
                .refresh()
                .then(() => calendars.refresh())
                .then(() => reminders.run())
                .catch((error: unknown) => host.logger.warn({ error }, `Calendar couldn’t take the Vault’s change: ${(error as Error).message}`));
        host.events.on('vault.changed', again);
        host.events.on('vault.unlocked', again);
        host.events.on('vault.locked', () => host.changed());
        return {
            provider: new CalendarProvider({ logger: host.logger, settings: host.settings, calendars, store }),
            // A saved config file: the calendars are looked up again now (the rest read their settings on use).
            reload: () => void calendars.refresh().catch(() => undefined),
            stop: async () => reminders.stop(),
            accounts: {
                try: (account, secrets, signal) => tryCalendar(account, secrets, host.logger, signal),
                choices: async (account) => {
                    if (!account.servers.caldav) return [];
                    const chosen = accounts.choicesOf(account.id);
                    const found = await calendars.available(account.id, AbortSignal.timeout(30_000)).catch(() => null);
                    const options = [...new Set([...(found ?? []), ...chosen.calendars, ...chosen.remind.filter((name) => name !== '*')])];
                    const remind = chosen.remind.includes('*') ? options : chosen.remind;
                    return [
                        { key: 'calendars', label: 'plugin.calendar.choiceCalendars', kind: 'set', value: chosen.calendars, options, noneMeans: 'plugin.calendar.choiceCalendarsAll' },
                        { key: 'remind', label: 'plugin.calendar.choiceRemind', kind: 'set', value: remind, options, noneMeans: 'plugin.calendar.choiceRemindNone' }
                    ];
                },
                choose: async (account, values) => {
                    const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined);
                    const calendarsChosen = list(values.calendars);
                    const remind = list(values.remind);
                    await accounts.choose(account.id, { ...(calendarsChosen ? { calendars: calendarsChosen } : {}), ...(remind ? { remind } : {}) });
                    await calendars.refresh();
                    reminders.run();
                }
            }
        };
    }
});
