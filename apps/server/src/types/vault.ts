import z from 'zod';

import type { AccountChoice } from '@jarvis/module';
import { IsoDate } from './common.ts';

// The Vault (docs/vault.md): Jarvis's accounts (mail and calendar: their servers and how they sign in), their secrets
// encrypted with the vault key, which is kept wrapped (and, with a passphrase, wrapped twice).

/** What an account may be used for. As `VaultUse` in @jarvis/module; also a Google sign-in's scopes. */
export const VaultUseSchema = z.enum(['mail', 'calendar', 'contacts']);
export type VaultUse = z.infer<typeof VaultUseSchema>;

/** Who an account is with, as found. */
export const VaultProviderSchema = z.enum(['gmail', 'icloud', 'fastmail', 'outlook', 'other']);
export type VaultProvider = z.infer<typeof VaultProviderSchema>;

/** An account's id: a slug, what the modules' tools and the model call it (`gmail`). */
export const VaultIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Expected an id: lower-case letters, digits and -');

/** A value encrypted with the vault key (`v1.<iv>.<tag>.<data>`), bound to its entry's id and its field. */
const Sealed = z.string().min(1).max(16_384);

/** A server on this machine: the only kind a connection without TLS may go to (a bridge such as Proton's). */
export function isLoopback(host: string): boolean {
    return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

export const ServerSecuritySchema = z.enum(['tls', 'starttls', 'none']);

/** An IMAP or SMTP server. */
export const MailServerSchema = z
    .object({
        host: z
            .string()
            .trim()
            .toLowerCase()
            .min(1)
            .max(253)
            .regex(/^[a-z0-9.:[\]-]+$/, 'Expected a host name'),
        port: z.int().min(1).max(65535),
        security: ServerSecuritySchema
    })
    .strict()
    .refine((server) => server.security !== 'none' || isLoopback(server.host), 'security "none" is only for a server on this machine (localhost)');
export type MailServer = z.infer<typeof MailServerSchema>;

/** A CalDAV or CardDAV address: https, or http on this machine only. */
const DavUrl = z
    .url()
    .max(500)
    .refine((value) => {
        const url = new URL(value);
        return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname));
    }, 'Expected an https:// address (http only for a server on this machine)');

/** An account's servers. `carddav` came with Contacts: an account kept before it has none. */
export const VaultServersSchema = z.object({ imap: MailServerSchema.nullable(), smtp: MailServerSchema.nullable(), caldav: DavUrl.nullable(), carddav: DavUrl.nullable().default(null) }).strict();
export type VaultServers = z.infer<typeof VaultServersSchema>;

/** Why a Google sign-in needs doing again: Google refused its refresh token (`invalid_grant`). */
export const GoogleErrorSchema = z.enum(['invalidGrant']);

/** How an account signs in, its secret sealed. */
export const VaultSignInSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('password'), password: Sealed }).strict(),
    z.object({ type: z.literal('google'), refreshToken: Sealed, scopes: z.array(VaultUseSchema), error: GoogleErrorSchema.nullable() }).strict()
]);
export type VaultSignIn = z.infer<typeof VaultSignInSchema>;

/** Why an earlier version was kept. */
export const VaultHistoryWhySchema = z.enum(['changed', 'deleted', 'restored', 'signedIn']);

/** An earlier version of an account: its fields and its sign-in (the secret in the clear), sealed as one value. Never trimmed. */
export const VaultHistorySchema = z.object({ at: IsoDate, why: VaultHistoryWhySchema, sealed: Sealed }).strict();
export type VaultHistory = z.infer<typeof VaultHistorySchema>;

/** An account, as kept in `db.json` (`vault.accounts`). */
export const VaultAccountSchema = z
    .object({
        id: VaultIdSchema,
        name: z.string().trim().min(1).max(100),
        email: z.string().trim().toLowerCase().max(320),
        fromName: z.string().trim().max(200).nullable(),
        user: z.string().trim().max(320).nullable(),
        provider: VaultProviderSchema,
        servers: VaultServersSchema,
        uses: z.array(VaultUseSchema),
        signIn: VaultSignInSchema,
        createdAt: IsoDate,
        updatedAt: IsoDate,
        /** Written at most once an hour, so the file isn't rewritten on every use. */
        usedAt: IsoDate.nullable(),
        /** Deleting marks it (docs/vault.md, Undo). */
        deletedAt: IsoDate.nullable(),
        history: z.array(VaultHistorySchema)
    })
    .strict();
export type VaultAccountRecord = z.infer<typeof VaultAccountSchema>;

/** The vault key as kept: wrapped by `SecretBox` for `vault`; with a passphrase, by a key from it (scrypt) first. */
export const VaultKeySchema = z
    .object({
        wrapped: Sealed,
        passphrase: z
            .object({ salt: z.string().min(16).max(200), n: z.int().positive(), r: z.int().positive(), p: z.int().positive() })
            .strict()
            .nullable(),
        createdAt: IsoDate
    })
    .strict();
export type VaultKeyRecord = z.infer<typeof VaultKeySchema>;

