import { definePlugin } from '@jarvis/plugin';

import { MailSettingsSchema } from './src/types.ts';

// 📧 Mail (docs/mail.md), a plugin (docs/plugins.md). This file stays light: imapflow, nodemailer and mailparser are
// imported only when it is on.

export default definePlugin({
    id: 'mail',
    name: 'Mail',
    icon: '📧',
    description:
        'Your email accounts through IMAP and SMTP, added on System → Vault (an app password, your server’s password, or Sign in with Google): search, read (it stays unread), mark, draft, and send on your yes every time; new mail watched and triaged into notifications (docs/mail.md).',
    enabledByDefault: false,
    setup: 'Needs an account in the Vault with Mail ticked: turn Mail on first (plugins.mail.enabled), ask for the address (and whether calendar and contacts too: Gmail, iCloud and Fastmail have both), then vault__add_account; its box asks for the password. New mail is watched and triaged by default (the account’s page on System → Vault turns it off). triage takes the owner’s own rules for what needs them. It works when settings__check plugins.mail counts the inbox.',
    settings: MailSettingsSchema,
    // Its accounts, and a password or a Google token for them (docs/vault.md).
    vault: { uses: ['mail'], scopes: ['mail'] },
    async create(host) {
        const { MailProvider } = await import('./src/provider.ts');
        const { tryMail, mailAccountOf } = await import('./src/try.ts');
        const provider = new MailProvider({
            logger: host.logger,
            settings: host.settings,
            vault: host.vault,
            store: host.store,
            ask: host.ask,
            model: () => host.model(),
            notify: host.notify,
            changed: host.changed
        });
        await provider.refresh();
        // The Vault's accounts read again when one is added, changed or deleted; watching waits while it is locked.
        const again = (what: string) => () =>
            void provider.refresh().catch((error: unknown) => host.logger.warn({ error, after: what }, `Mail couldn’t take the Vault’s change: ${(error as Error).message}`));
        host.events.on('vault.changed', again('vault.changed'));
        host.events.on('vault.unlocked', again('vault.unlocked'));
        host.events.on('vault.locked', again('vault.locked'));
        return {
            provider,
            // The config file's accounts: one added is watched, one removed stops being.
            reload: () => provider.watch(),
            stop: () => provider.stopWatching(),
            accounts: {
                try: (account, secrets, signal) => tryMail(account, secrets, host.logger, signal),
                choices: async (account) => (mailAccountOf(account) ? [{ key: 'watch', label: 'plugin.mail.choiceWatch', kind: 'bool', value: provider.mailAccounts.watchOf(account.id) }] : []),
                choose: async (account, values) => {
                    if (typeof values.watch !== 'boolean') return;
                    await provider.mailAccounts.setWatch(account.id, values.watch);
                    await provider.watch();
                    host.changed();
                }
            }
        };
    }
});
