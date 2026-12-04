import crypto from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';

import { ipKeyGenerator } from 'express-rate-limit';

import { type Logger, JWT, JwtError, type JwtToken, AppError, StatusCode, generateId, expiresIn } from '../utility/index.ts';
import { CredentialSchema, PasswordChangeSchema, type Credential, type PasswordChange, type RequestContext, type Session, type User, type UserProfile } from '../types/index.ts';
import type { Config } from '../config.ts';
import type { Database } from '../db/index.ts';
import { AuthKeys } from './auth-keys.ts';
import { AuthLockout } from './auth-lockout.ts';
import { AuthSessions } from './auth-sessions.ts';

/** The auth part of the configuration. */
export type AuthConfig = Config['auth'];

/** What every auth class receives. */
export interface AuthContext {
    config: AuthConfig;
    logger: Logger;
    db: Database;
}

/** Password hashing parameters (PBKDF2). */
const PASSWORD_KEY_DEFAULTS = { iterations: 600_000, keyLength: 32, digest: 'sha512', saltBytes: 16 } as const;

const pbkdf2 = promisify(crypto.pbkdf2);

/** A hashed password: the salt and the hash, both hex. */
export interface PasswordHash {
    passwordSalt: string;
    passwordHash: string;
}

/** How often the expired sessions and lock counts are dropped. */
const CLEAN_INTERVAL_MS = 60 * 60_000;

/**
 * How long a link token lasts: a film watched with a pause or two. The browser asks for more of the file as it plays,
 * each time with the token; the page asks for a new one if a request is refused.
 */
const LINK_TOKEN_TTL = '6h';

/** The backstop lock's one key: every address together. */
const ALL_ADDRESSES = '*';

/** IPv6 addresses are locked by their /56, as the rate limiter counts them: one machine often has many. */
const IPV6_SUBNET = 56;

/** What gets hashed when the email isn't the user's, so a wrong email takes as long to refuse as a wrong password. */
const NO_ONE = { passwordSalt: crypto.randomBytes(16).toString('hex'), passwordHash: crypto.randomBytes(32).toString('hex') };

/**
 * Authentication for the one user, who is also the admin: there are no roles, permissions or tenants.
 *
 * - The user: name and email from the config file, password hash in the database. Created on the first start.
 * - Sign-in makes a session (in memory) and sets its id as a cookie. With the cookie, `refresh` issues a short-lived
 *   access token, an RS256 JWT, which the API requires as a bearer token.
 * - The signing key is in the database. See AuthKeys.
 */
export class AuthModel {
    private readonly config: AuthConfig;
    private readonly logger: Logger;
    private readonly db: Database;
    readonly keys: AuthKeys;
    readonly sessions: AuthSessions;
    /** Wrong passwords by the address that sent them (`maxTries`). */
    private readonly lockout: AuthLockout;
    /** Wrong passwords from every address together (`maxTriesAll`): guessing spread over many addresses. */
    private readonly lockoutAll: AuthLockout;
    private timer: NodeJS.Timeout | null = null;

    constructor(ctx: AuthContext) {
        this.config = ctx.config;
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.keys = new AuthKeys(ctx);
        this.sessions = new AuthSessions(ctx);
        this.lockout = new AuthLockout(ctx.config.password.maxTries, ctx.config.password.lockTimeout);
        this.lockoutAll = new AuthLockout(ctx.config.password.maxTriesAll, ctx.config.password.lockTimeout);
    }

    /** Makes sure the user and the signing key exist, loads the sessions, and starts the hourly clean-up. The database must be connected. */
    public async start(): Promise<void> {
        await this.ensureUser();
        await this.keys.start();
        await this.sessions.start();
        this.timer = setInterval(() => this.clean(), CLEAN_INTERVAL_MS);
        this.timer.unref();
    }

    /** Stops the clean-up. */
    public stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    /** Drops expired sessions and old lock counts. */
    private clean(): void {
        this.lockout.clean();
        this.lockoutAll.clean();
        this.sessions
            .deleteExpired()
            .then((deleted) => deleted > 0 && this.logger.info({ deleted }, 'Deleted expired sessions'))
            .catch((error: unknown) => this.logger.error({ err: error }, 'Could not delete the expired sessions'));
    }