/** An earlier value of an API key, sealed. Never trimmed. */
export const VaultApiKeyHistorySchema = z.object({ at: IsoDate, sealed: Sealed }).strict();

/** An API key (docs/vault.md, API keys), as kept in `db.json` (`vault.apiKeys`): named by the engine it is for, its value sealed. */
export const VaultApiKeySchema = z
    .object({
        id: VaultIdSchema,
        value: Sealed,
        createdAt: IsoDate,
        updatedAt: IsoDate,
        /** Removing it marks it (docs/vault.md, Undo). */
        deletedAt: IsoDate.nullable(),
        history: z.array(VaultApiKeyHistorySchema)
    })
    .strict();
export type VaultApiKeyRecord = z.infer<typeof VaultApiKeySchema>;

/** A connected account from before the Vault (`accounts.accounts` in db.json): moved into the Vault on the first start. */
export const LegacyAccountSchema = z.object({
    id: z.string().max(200),
    provider: z.literal('google'),
    email: z.string().max(320),
    scopes: z.array(VaultUseSchema),
    refreshToken: z.string().max(4096),
    connectedAt: IsoDate,
    usedAt: IsoDate.nullable(),
    error: GoogleErrorSchema.nullable()
});
export type LegacyAccount = z.infer<typeof LegacyAccountSchema>;

//////////////// Routes ////////////////

/** An account's id in a route's path. */
export const VaultIdParamSchema = VaultIdSchema;

/** `POST /system/vault/discover`: an address; `ispdb`, the owner allowed asking Thunderbird's list (only the domain is sent). */
export const VaultDiscoverSchema = z.object({ email: z.email().max(320), ispdb: z.boolean().default(false) }).strict();
export type VaultDiscover = z.infer<typeof VaultDiscoverSchema>;

/**
 * An account as typed on its page. `password` absent: the account's own is kept (a change), or it signs in with Google.
 * `force`: saved without trying, or when the try failed.
 */
export const VaultAccountInputSchema = z
    .object({
        name: z.string().trim().min(1).max(100),
        email: z.email().max(320),
        fromName: z.string().trim().max(200).nullable().default(null),
        user: z.string().trim().max(320).nullable().default(null),
        provider: VaultProviderSchema.default('other'),
        servers: VaultServersSchema,
        uses: z.array(VaultUseSchema).min(1).max(3),
        password: z.string().min(1).max(1000).optional(),
        force: z.boolean().default(false)
    })
    .strict();
export type VaultAccountInput = z.infer<typeof VaultAccountInputSchema>;

/** `POST /system/vault/account/try`: an account as typed; `id`, a saved one being changed (its password, unless a new one is typed). */
export const VaultTrySchema = VaultAccountInputSchema.omit({ force: true }).extend({ id: VaultIdSchema.optional() }).strict();
export type VaultTry = z.infer<typeof VaultTrySchema>;

/** `POST /system/vault/account/import`: the config file's accounts to bring in (by address; all when left out), and whether to save one whose try failed. */
export const VaultImportSchema = z.object({ emails: z.array(z.email().max(320)).max(40).optional(), force: z.boolean().default(false) }).strict();
export type VaultImport = z.infer<typeof VaultImportSchema>;

/** `POST /system/vault/account/google`: starts Sign in with Google, for an account being added (`uses`) or one already there. */
export const VaultGoogleStartSchema = z.object({ account: VaultIdSchema.optional(), uses: z.array(VaultUseSchema).min(1).max(3) }).strict();
export type VaultGoogleStart = z.infer<typeof VaultGoogleStartSchema>;

/** A sign-in's id, in the route's path. */
export const SignInIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/** `POST /system/vault/account/google/:signIn`: the address Google's page went to, pasted from another device. */
export const VaultGoogleFinishSchema = z.object({ address: z.string().trim().min(1).max(4096) }).strict();

/** `PUT /system/vault/account/:id/choices`: a module's choices for the account. */
export const VaultChoicesSchema = z
    .object({
        module: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
        values: z.record(z.string().max(40), z.union([z.boolean(), z.array(z.string().max(300)).max(100)]))
    })
    .strict();
export type VaultChoices = z.infer<typeof VaultChoicesSchema>;

/** `POST /system/vault/:id/restore`: back from deleted, or `version` (an index in its history) for an earlier one. */
export const VaultRestoreSchema = z.object({ version: z.int().min(0).optional() }).strict();

/** The shortest passphrase. */
export const PASSPHRASE_MIN = 12;

/** `POST /system/vault/unlock`. */
export const VaultUnlockSchema = z.object({ passphrase: z.string().min(1).max(1000) }).strict();

/** `PUT /system/vault/passphrase`: set one (`current` when changing it). Its length is checked by the model (`api.vault.weakPassphrase`). */
export const VaultPassphraseSchema = z.object({ current: z.string().min(1).max(1000).optional(), passphrase: z.string().max(1000) }).strict();

/** `DELETE /system/vault/passphrase`. */
export const VaultPassphraseRemoveSchema = z.object({ current: z.string().min(1).max(1000) }).strict();

