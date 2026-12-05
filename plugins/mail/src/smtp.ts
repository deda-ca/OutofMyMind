import nodemailer from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';

import type { VaultSecrets } from '@jarvis/plugin';

import { MailFailure, credentials, signInRefused, unreachable, usesToken } from './auth.ts';
import { TIMEOUT_MS } from './imap.ts';
import type { MailAccount } from './types.ts';

// Sending (nodemailer): the account's SMTP server, on 465 with TLS or 587 with STARTTLS, signed in with its password or
// XOAUTH2. Only mail__send calls this, after the owner allowed it.

/** nodemailer's options for the account's server. */
function transportFor(account: MailAccount, auth: Awaited<ReturnType<typeof credentials>>): SMTPTransport.Options {
    const { host, port, security } = account.smtp;
    return {
        host,
        port,
        secure: security === 'tls',
        requireTLS: security === 'starttls',
        ignoreTLS: security === 'none',
        auth: 'pass' in auth ? { user: auth.user, pass: auth.pass } : { type: 'OAuth2', user: auth.user, accessToken: auth.accessToken },
        connectionTimeout: TIMEOUT_MS,
        greetingTimeout: TIMEOUT_MS,
        socketTimeout: TIMEOUT_MS
    };
}

/**
 * Sends the email; the addresses the server refused while it took the others. A Google token that is refused is fetched again once. Throws a `MailFailure` with the
 * server's answer (an address refused), or the abort when `signal` was aborted (whether it went is then unknown).
 */
export async function sendMail(account: MailAccount, vault: VaultSecrets, mail: Mail.Options, signal: AbortSignal): Promise<{ rejected: string[] }> {
    for (let attempt = 0; ; attempt++) {
        const auth = await credentials(account, vault, 'smtp', attempt > 0);
        signal.throwIfAborted();
        const transport = nodemailer.createTransport(transportFor(account, auth));
        const abort = () => transport.close();
        signal.addEventListener('abort', abort, { once: true });
        try {
            const info = await transport.sendMail(mail);
            // Some addresses refused, the others taken: it went to those.
            return { rejected: ((info.rejected ?? []) as (string | { address: string })[]).map((item) => (typeof item === 'string' ? item : item.address)) };
        } catch (error) {
            signal.throwIfAborted();
            const failure = error as { code?: string; response?: string; responseCode?: number; message?: string };
            if (failure.code === 'EAUTH') {
                if (usesToken(account) && attempt === 0) continue;
                throw signInRefused(account, 'SMTP', failure.response);
            }
            if (failure.code === 'EENVELOPE' || failure.code === 'EMESSAGE' || (failure.responseCode && failure.responseCode >= 400))
                throw new MailFailure(`${account.id}’s SMTP server refused to send it: ${failure.response ?? failure.message}. Nothing was sent.`);
            if (failure.code && ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ETLS', 'EPROTOCOL'].includes(failure.code))
                throw unreachable(account, 'SMTP', account.smtp.host, failure.message ?? failure.code);
            throw error;
        } finally {
            signal.removeEventListener('abort', abort);
            transport.close();
        }
    }
}

/**
 * Signs in to the account's SMTP server and out again, sending nothing (an account being tried, docs/vault.md). Throws
 * a `MailFailure` in words, or the Vault's failure.
 */
export async function verifySmtp(account: MailAccount, vault: VaultSecrets, signal: AbortSignal): Promise<void> {
    const auth = await credentials(account, vault, 'smtp');
    signal.throwIfAborted();
    const transport = nodemailer.createTransport(transportFor(account, auth));
    const abort = () => transport.close();
    signal.addEventListener('abort', abort, { once: true });
    try {
        await transport.verify();
    } catch (error) {
        signal.throwIfAborted();
        const failure = error as { code?: string; response?: string; message?: string };
        if (failure.code === 'EAUTH') throw signInRefused(account, 'SMTP', failure.response);
        throw unreachable(account, 'SMTP', account.smtp.host, failure.message ?? failure.code ?? 'no answer');
    } finally {
        signal.removeEventListener('abort', abort);
        transport.close();
    }
}
