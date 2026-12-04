import { describe, expect, it } from 'vitest';
import { AuthLockout } from '../../src/models/auth-lockout.ts';

const MINUTE = 60_000;

describe('AuthLockout', () => {
    it('locks a key after maxTries failures, for lockTimeout, then lets it try again', () => {
        const lockout = new AuthLockout(3, 15 * MINUTE);
        const start = 1_000_000;
        expect(lockout.fail('203.0.113.1', start)).toBe(false);
        expect(lockout.fail('203.0.113.1', start + MINUTE)).toBe(false);
        expect(lockout.fail('203.0.113.1', start + 2 * MINUTE)).toBe(true);
        expect(lockout.isLocked('203.0.113.1', start + 2 * MINUTE)).toBe(true);
        expect(lockout.isLocked('203.0.113.2', start + 2 * MINUTE)).toBe(false);
        expect(lockout.lockedUntil('203.0.113.1', start + 3 * MINUTE)).toBe(start + 17 * MINUTE);
        // Still locked a moment before the timeout, open at it.
        expect(lockout.isLocked('203.0.113.1', start + 17 * MINUTE - 1)).toBe(true);
        expect(lockout.isLocked('203.0.113.1', start + 17 * MINUTE)).toBe(false);
        // The count starts again: one more failure doesn't lock.
        expect(lockout.fail('203.0.113.1', start + 17 * MINUTE)).toBe(false);
    });

    it('forgets failures older than lockTimeout', () => {
        const lockout = new AuthLockout(2, 15 * MINUTE);
        expect(lockout.fail('a', 0)).toBe(false);
        expect(lockout.fail('a', 15 * MINUTE)).toBe(false);
        expect(lockout.fail('a', 16 * MINUTE)).toBe(true);
    });
});
