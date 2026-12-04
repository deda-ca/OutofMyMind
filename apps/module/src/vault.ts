import { ToolFailure } from './tool.ts';

// What a module sees of the Vault (docs/vault.md, What the Browser and the modules get): the accounts of the uses it
// declares, without their secrets, and a secret only for one of the account's own servers. The host holds the secrets and
// checks the use, the scope and the server each time, so a module can't reach another's accounts or send a password
// anywhere else. A module's own secrets (a bot token) are the Vault's too, as `host.secrets`, only the ones it declares.

/** What an account may be used for: Mail (IMAP and SMTP), Calendar (CalDAV), Contacts (CardDAV). Also the scopes of a Google sign-in. */
export type VaultUse = 'mail' | 'calendar' | 'contacts';

/** Every use there is, in order. */
export const VAULT_USES: readonly VaultUse[] = ['mail', 'calendar', 'contacts'];

/**
 * What a module may have of the Vault: `vault` on its definition (docs/modules.md, The definition). Without it, nothing:
 * every account, password and token is refused, and it hears none of the Vault's events.
 */
export interface ModuleVaultAccess {
    /** The uses whose accounts it may list, and ask a password or a token for. */
    uses: readonly VaultUse[];
    /** The Google scopes it may ask a token for. None: no token. */
    scopes?: readonly VaultUse[];
}

/**
 * A secret of the module's own (Telegram's bot token): declared on its definition (`secrets`), typed by the owner on its
 * card on the Tools screen, kept in the Vault as an API key (docs/vault.md, A module's secrets). Never shown again.
 */
export interface ModuleSecretDefinition {
    /** A slug, unique in the module: `bot-token`. */
    name: string;
    /** An i18n key for its label: `module.telegram.botToken`. */
    label: string;
    /** An i18n key for the line under it: where to get it. */
    hint?: string;
}

/**
 * `host.secrets`: the module's own secrets, only those it declares (`secrets` on its definition). A name it didn't declare
 * fails with a `VaultFailure` `notAllowed`; a locked Vault, with `locked` (a `vault.unlocked` event says when to try again).
 */
export interface ModuleSecrets {
    /** The secret, or null when the owner hasn't typed one. Throws `locked` while the Vault is locked. */
    get(name: string): Promise<string | null>;
    /** Keeps it (a module moving a secret from the config file into the Vault). Throws `locked` while the Vault is locked. */
    set(name: string, value: string): Promise<void>;
}

/** How a connection is made safe: TLS from the start, STARTTLS after connecting, or none (a server on this machine only). */
export type ServerSecurity = 'tls' | 'starttls' | 'none';

/** A mail server: IMAP or SMTP. */
export interface MailServer {
    host: string;
    port: number;
    security: ServerSecurity;
}

/** An account's servers, each optional: an account may be mail only, or calendar only. */
export interface VaultServers {
    imap: MailServer | null;
    smtp: MailServer | null;
    /** The CalDAV address (a principal, a calendar home, or a server's root). */
    caldav: string | null;
    /** The CardDAV address (an address book, an address book home, a principal, or a server's root). */
    carddav: string | null;
}

/** Who the account is with, as found: only for what the screen says and which sign-ins it offers. */
export type VaultProvider = 'gmail' | 'icloud' | 'fastmail' | 'outlook' | 'other';

/** An account, as a module sees it: never its secret. */
export interface VaultAccount {
    /** A slug: what the module's tools and the model call it (`gmail`). */
    id: string;
    name: string;
    email: string;
    /** The name mail is sent with. */
    fromName: string | null;
    /** The sign-in name, when it isn't the address. */
    user: string | null;
    provider: VaultProvider;
    servers: VaultServers;
    uses: VaultUse[];
    /** How it signs in: a password (an app password, or the server's), or Sign in with Google (a token). */
    signIn: 'password' | 'google';
    /** Google refused its sign-in: it needs signing in again on System → Vault. */
    needsReconnect: boolean;
}

/** Why the Vault can't give a secret. */
export type VaultFailureReason = 'locked' | 'notFound' | 'badHost' | 'scope' | 'reconnect' | 'notSetUp' | 'unreachable' | 'notAllowed';

