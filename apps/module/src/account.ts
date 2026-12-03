import { ToolFailure } from './tool.ts';

// What a module sees of the connected accounts (docs/accounts.md, What a module sees): an account by id, and an access
// token for one of its scopes. The host holds the refresh tokens; a module never sees one, and keeps no token of its own.

/** What a connected account may be allowed: Gmail's IMAP and SMTP (`mail`), Google Calendar's CalDAV (`calendar`). */
export type AccountScope = 'mail' | 'calendar';

/** Every scope there is, in order. */
export const ACCOUNT_SCOPES: readonly AccountScope[] = ['mail', 'calendar'];

/** A connected account, as a module sees it. */
export interface ModuleAccount {
    /** The slug the module's settings name it by (`charbel-gmail-com`). */
    id: string;
    provider: 'google';
    email: string;
    /** What it is allowed. */
    scopes: AccountScope[];
    /** Google refused its refresh token: it needs connecting again on System → Accounts. */
    needsReconnect: boolean;
}

/** Why an account can't lend a token. */
export type AccountFailureReason = 'notFound' | 'scope' | 'reconnect' | 'notSetUp' | 'unreachable';

/**
 * An account that can't lend a token, in words the model can pass on. A `ToolFailure`, so a tool that lets it through
 * fails with them.
 */
export class AccountFailure extends ToolFailure {
    readonly reason: AccountFailureReason;

    constructor(reason: AccountFailureReason, message: string) {
        super(message);
        this.name = 'AccountFailure';
        this.reason = reason;
    }
}

/** `host.accounts`: the connected accounts, lent to a module. */
export interface ModuleAccounts {
    /** The account, or null when there is none by that id. */
    get(id: string): Promise<ModuleAccount | null>;
    /**
     * An access token for that scope (about an hour long; ask each time, it is kept and fetched again when it is about to
     * expire). `fresh`: fetched again now, once, after a `401`. Throws an `AccountFailure`.
     */
    token(id: string, scope: AccountScope, options?: { fresh?: boolean }): Promise<string>;
}

/** A page a module opened for the owner (the Browser's Sign in window): closed once the sign-in is done. */
export interface SignInWindow {
    close(): Promise<void>;
}
