import { describe, expect, it } from 'vitest';

import { SecretBox } from '../../src/secrets/secrets.ts';

describe('SecretBox', () => {
    const secret = 'a'.repeat(44);

    it('round-trips, differently each time, bound to its purpose and context', () => {
        const box = new SecretBox(secret, 'accounts');
        const one = box.encrypt('refresh-1', 'ada');
        expect(one).toMatch(/^v1\./);
        expect(one).not.toContain('refresh-1');
        expect(box.encrypt('refresh-1', 'ada')).not.toBe(one);
        expect(new SecretBox(secret, 'accounts').decrypt(one, 'ada')).toBe('refresh-1');
        expect(() => box.decrypt(one, 'bob')).toThrow();
        expect(() => new SecretBox(secret, 'logins').decrypt(one, 'ada')).toThrow();
        expect(() => new SecretBox('b'.repeat(44), 'accounts').decrypt(one, 'ada')).toThrow();
        expect(() => box.decrypt('garbage', 'ada')).toThrow();
    });
});