/**
 * The Vault can't give a secret, in words the model can pass on ("The Vault is locked: ask … to unlock it"). A
 * `ToolFailure`, so a tool that lets it through fails with them.
 */
export class VaultFailure extends ToolFailure {
    readonly reason: VaultFailureReason;

    constructor(reason: VaultFailureReason, message: string) {
        super(message);
        this.name = 'VaultFailure';
        this.reason = reason;
    }
}

/** How an account's sign-in is had: a password for one of its servers, or an access token. */
export interface VaultSecrets {
    /** The account's password, only for one of its servers' hosts. Throws a `VaultFailure`. */
    password(account: string, host: string): Promise<string>;
    /**
     * An access token, for an account that signs in with Google (about an hour long; ask each time). `fresh`: fetched
     * again now, once, after a `401`. Throws a `VaultFailure`.
     */
    token(account: string, scope: VaultUse, options?: { fresh?: boolean }): Promise<string>;
}

/**
 * `host.vault`: the accounts of the uses a module declares, and their secrets for their own servers. Anything else (a use
 * or a scope it didn't declare, an account of another use) fails with a `VaultFailure` `notAllowed`.
 */
export interface ModuleVault extends VaultSecrets {
    /** The accounts for `use`, one it declared, deleted ones left out. Known while the Vault is locked too (not secret). */
    accounts(use: VaultUse): Promise<VaultAccount[]>;
    /** Whether the Vault is locked now: secrets fail until it is unlocked (a `vault.unlocked` event). */
    locked(): boolean;
}

/** A page a module opened for the owner (the Browser's Sign in window): closed once the sign-in is done. */
export interface SignInWindow {
    close(): Promise<void>;
}

/** One check of an account being tried (docs/vault.md, Adding an account): a server signed in to, and what it found. */
export interface AccountCheck {
    /** Which server: `imap`, `smtp`, `caldav`, `carddav`. */
    server: string;
    ok: boolean;
    /** Its text, in the module's i18n (`module.mail.tryInbox`), with `params`. */
    key: string;
    params: Record<string, string | number>;
}

/** A choice a module keeps for one account (docs/vault.md, Two kinds of entry): Mail's watch, Calendar's calendars. */
export type AccountChoice =
    | { key: string; label: string; kind: 'bool'; value: boolean }
    /** Some of `options` (none: as `noneMeans` says). */
    | { key: string; label: string; kind: 'set'; value: string[]; options: string[]; noneMeans: string };

/** What a module offers for the Vault's accounts: trying one before it is saved, and its choices on the account's page. */
export interface ModuleAccountHooks {
    /** Signs in to the account's servers for this module with `secrets` (the account as typed, not yet saved), changing nothing. */
    try?(account: VaultAccount, secrets: VaultSecrets, signal: AbortSignal): Promise<AccountCheck[]>;
    /** Its choices for an account, with their labels (i18n keys). */
    choices?(account: VaultAccount): Promise<AccountChoice[]>;
    /** Sets them: by key, as `choices` gives them. Unknown keys are ignored. */
    choose?(account: VaultAccount, values: Record<string, boolean | string[]>): Promise<void>;
}

/**
 * The Vault's account that takes the place of an account written in the config file (docs/vault.md, The accounts in
 * `config.jsonc` today): the one with its address (or its sign-in name, when that is an address), or the one its
 * `{ "account": "<id>" }` names. Null: the config entry is still used. Jarvis never rewrites the config file; the entry is
 * only ignored, and a notice says to delete it.
 */
export function supersededBy(entry: { addresses: readonly (string | null | undefined)[]; account?: string | null }, accounts: readonly VaultAccount[]): VaultAccount | null {
    if (entry.account) {
        const named = accounts.find((account) => account.id === entry.account);
        if (named) return named;
    }
    const addresses = entry.addresses.filter((address): address is string => Boolean(address && address.includes('@'))).map((address) => address.trim().toLowerCase());
    return accounts.find((account) => addresses.includes(account.email.toLowerCase())) ?? null;
}
