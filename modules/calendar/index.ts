import { defineModule } from '@jarvis/module';

import { CalendarSettingsSchema } from './src/types.ts';

// 📅 Calendar (docs/calendar.md), a module (docs/modules.md). This file stays light: tsdav, ical.js and the rest are
// imported only when it is on.

export default defineModule({
    id: 'calendar',
    name: 'Calendar',
    icon: '📅',
    description:
        'Your calendars over CalDAV (Google through a connected account, iCloud, Fastmail, any server): what’s on, finding an event, free time, adding, moving and deleting events (deleting asks), and reminders before events (docs/calendar.md).',
    enabledByDefault: false,
    settings: CalendarSettingsSchema,
    need: ['calendar'],
    async create(host) {
        const { Calendars } = await import('./src/calendars.ts');
        const { CalendarProvider } = await import('./src/provider.ts');
        const { CalendarStore } = await import('./src/store.ts');
        const { Reminders } = await import('./src/reminders.ts');
        const calendars = new Calendars({ settings: host.settings, accounts: host.accounts, logger: host.logger, changed: host.changed });
        const store = new CalendarStore(host.store);
        const reminders = new Reminders({ calendars, settings: host.settings, store, notify: host.notify, logger: host.logger });
        // The calendars are looked up now, so the instructions name them from the first reply; then the reminders start.
        calendars.refresh().catch(() => undefined);
        reminders.start();
        return {
            provider: new CalendarProvider({ logger: host.logger, settings: host.settings, calendars, store }),
            // A saved config file: the accounts changed are looked up again now (the rest read their settings on use).
            reload: () => void calendars.refresh().catch(() => undefined),
            stop: async () => reminders.stop()
        };
    }
});
