import { AccountFailure, ToolFailure, type ModuleAccounts } from '@jarvis/module';

import type { MailAccount } from './types.ts';

// Signing in to an account's servers: with its password, or a connected account's token (XOAUTH2, docs/accounts.md), and
// the failures in words for the model.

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
 * The account's credentials: its password, or an access token from the connected account it names (`fresh`: fetched
 * again, after the server refused the last one). Throws the host's `AccountFailure` when the account can't lend one.
 */
export async function credentials(account: MailAccount, accounts: ModuleAccounts, fresh = false): Promise<Credentials> {
    if ('password' in account.auth) return { user: account.user ?? account.address, pass: account.auth.password };
    const id = account.auth.account;
    const accessToken = await accounts.token(id, 'mail', fresh ? { fresh: true } : undefined);
    // XOAUTH2 signs in as the Google account itself, whatever address the mail is sent from.
    const user = account.user ?? (await accounts.get(id))?.email ?? account.address;
    return { user, accessToken };
}

/** Whether the account signs in with a connected account's token, which may be fetched again once when it is refused. */
export function usesToken(account: MailAccount): boolean {
    return 'account' in account.auth;
}

/** Whether a failure is the connected account's (it needs connecting again, or isn't allowed mail). */
export function isAccountFailure(error: unknown): error is AccountFailure {
    return error instanceof AccountFailure;
}

/** The words for a sign-in refused. */
export function signInRefused(account: MailAccount, server: string, detail?: string): MailFailure {
    const how = usesToken(account) ? 'Check that the connected account is allowed Mail (System → Accounts: connect it again with Mail on)' : 'Check its password in .env (Gmail needs an app password)';
    return new MailFailure(`Signing in to ${account.id}’s ${server} server was refused${detail ? ` (${detail})` : ''}. ${how}.`, true);
}

/** The words for a server that couldn't be reached. */
export function unreachable(account: MailAccount, server: 'IMAP' | 'SMTP', host: string, detail: string): MailFailure {
    return new MailFailure(`${account.id}’s ${server} server (${host}) couldn’t be reached: ${detail}.`, true);
}