/** `POST /system/vault/reset`. */
export const VaultResetSchema = z.object({ confirm: z.literal('reset') }).strict();

//////////////// Views ////////////////

/** A module using accounts, as the screen names it. */
export interface VaultModuleView {
    id: string;
    name: string;
    icon: string;
}

/** An earlier version of an account, as listed (never its content). */
export interface VaultHistoryView {
    version: number;
    at: Date;
    why: z.infer<typeof VaultHistoryWhySchema>;
}

/** An account, as the screen shows it: never its secret. */
export interface VaultAccountView {
    id: string;
    name: string;
    email: string;
    fromName: string | null;
    user: string | null;
    provider: VaultProvider;
    servers: VaultServers;
    uses: VaultUse[];
    signIn: 'password' | 'google';
    /** Google refused its sign-in: Sign in with Google again. */
    needsReconnect: boolean;
    createdAt: Date;
    updatedAt: Date;
    usedAt: Date | null;
    deletedAt: Date | null;
    history: VaultHistoryView[];
}

/** An account from the config file that Import would bring in (one per address: Mail's and Calendar's together). */
export interface VaultImportCandidate {
    email: string;
    name: string;
    uses: VaultUse[];
    /** The config entries it comes from: `mail.gmail`, `calendar.google`. */
    from: string[];
    /** How it signs in there: a password from .env, or a connected account (already in the Vault: nothing to import). */
    signIn: 'password' | 'google';
}

/** A Sign in with Google waiting for Google's answer. */
export interface VaultSignInView {
    id: string;
    url: string;
    /** The account it signs in again, if it is one. */
    account: string | null;
    expiresAt: Date;
}

/** The lock, as the screen shows it. */
export interface VaultStateView {
    locked: boolean;
    passphrase: boolean;
    /** `vault.lockAfter` in milliseconds, or null: never by itself. */
    lockAfter: number | null;
    /** Unlocking waits until then, after too many wrong passphrases. */
    lockedOutUntil: Date | null;
}

/** `GET /system/vault`. */
export interface VaultView {
    state: VaultStateView;
    accounts: VaultAccountView[];
    deleted: VaultAccountView[];
    /** The config file's accounts not yet in the Vault (Import from the config file). */
    importable: VaultImportCandidate[];
    /** The config file's accounts ignored now that their address is in the Vault: to delete, with their .env lines. */
    ignored: string[];
    /** Whether Sign in with Google is offered (`accounts.google` is set up). */
    google: boolean;
    signIn: VaultSignInView | null;
}

/** A module's choices for an account, on its page. */
export interface VaultModuleChoices {
    module: VaultModuleView;
    choices: AccountChoice[];
}

/** `GET /system/vault/:id`: an account for its page: never its secret, and the modules' choices for it. */
export interface VaultAccountPage {
    account: VaultAccountView;
    choices: VaultModuleChoices[];
}

/** What finding the servers gave (docs/vault.md, Finding the servers). */
export interface VaultDiscovery {
    email: string;
    /** Where it was found: Jarvis's list, the domain's own settings, Thunderbird's list, DNS, or nothing. */
    source: 'list' | 'autoconfig' | 'ispdb' | 'dns' | 'none';
    provider: VaultProvider;
    /** The domain's mail is Google's or Microsoft's (Workspace, Microsoft 365), found from its MX records. */
    hostedBy: 'google' | 'microsoft' | null;
    servers: VaultServers;
    /** What was found: mail, calendar, contacts. */
    uses: VaultUse[];
    /** The sign-in name the servers want, when it isn't the address. */
    user: string | null;
    /** How it may sign in, the first the one to use. */
    signIns: ('appPassword' | 'password' | 'google')[];
    /** Where an app password is made, for the providers that need one. */
    appPasswordUrl: string | null;
    /** Nothing was found without Thunderbird's list, which wasn't allowed: the screen asks. */
    askIspdb: boolean;
}

/** One check of a try, with the module that made it. */
export interface VaultCheck {
    module: VaultModuleView | null;
    server: string;
    ok: boolean;
    key: string;
    params: Record<string, string | number>;
}

/** `POST /system/vault/account/try`, and a save that was tried. */
export interface VaultTryResult {
    ok: boolean;
    checks: VaultCheck[];
}

/** `POST /system/vault/account` and `PUT …/:id`: the account saved, and how its try went (null: not tried). */
export interface VaultSaved {
    /** Null: the try failed, and nothing was saved (Save anyway: `force`). */
    id: string | null;
    tried: VaultTryResult | null;
}

/** One account of an import. */
export interface VaultImported {
    email: string;
    /** The account's id, when it was saved. */
    id: string | null;
    tried: VaultTryResult | null;
    /** Why it wasn't brought in, as an i18n key (`api.vault.passwordMissing`). */
    error: string | null;
}

/** `POST /system/vault/account/google`'s answer. `opened`: the page opened in Jarvis's browser; else the screen opens `url`. */
export interface VaultSignInStarted {
    signIn: string;
    url: string;
    opened: boolean;
}