    /**
     * Creates the user when there is none, from `auth.user` in the config, with a generated password written to
     * `.admin-password` (mode 600) before the user is saved, so the password is never lost. When there is a user, the
     * email and names in the config are applied to it, so the config is where they're changed.
     */
    private async ensureUser(): Promise<void> {
        const { email, firstName, lastName } = this.config.user;
        const stored = (await this.db.auth.user.findAll())[0];

        if (!stored) {
            if (email == null) {
                this.logger.warn('There is no user and auth.user.email is not set: nobody can sign in. Set it in the config file and restart.');
                return;
            }
            const password = crypto.randomBytes(18).toString('base64url');
            fs.writeFileSync(this.config.adminPasswordFile, `${email}\n${password}\n`, { mode: 0o600 });
            const { passwordSalt, passwordHash } = await AuthModel.hashPassword(password);
            const now = new Date();
            await this.db.auth.user.insertOne({ _id: generateId(), email, firstName, lastName, passwordSalt, passwordHash, createdAt: now, passwordChangedAt: now, lastLoginAt: null });
            this.logger.info({ email }, `Created the user. Their password is in ${this.config.adminPasswordFile}: sign in, change it, delete the file.`);
            return;
        }

        if (email != null && (stored.email !== email || stored.firstName !== firstName || stored.lastName !== lastName)) {
            await this.db.auth.user.replaceOne({ ...stored, email, firstName, lastName });
            this.logger.info({ email }, 'Updated the user from the config file.');
        }
    }

    /** The user's profile. */
    private profileOf(user: User): UserProfile {
        return { _id: user._id, email: user.email, firstName: user.firstName, lastName: user.lastName };
    }

    /**
     * Signs in with the email and password and creates a session. A wrong email and a wrong password get the same
     * `401 invalidCredentials` and take as long. `maxTries` wrong passwords from one address lock that address for
     * `lockTimeout`, and `maxTriesAll` from any addresses lock every address (`429 accountLocked`); a locked sign-in
     * isn't checked at all, so guessing can't go on. Sessions already signed in are never affected.
     */
    public async signIn(input: unknown, ipAddress: string, userAgent: string): Promise<{ sessionId: string; session: Session; profile: UserProfile }> {
        const credential: Credential = CredentialSchema.parse(input);
        const { email } = credential;
        if (this.isLocked(ipAddress)) throw new AppError(StatusCode.TooManyRequests, 'api.auth.accountLocked');

        const user = await this.db.auth.user.findOneByEmail(email);
        // Always hash, so a wrong email takes as long as a wrong password.
        const valid = await AuthModel.verifyPassword(credential.password, user ?? NO_ONE);
        if (!user || !valid) {
            if (this.failed(ipAddress)) throw new AppError(StatusCode.TooManyRequests, 'api.auth.accountLocked');
            throw new AppError(StatusCode.Unauthorized, 'api.auth.invalidCredentials');
        }
        this.lockout.clear(AuthModel.lockKey(ipAddress));

        const result = await this.sessions.create(user._id, ipAddress, userAgent);
        await this.db.auth.user.updateLastLoginAt(user._id, new Date());
        return { ...result, profile: this.profileOf(user) };
    }

    /** The key an address is locked by: the address, or an IPv6 address's /56. */
    private static lockKey(ipAddress: string): string {
        return ipAddress ? ipKeyGenerator(ipAddress, IPV6_SUBNET) : '';
    }

    /** Whether a password from the address isn't checked now: the address is locked, or every address is. */
    private isLocked(ipAddress: string): boolean {
        return this.lockout.isLocked(AuthModel.lockKey(ipAddress)) || this.lockoutAll.isLocked(ALL_ADDRESSES);
    }

    /** Counts a wrong password from the address, for its lock and the backstop. Returns true when either locks. */
    private failed(ipAddress: string): boolean {
        const address = this.lockout.fail(AuthModel.lockKey(ipAddress));
        const all = this.lockoutAll.fail(ALL_ADDRESSES);
        const minutes = Math.round(this.config.password.lockTimeout / 60_000);
        if (address) this.logger.warn({ ipAddress, minutes }, 'Sign-in locked for this address after too many wrong passwords');
        if (all) this.logger.warn({ ipAddress, minutes }, 'Sign-in locked for every address after too many wrong passwords from all of them');
        return address || all;
    }

