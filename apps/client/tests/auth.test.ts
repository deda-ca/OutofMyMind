import { describe, expect, it } from 'vitest';
import { HOME_PATH, initials, safeRedirect } from '../src/auth.ts';

describe('safeRedirect', () => {
    it('keeps a path on this site, with its query', () => {
        expect(safeRedirect('/admin/logs')).toBe('/admin/logs');
        expect(safeRedirect('/admin/logs?page=2#top')).toBe('/admin/logs?page=2#top');
    });

    it('sends anything else home', () => {
        for (const value of [undefined, null, 42, ['/admin'], '', 'admin', 'https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)']) {
            expect(safeRedirect(value)).toBe(HOME_PATH);
        }
    });
});

describe('initials', () => {
    it('uses the first letters of the names', () => {
        expect(initials({ firstName: 'ada', lastName: 'Lovelace', email: 'a@b.c' })).toBe('AL');
    });

    it('falls back to the email', () => {
        expect(initials({ firstName: '', lastName: '', email: 'zed@b.c' })).toBe('Z');
    });
});
