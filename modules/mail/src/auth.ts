import { ToolFailure, VaultFailure, type VaultSecrets } from '@jarvis/module';

import type { MailAccount } from './types.ts';

// Signing in to an account's servers: an account of the Vault, with its password (given by the Vault only for its own
// servers) or a Google token (XOAUTH2). And the failures in words for the model.

/** Why mail couldn't be had, in words the model can pass on. */
export class MailFailure extends ToolFailure {
    /** The account couldn't be reached or signed in to: the Tools screen shows it on the account. */
    readonly connection: boolean;

    constructor(message: string, connection = false) {
        super(message);
        this.name = 'MailFailure';
        this.connection = connection;
    }
}

/** What a connection signs in with. */
export type Credentials = { user: string; pass: string } | { user: string; accessToken: string };

/**
 * The account's credentials for one of its servers: its password, or an access token (`fresh`: fetched again, after the
 * server refused the last one). Throws the Vault's `VaultFailure` when it can't give them (locked, the wrong server).
 */
export async function credentials(account: MailAccount, vault: VaultSecrets, server: 'imap' | 'smtp', fresh = false): Promise<Credentials> {
    const user = account.user ?? account.address;
    if (account.signIn === 'google') return { user, accessToken: await vault.token(account.id, 'mail', fresh ? { fresh: true } : undefined) };
    return { user, pass: await vault.password(account.id, account[server].host) };
}

/** Whether the account signs in with a token, which may be fetched again once when it is refused. */
export function usesToken(account: MailAccount): boolean {
    return account.signIn === 'google';
}

/** Whether a failure is the Vault's (locked, or a Google sign-in to do again). */
export function isVaultFailure(error: unknown): error is VaultFailure {
    return error instanceof VaultFailure;
}

/** The words for a sign-in refused. */
export function signInRefused(account: MailAccount, server: string, detail?: string): MailFailure {
    const how =
        account.signIn === 'google' ? 'Sign in with Google again on System → Vault, with Mail ticked' : 'Check its password on System → Vault (Gmail, iCloud and Fastmail need an app password)';
    return new MailFailure(`Signing in to ${account.id}’s ${server} server was refused${detail ? ` (${detail})` : ''}. ${how}.`, true);
}

/** The words for a server that couldn't be reached. */
export function unreachable(account: MailAccount, server: 'IMAP' | 'SMTP', host: string, detail: string): MailFailure {
    return new MailFailure(`${account.id}’s ${server} server (${host}) couldn’t be reached: ${detail}.`, true);
}
