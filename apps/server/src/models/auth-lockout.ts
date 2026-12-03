/** Failed sign-ins for one email. */
interface Failures {
    /** Failures since the first one, while that one is within the lock timeout. */
    count: number;
    /** The first failure counted (ms). */
    firstAt: number;
    /** Locked until this time (ms), or null. */
    lockedUntil: number | null;
}

/**
 * Locks an email after too many wrong passwords (`auth.password.maxTries` within `lockTimeout`) for `lockTimeout`.
 * Kept in memory by email, whether or not an account has it, so a lock can't reveal an account. A restart clears it.
 */
export class AuthLockout {
    private failures = new Map<string /*email*/, Failures>();
    private readonly maxTries: number;
    private readonly lockTimeout: number;

    constructor(maxTries: number, lockTimeout: number) {
        this.maxTries = maxTries;
        this.lockTimeout = lockTimeout;
    }

    /** Whether the email is locked now. */
    public isLocked(email: string, now: number = Date.now()): boolean {
        const entry = this.failures.get(email);
        return entry?.lockedUntil != null && entry.lockedUntil > now;
    }

    /** When the lock ends (ms), or null when it isn't locked now. */
    public lockedUntil(email: string, now: number = Date.now()): number | null {
        return this.isLocked(email, now) ? this.failures.get(email)!.lockedUntil : null;
    }

    /** Counts a wrong password. Returns true when it locks the email. */
    public fail(email: string, now: number = Date.now()): boolean {
        let entry = this.failures.get(email);
        // Failures older than the timeout, or an expired lock, start a new count.
        if (!entry || this.isExpired(entry, now)) {
            entry = { count: 0, firstAt: now, lockedUntil: null };
            this.failures.set(email, entry);
        }
        entry.count++;
        if (entry.count < this.maxTries) return false;
        entry.lockedUntil = now + this.lockTimeout;
        return true;
    }

    /** Clears the email's failures and lock: after a sign-in or a password reset. */
    public clear(email: string) {
        this.failures.delete(email);
    }

    /** Drops expired entries. Memory only: an expired entry is ignored anyway. */
    public clean(now: number = Date.now()) {
        for (const [email, entry] of this.failures) if (this.isExpired(entry, now)) this.failures.delete(email);
    }

    private isExpired(entry: Failures, now: number): boolean {
        return entry.lockedUntil != null ? entry.lockedUntil <= now : entry.firstAt + this.lockTimeout <= now;
    }
}
