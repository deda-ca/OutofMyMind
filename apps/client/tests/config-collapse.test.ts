import { describe, expect, test } from 'vitest';
import { describeSettings } from '../../server/src/config.ts';
import type { ConfigSetting } from '@jarvis/api';
import { GENERAL, keysAround, parseCollapsed, sectionKeys } from '../src/pages/system/common/config-collapse.ts';

// What the Configuration page remembers as collapsed (docs/config-editor.md).

describe('sectionKeys', () => {
    test('every section, nested ones too, as their paths', () => {
        const keys = sectionKeys(describeSettings() as ConfigSetting[]);
        expect(keys).toEqual(expect.arrayContaining(['auth', 'auth.user', 'auth.password', 'auth.token', 'log', 'backup', 'backup.keep']));
        expect(keys).not.toContain('port');
        expect(keys.indexOf('auth')).toBeLessThan(keys.indexOf('auth.user'));
    });
});

describe('parseCollapsed', () => {
    test('reads a list of keys, and nothing else', () => {
        expect(parseCollapsed('["auth","auth.user"]')).toEqual(['auth', 'auth.user']);
        expect(parseCollapsed('["auth", 1, null]')).toEqual(['auth']);
        expect(parseCollapsed('{"a":1}')).toEqual([]);
        expect(parseCollapsed('not json')).toEqual([]);
        expect(parseCollapsed(null)).toEqual([]);
    });
});

describe('keysAround', () => {
    test('the card and the sections around a setting', () => {
        expect(keysAround('auth.user.email')).toEqual(['auth', 'auth.user']);
        expect(keysAround('log.level')).toEqual(['log']);
        expect(keysAround('port')).toEqual([GENERAL]);
        expect(keysAround('items[0].name')).toEqual(['items']);
    });
});
