/** Failures for one key. */
interface Failures {
    /** Failures since the first one, while that one is within the lock timeout. */
    count: number;
    /** The first failure counted (ms). */
    firstAt: number;
    /** Locked until this time (ms), or null. */
    lockedUntil: number | null;
}

/**
 * Locks a key after `maxTries` failures within `lockTimeout`, for `lockTimeout`. Sign-in keys it by address, plus one key
 * for all addresses together (docs/auth.md); the Vault's passphrase by one key. Kept in memory: a restart clears it.
 */
export class AuthLockout {
    private failures = new Map<string /*key*/, Failures>();
    private readonly maxTries: number;
    private readonly lockTimeout: number;

    constructor(maxTries: number, lockTimeout: number) {
        this.maxTries = maxTries;
        this.lockTimeout = lockTimeout;
    }

    /** Whether the key is locked now. */
    public isLocked(key: string, now: number = Date.now()): boolean {
        const entry = this.failures.get(key);
        return entry?.lockedUntil != null && entry.lockedUntil > now;
    }

    /** When the lock ends (ms), or null when it isn't locked now. */
    public lockedUntil(key: string, now: number = Date.now()): number | null {
        return this.isLocked(key, now) ? this.failures.get(key)!.lockedUntil : null;
    }

    /** Counts a wrong password. Returns true when it locks the key. */
    public fail(key: string, now: number = Date.now()): boolean {
        let entry = this.failures.get(key);
        // Failures older than the timeout, or an expired lock, start a new count.
        if (!entry || this.isExpired(entry, now)) {
            entry = { count: 0, firstAt: now, lockedUntil: null };
            this.failures.set(key, entry);
        }
        entry.count++;
        if (entry.count < this.maxTries) return false;
        entry.lockedUntil = now + this.lockTimeout;
        return true;
    }

    /** Clears the key's failures and lock: after a sign-in or a password reset. */
    public clear(key: string) {
        this.failures.delete(key);
    }

    /** Drops expired entries. Memory only: an expired entry is ignored anyway. */
    public clean(now: number = Date.now()) {
        for (const [key, entry] of this.failures) if (this.isExpired(entry, now)) this.failures.delete(key);
    }

    private isExpired(entry: Failures, now: number): boolean {
        return entry.lockedUntil != null ? entry.lockedUntil <= now : entry.firstAt + this.lockTimeout <= now;
    }
}
