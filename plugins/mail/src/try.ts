import type { AccountCheck, PluginLogger, VaultAccount, VaultSecrets } from '@jarvis/plugin';

import { connectImap } from './imap.ts';
import { verifySmtp } from './smtp.ts';
import type { MailAccount } from './types.ts';

// Trying an account before the Vault saves it (docs/vault.md, Adding an account): Mail signs in to its IMAP server and
// counts the inbox (read-only), and signs in to its SMTP server, sending nothing. What failed is said in words.

/** The Vault's account as Mail would use it. */
export function mailAccountOf(account: VaultAccount, watch = false): MailAccount | null {
    if (!account.servers.imap || !account.servers.smtp) return null;
    return {
        id: account.id,
        address: account.email,
        ...(account.fromName ? { name: account.fromName } : {}),
        ...(account.user ? { user: account.user } : {}),
        imap: { ...account.servers.imap },
        smtp: { ...account.servers.smtp },
        signIn: account.signIn,
        watch
    };
}

export async function tryMail(account: VaultAccount, vault: VaultSecrets, logger: PluginLogger, signal: AbortSignal): Promise<AccountCheck[]> {
    const mail = mailAccountOf(account);
    if (!mail) return [{ server: 'imap', ok: false, key: 'plugin.mail.tryNoServers', params: {} }];
    const failed = (server: 'imap' | 'smtp', error: unknown): AccountCheck => ({
        server,
        ok: false,
        key: 'plugin.mail.tryFailed',
        params: { server: server.toUpperCase(), error: (error as Error).message ?? String(error) }
    });
    const imap = async (): Promise<AccountCheck> => {
        try {
            const client = await connectImap(mail, { vault, logger }, { disableAutoIdle: true }, signal);
            try {
                const status = await client.status('INBOX', { messages: true });
                return { server: 'imap', ok: true, key: 'plugin.mail.tryInbox', params: { count: (status && status.messages) || 0, host: mail.imap.host } };
            } finally {
                await client.logout().catch(() => client.close());
            }
        } catch (error) {
            return failed('imap', error);
        }
    };
    const smtp = async (): Promise<AccountCheck> => {
        try {
            await verifySmtp(mail, vault, signal);
            return { server: 'smtp', ok: true, key: 'plugin.mail.trySmtp', params: { host: mail.smtp.host } };
        } catch (error) {
            return failed('smtp', error);
        }
    };
    return Promise.all([imap(), smtp()]);
}
