import { defineModule } from '@jarvis/module';

import { MailSettingsSchema } from './src/types.ts';

// 📧 Mail (docs/mail.md), a module (docs/modules.md). This file stays light: imapflow, nodemailer and mailparser are
// imported only when it is on.

export default defineModule({
    id: 'mail',
    name: 'Mail',
    icon: '📧',
    description:
        'Your email accounts through IMAP and SMTP, each with a password from .env or a connected account: search, read (it stays unread), mark, draft, and send on your yes every time; new mail watched and triaged into notifications (docs/mail.md).',
    enabledByDefault: false,
    settings: MailSettingsSchema,
    // A Google account connected on System → Accounts is asked for mail (IMAP and SMTP with XOAUTH2).
    need: ['mail'],
    async create(host) {
        const { MailProvider } = await import('./src/provider.ts');
        const provider = new MailProvider({
            logger: host.logger,
            settings: host.settings,
            accounts: host.accounts,
            store: host.store,
            ask: host.ask,
            model: () => host.model(),
            notify: host.notify,
            changed: host.changed
        });
        await provider.watch();
        return {
            provider,
            // An account added is watched, one removed stops being.
            reload: () => provider.watch(),
            stop: () => provider.stopWatching()
        };
    }
});
