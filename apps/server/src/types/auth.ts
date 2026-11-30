import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';

/** The sign-in body. */
export const CredentialSchema = z.object({
    /** The user's email address. */
    email: z.email().trim().toLowerCase(),
    /** The password, exactly as typed: not trimmed. */
    password: z.string().min(1).max(64),
    /** Keep the sign-in after the browser closes. */
    rememberMe: z.boolean().optional().default(false)
});

export type Credential = z.infer<typeof CredentialSchema>;

/** The change-password body. `minLength` is `auth.password.minLength`. */
export const PasswordChangeSchema = (minLength: number) =>
    z.object({
        currentPassword: z.string().min(1).max(64),
        newPassword: z.string().min(minLength).max(64)
    });

export type PasswordChange = z.infer<ReturnType<typeof PasswordChangeSchema>>;

// The records the database keeps. Each schema is the one definition of its record: the type is inferred from it, and the
// database stores and restores it through it (`IsoDate` fields are `Date`s in memory and ISO strings in the file).

/** The one user. Name and email come from the config file at every start; the password is a salted PBKDF2 hash. */
export const UserSchema = z.object({
    _id: IdSchema,
    email: z.string().min(1),
    firstName: z.string(),
    lastName: z.string(),
    passwordSalt: z.string().min(1),
    passwordHash: z.string().min(1),
    createdAt: IsoDate,
    passwordChangedAt: IsoDate,
    lastLoginAt: IsoDate.nullable()
});

export type User = z.infer<typeof UserSchema>;

/** A signing key: an RSA key pair. The private key is encrypted with the key encryption secret (a separate file). */
export const CryptoKeySchema = z.object({
    _id: IdSchema,
    algorithm: z.literal('RS256'),
    publicKey: z.string().min(1),
    privateKey: z.string().min(1),
    createdAt: IsoDate
});

export type CryptoKey = z.infer<typeof CryptoKeySchema>;

/** A sign-in. Kept in the database, and in memory while the server runs. */
export const SessionSchema = z.object({
    _id: IdSchema,
    _userId: IdSchema,
    /** The SHA-256 of the session id in the cookie. The id itself is never kept, so a leaked database can't be replayed. */
    hashId: z.string().min(1),
    ipAddress: z.string(),
    userAgent: z.string(),
    createdAt: IsoDate,
    expireAt: IsoDate
});

export type Session = z.infer<typeof SessionSchema>;

/** The signed-in user, as the API returns it: the user without the password. */
export type UserProfile = Pick<User, '_id' | 'email' | 'firstName' | 'lastName'>;

/** What the session id in the cookie holds. */
export interface SessionToken {
    /** Expiry, ms. */
    exp: number;
    /** Random, so two ids are never alike. */
    rnd: string;
}
