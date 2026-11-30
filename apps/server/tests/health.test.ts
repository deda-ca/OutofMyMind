import { describe, expect, it } from 'vitest';
import { DEFAULT_SERVER_PORT } from '@jarvis/shared';

describe('shared', () => {
    it('exposes the default port', () => {
        expect(DEFAULT_SERVER_PORT).toBe(6080);
    });
});
