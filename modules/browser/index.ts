import path from 'node:path';

import { defineModule } from '@jarvis/module';

import { BrowserSettingsSchema } from './src/types.ts';

// 🧭 Browser (docs/browser.md), a module (docs/modules.md). This file stays light: playwright-core and the browser code are
// imported only when the module is on.

export default defineModule({
    id: 'browser',
    name: 'Browser',
    icon: '🧭',
    description:
        'Jarvis’s own Chromium, downloaded into the data folder when turned on, with its own profile you sign in to: it opens pages, reads them, clicks and types, and hands over to you for sign-ins and CAPTCHAs (docs/browser.md).',
    enabledByDefault: false,
    settings: BrowserSettingsSchema,
    // The downloaded Chromium and the profile (mostly caches) are left out of the backups; sign-ins.json is kept.
    backupExclude: ['chromium', 'profile', 'cdp.json'],
    async create(host) {
        // playwright-core reads where its browsers are when it is first imported: Jarvis's own folder, before that.
        process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(host.dataDir, 'chromium');
        const { Chromium } = await import('./src/chromium.ts');
        const { BrowserProvider } = await import('./src/provider.ts');
        const browser = new Chromium({ logger: host.logger, dataDir: host.dataDir, settings: host.settings, changed: host.changed });
        // Downloaded when turned on, not at the first call: the Tools screen shows how far along it is.
        browser.install().catch(() => undefined);
        return {
            provider: new BrowserProvider({ logger: host.logger, settings: host.settings, browser, notify: host.notify }),
            stop: () => browser.stop(),
            beforeBackup: () => browser.saveSignIns()
        };
    }
});