    /** Ends the session of the cookie's id. Access tokens already issued stay valid until they expire. */
    public async signOut(sessionId: string | undefined): Promise<void> {
        await this.sessions.delete(sessionId);
    }

    /** The profile of the session in the cookie. `401 notSignedIn` without one. */
    public async profile(sessionId: string | undefined): Promise<UserProfile> {
        const session = this.sessions.get(sessionId);
        const user = session ? await this.db.auth.user.findOne(session._userId) : null;
        if (!session || !user) throw new AppError(StatusCode.Unauthorized, 'api.auth.notSignedIn');
        return this.profileOf(user);
    }

    /**
     * Issues an access token for the session in the cookie. A session used from another user agent is ended (a stolen
     * cookie rarely comes with the same one).
     */
    public async refresh(sessionId: string | undefined, userAgent: string): Promise<{ jwt: string }> {
        const session = this.sessions.get(sessionId);
        const user = session ? await this.db.auth.user.findOne(session._userId) : null;
        if (!session || !user) throw new AppError(StatusCode.Unauthorized, 'api.auth.invalidSession');
        if (session.userAgent !== userAgent) {
            this.logger.warn({ sessionId: session._id }, 'Session used from a different user agent; ended');
            await this.sessions.delete(sessionId);
            throw new AppError(StatusCode.Unauthorized, 'api.auth.invalidSession');
        }

        const key = this.keys.getActive();
        const token = JWT.encode(
            { typ: 'access', kid: key._id, alg: 'RS256' },
            { jti: generateId(), sid: session._id, sub: user._id, iss: this.config.token.issuer, iat: new Date(), exp: expiresIn(this.config.token.accessTokenExpiresIn) },
            key.privateKeyObject
        );
        if (token instanceof JwtError) throw new AppError(StatusCode.ServerError, 'api.auth.signingFailed', { cause: token });
        return { jwt: token.jwt };
    }

    /** Whether the `Authorization` header holds a valid access token: `authenticate` as a yes or no, for a public route that says more to the user. */
    public async isSignedIn(authHeader: string | undefined | null): Promise<boolean> {
        if (!authHeader) return false;
        return this.authenticate(authHeader).then(
            () => true,
            (error: unknown) => {
                if (error instanceof AppError) return false;
                throw error;
            }
        );
    }

    /**
     * Checks the `Authorization: Bearer <jwt>` header and returns who is calling. The token must be ours, unexpired,
     * for the user, and for a session that still exists, so signing out (or a password change, which ends the other
     * sessions) ends access within a request, not after the token's ten minutes.
     */
    public async authenticate(authHeader: string | undefined | null): Promise<RequestContext> {
        if (typeof authHeader !== 'string' || authHeader.trim() === '') throw new AppError(StatusCode.Unauthorized, 'api.auth.missingToken');
        const [scheme, jwt] = authHeader.trim().split(/\s+/);
        if (!jwt || scheme?.toLowerCase() !== 'bearer') throw new AppError(StatusCode.Unauthorized, 'api.auth.missingToken');
        return this.verify(jwt, 'access', {});
    }

    /**
     * A link token: lets a URL open one thing (`resource`, such as `file:clips/talk.mp4`) without the `Authorization`
     * header, which a `<video src>` can't send (docs/auth.md, Link tokens). Its own type (`typ: link`), so it is never
     * taken as an access token, and only for that resource; for the caller's session, so signing out ends it too.
     */
    public linkToken(ctx: RequestContext, resource: string): { token: string; expireAt: Date } {
        const key = this.keys.getActive();
        const expireAt = expiresIn(LINK_TOKEN_TTL);
        const token = JWT.encode(
            { typ: 'link', kid: key._id, alg: 'RS256' },
            { jti: generateId(), sid: ctx.sessionId, sub: ctx.userId, iss: this.config.token.issuer, iat: new Date(), exp: expireAt, res: resource },
            key.privateKeyObject
        );
        if (token instanceof JwtError) throw new AppError(StatusCode.ServerError, 'api.auth.signingFailed', { cause: token });
        return { token: token.jwt, expireAt };
    }

