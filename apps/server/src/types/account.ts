import z from 'zod';

import { IsoDate } from './common.ts';

// Connected accounts (docs/accounts.md): a Google account Jarvis has been allowed into, its refresh token encrypted.

/** What an account may be allowed: Gmail (IMAP and SMTP), Google Calendar (CalDAV). As `AccountScope` in @jarvis/module. */
export const AccountScopeSchema = z.enum(['mail', 'calendar']);
export type AccountScope = z.infer<typeof AccountScopeSchema>;

/** Who the account is with. Google only, in this version. */
export const AccountProviderSchema = z.enum(['google']);
export type AccountProvider = z.infer<typeof AccountProviderSchema>;

/** An account's id: a slug made from its address (`charbel-gmail-com`), which the modules' settings name. */
export const AccountIdSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,127})$/, 'Expected an account id: lower-case letters, digits and -');

/** Why an account needs connecting again: Google refused its refresh token (`invalid_grant`). */
export const AccountErrorSchema = z.enum(['invalidGrant']);
export type AccountError = z.infer<typeof AccountErrorSchema>;

/** A connected account, as kept in `db.json`. */
export const AccountSchema = z.object({
    id: AccountIdSchema,
    provider: AccountProviderSchema,
    email: z.string().max(320),
    scopes: z.array(AccountScopeSchema),
    /** Encrypted (`SecretBox`, secrets/secrets.ts: AES-256-GCM, a key derived from the key encryption secret for `accounts`). */
    refreshToken: z.string().max(4096),
    connectedAt: IsoDate,
    /** When it last lent a token; written at most once an hour, so the file isn't rewritten on every use. */
    usedAt: IsoDate.nullable(),
    error: AccountErrorSchema.nullable()
});
export type Account = z.infer<typeof AccountSchema>;

/** `POST /system/account/connect`: a sign-in to start; `account`, to connect one again (its address hinted, its scopes kept). */
export const AccountConnectSchema = z.object({ provider: AccountProviderSchema, account: AccountIdSchema.optional() }).strict();
export type AccountConnect = z.infer<typeof AccountConnectSchema>;

/** A sign-in's id, in the route's path. */
export const SignInIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/** `POST /system/account/connect/:signIn`: the address Google's page went to, pasted from another device. */
export const AccountFinishSchema = z.object({ address: z.string().trim().min(1).max(4096) }).strict();

/** A module using an account (it asked for it since Jarvis started). */
export interface AccountModuleView {
    id: string;
    name: string;
    icon: string;
}

/** An account, as the Accounts screen shows it: never its token. */
export interface AccountView {
    id: string;
    provider: AccountProvider;
    email: string;
    scopes: AccountScope[];
    connectedAt: Date;
    usedAt: Date | null;
    error: AccountError | null;
    modules: AccountModuleView[];
}

/** A sign-in waiting for Google's answer. */
export interface SignInView {
    id: string;
    provider: AccountProvider;
    /** Google's page, to open (again) here or on another device. */
    url: string;
    /** The account being connected again, if it is one. */
    account: string | null;
    expiresAt: Date;
}

/** `GET /system/account`. */
export interface AccountListView {
    accounts: AccountView[];
    /** Which providers are set up in the config file (`accounts.google`). */
    providers: Record<AccountProvider, boolean>;
    /** What Connect asks for: the scopes of the modules that are on. */
    scopes: AccountScope[];
    /** The sign-in waiting, if one is. */
    signIn: SignInView | null;
}

/** `POST /system/account/connect`'s answer. `opened`: the page opened in Jarvis's browser; else the screen opens `url`. */
export interface SignInStarted {
    signIn: string;
    url: string;
    opened: boolean;
}
