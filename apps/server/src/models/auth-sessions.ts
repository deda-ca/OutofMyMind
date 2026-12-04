import crypto from 'node:crypto';

import { type Logger, generateId, expiresIn } from '../utility/index.ts';
import type { Id, Session, SessionToken } from '../types/index.ts';
import type { Database } from '../db/index.ts';
import type { AuthContext } from './auth.ts';

/** The most sign-ins kept. A new one past it ends the oldest, so the database can't grow however often someone signs in. */
export const MAX_SESSIONS = 20;

/**
 * The sign-ins. They're kept in the database so a restart doesn't sign anyone out, and in memory, which every read uses:
 * they are loaded on `start()` and every change is written through. Each is found by the SHA-256 of its session id (the
 * cookie), so the id itself is never kept anywhere.
 */
export class AuthSessions {
    private readonly db: Database;
    private readonly logger: Logger;
    private readonly signingSecret: string;
    private readonly lifetime: number;

    /** Sessions by the hash of their id. */
    private readonly cache = new Map<string, Session>();

    constructor(ctx: AuthContext) {
        this.db = ctx.db;
        this.logger = ctx.logger;
        this.signingSecret = ctx.config.sessionIdSigningSecret;
        this.lifetime = ctx.config.token.refreshTokenExpiresIn;
    }

    /** Drops the sessions that expired while the server was off, then loads the rest. */
    async start(): Promise<void> {
        await this.deleteExpired();
        for (const session of await this.db.auth.session.findAll()) this.cache.set(session.hashId, session);
        if (this.cache.size > 0) this.logger.info({ sessions: this.cache.size }, 'Loaded the sessions');
    }

    /** Creates a session for the user. `sessionId` is what goes in the cookie. */
    async create(userId: Id, ipAddress: string, userAgent: string): Promise<{ session: Session; sessionId: string }> {
        const expireAt = expiresIn(this.lifetime);
        const sessionId = AuthSessions.generateToken(expireAt, this.signingSecret);
        const now = new Date();
        const session: Session = { _id: generateId(), _userId: userId, hashId: AuthSessions.hashToken(sessionId), ipAddress, userAgent, createdAt: now, expireAt };

        // Past the limit, the oldest ends. (Ids grow with time, so the smallest id is the oldest.)
        while (this.cache.size >= MAX_SESSIONS) {
            const oldest = [...this.cache.values()].reduce((first, other) => (other._id < first._id ? other : first));
            await this.remove(oldest);
        }
        this.cache.set(session.hashId, session);
        await this.db.auth.session.insertOne(session);
        return { session, sessionId };
    }

    /** The session for the cookie's id; `null` when the id is forged or expired, or the session is gone. */
    get(sessionId: string | undefined): Session | null {
        if (typeof sessionId !== 'string' || sessionId === '') return null;
        const { valid, expired } = AuthSessions.verifyToken(sessionId, this.signingSecret);
        if (!valid || expired) return null;
        const session = this.cache.get(AuthSessions.hashToken(sessionId));
        return session && session.expireAt > new Date() ? session : null;
    }

    /** Ends the session for the cookie's id. Returns whether there was one. */
    async delete(sessionId: string | undefined): Promise<boolean> {
        const session = this.get(sessionId);
        if (!session) return false;
        await this.remove(session);
        return true;
    }

    /** Ends every session except `keepId`: after a password change, so every other device must sign in again. Returns how many. */
    async deleteOthers(keepId: Id): Promise<number> {
        for (const [hash, session] of this.cache) if (session._id !== keepId) this.cache.delete(hash);
        return this.db.auth.session.deleteAllExcept(keepId);
    }

    /** Whether the session still exists: an access token outlives a sign-out, so a request that needs more checks this. */
    has(sessionId: Id): boolean {
        for (const session of this.cache.values()) if (session._id === sessionId && session.expireAt > new Date()) return true;
        return false;
    }

    /** Drops the sessions that have expired, from memory and the database. Returns how many. */
    async deleteExpired(now: Date = new Date()): Promise<number> {
        for (const [hash, session] of this.cache) if (session.expireAt <= now) this.cache.delete(hash);
        return this.db.auth.session.deleteExpired(now);
    }

    /** How many sessions there are. */
    get size(): number {
        return this.cache.size;
    }

    private async remove(session: Session): Promise<void> {
        this.cache.delete(session.hashId);
        await this.db.auth.session.deleteOne(session._id);
    }

    /** The SHA-256 of a session id: what a session is found by. */
    static hashToken(sessionId: string): string {
        return crypto.createHash('sha256').update(sessionId).digest('hex');
    }

    /** A new session id, valid until `expireAt`: a random value and the expiry, signed with HMAC-SHA256. This is what the cookie holds. */
    static generateToken(expireAt: Date, secret: string): string {
        const payload: SessionToken = { exp: expireAt.getTime(), rnd: crypto.randomBytes(16).toString('hex') };
        const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
        const signature = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
        return `${payloadB64}.${signature}`;
    }

    /** Whether a session id was made by `generateToken` with this secret, and whether it has expired. Needs no lookup. */
    static verifyToken(token: string, secret: string): { valid: boolean; expired: boolean } {
        if (typeof token !== 'string' || !token || !secret) return { valid: false, expired: false };
        const [payloadB64, signature] = token.split('.');
        if (!payloadB64 || !signature) return { valid: false, expired: false };
        try {
            const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SessionToken;
            if (Number.isInteger(payload.exp) && payload.exp < Date.now()) return { valid: false, expired: true };
            const expected = Buffer.from(crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url'));
            const actual = Buffer.from(signature);
            return { valid: expected.length === actual.length && crypto.timingSafeEqual(actual, expected), expired: false };
        } catch {
            return { valid: false, expired: false };
        }
    }
}