    /** Checks a link token for `resource`: `401 api.auth.missingToken` without one, `401 api.auth.invalidToken` for a wrong one. */
    public async checkLink(jwt: string | undefined, resource: string): Promise<RequestContext> {
        if (!jwt) throw new AppError(StatusCode.Unauthorized, 'api.auth.missingToken');
        return this.verify(jwt, 'link', { res: resource });
    }

    /**
     * A token of type `typ` with the claims `expected`: ours, unexpired, for the user, and for a session that still
     * exists, so signing out (or a password change, which ends the other sessions) ends access within a request.
     */
    private async verify(jwt: string, typ: 'access' | 'link', expected: Record<string, string>): Promise<RequestContext> {
        const token = JWT.decode(jwt);
        if (token instanceof JwtError) throw new AppError(StatusCode.Unauthorized, 'api.auth.invalidToken');
        const key = this.keys.get(token.header.kid);
        if (!key) throw new AppError(StatusCode.Unauthorized, 'api.auth.invalidToken');
        const result = JWT.isValid(token, { typ, kid: key._id, alg: 'RS256' }, { iss: this.config.token.issuer, ...expected }, key.publicKeyObject);
        if (result instanceof JwtError) throw new AppError(StatusCode.Unauthorized, 'api.auth.invalidToken');

        const { sub, sid } = token.payload;
        if (sub == null || sid == null || !this.sessions.has(sid) || (await this.db.auth.user.findOne(sub)) == null) throw new AppError(StatusCode.Unauthorized, 'api.auth.invalidToken');
        return { userId: sub, sessionId: sid, expireAt: token.payload.exp };
    }

    /**
     * Sets a new password: the current one must be right (a wrong one counts toward the lock, like at sign-in). Every
     * other session is ended, so other devices sign in again; the caller's stays.
     */
    public async changePassword(ctx: RequestContext, input: unknown, ipAddress: string): Promise<void> {
        const { currentPassword, newPassword }: PasswordChange = PasswordChangeSchema(this.config.password.minLength).parse(input);
        const user = await this.db.auth.user.findOne(ctx.userId);
        if (!user) throw new AppError(StatusCode.Unauthorized, 'api.auth.invalidToken');

        if (this.isLocked(ipAddress)) throw new AppError(StatusCode.TooManyRequests, 'api.auth.accountLocked');
        if (!(await AuthModel.verifyPassword(currentPassword, user))) {
            if (this.failed(ipAddress)) throw new AppError(StatusCode.TooManyRequests, 'api.auth.accountLocked');
            throw new AppError(StatusCode.Forbidden, 'api.auth.wrongPassword');
        }
        this.lockout.clear(AuthModel.lockKey(ipAddress));

        const { passwordSalt, passwordHash } = await AuthModel.hashPassword(newPassword);
        await this.db.auth.user.replaceOne({ ...user, passwordSalt, passwordHash, passwordChangedAt: new Date() });
        const ended = await this.sessions.deleteOthers(ctx.sessionId);
        this.logger.info({ ended }, 'Password changed');
    }

    ///////////////////////////////////
    // Helper functions
    ///////////////////////////////////

    /**
     * Hashes the password with the given salt, or a new random one. Runs on the libuv thread pool, so the event loop keeps
     * serving other requests while it works.
     */
    public static async hashPassword(password: string, salt?: string): Promise<PasswordHash> {
        const pbkdf = PASSWORD_KEY_DEFAULTS;
        const passwordSalt = salt ?? crypto.randomBytes(pbkdf.saltBytes).toString('hex');
        const passwordHash = (await pbkdf2(password, passwordSalt, pbkdf.iterations, pbkdf.keyLength, pbkdf.digest)).toString('hex');
        return { passwordSalt, passwordHash };
    }

    /** Whether the password matches the stored hash, compared in constant time. */
    public static async verifyPassword(password: string, stored: PasswordHash): Promise<boolean> {
        const { passwordHash } = await AuthModel.hashPassword(password, stored.passwordSalt);
        const actual = Buffer.from(passwordHash, 'hex');
        const expected = Buffer.from(stored.passwordHash, 'hex');
        if (expected.length !== actual.length) return false;
        return crypto.timingSafeEqual(actual, expected);
    }
}
