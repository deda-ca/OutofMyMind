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
        const { Activity } = await import('./src/activity.ts');
        const { Panel } = await import('./src/panel.ts');
        const browser = new Chromium({ logger: host.logger, dataDir: host.dataDir, settings: host.settings, changed: host.changed });
        // Downloaded when turned on, not at the first call: the Tools screen shows how far along it is.
        browser.install().catch(() => undefined);
        const activity = new Activity();
        // The Browser panel (Assistant → Browser): frames of the tab in use, and your clicks and keys back.
        const panel = new Panel({ logger: host.logger, browser, activity });
        return {
            provider: new BrowserProvider({ logger: host.logger, settings: host.settings, browser, notify: host.notify, activity, publish: host.publish }),
            socket: (socket) => panel.connect(socket),
            stop: async () => {
                await panel.stop();
                await browser.stop();
            },
            beforeBackup: () => browser.saveSignIns(),
            // Connecting an account (docs/accounts.md): Google's page in the Sign in window, with Jarvis's own profile.
            // Not without a screen, nor while Chromium downloads: the Accounts screen opens it then.
            signInPage: async (url) => (browser.canShow() && browser.status().phase !== 'downloading' ? browser.signIn({ url }) : null)
        };
    }
});
