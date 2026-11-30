import { describe, expect, test } from 'vitest';
import type { ConfigSetting } from '@jarvis/api';
import { describeSettings } from '../../server/src/config.ts';
import { writeConfigExample } from '../../server/src/utility/config-editor.ts';
import { parseConfig, removeComments, removeUnused, setSetting } from '../src/pages/system/common/config-editor.ts';

// The Source tab's cleanups, on the real config.example.jsonc and the server's real settings.

const settings = describeSettings() as ConfigSetting[];

/** The example with a few settings changed from their defaults, as a person would. */
function edited(): string {
    let text = writeConfigExample();
    text = setSetting(text, ['env'], 'production');
    text = setSetting(text, ['auth', 'user', 'email'], 'you@example.com');
    text = setSetting(text, ['port'], '$' + '{JARVIS_PORT}');
    text = setSetting(text, ['log', 'level'], 'debug');
    return text;
}

describe('removeUnused', () => {
    test("the example alone: an empty object, under the file's header", () => {
        const text = removeUnused(writeConfigExample(), settings);
        expect(parseConfig(text).value).toEqual({});
        expect(text).toMatch(/\n\{\s*\}\n$/);
    });

    test('keeps only the values set, with their descriptions', () => {
        const text = removeUnused(edited(), settings);
        expect(parseConfig(text).value).toEqual({ env: 'production', port: '$' + '{JARVIS_PORT}', auth: { user: { email: 'you@example.com' } }, log: { level: 'debug' } });
        expect(text).toContain('// The environment the server runs as.');
        expect(text).toContain('// The lowest level logged.');
        expect(text).not.toContain('"tls"');
        expect(text).not.toContain('// "issuer"');
        expect(text).not.toContain('"backup"');
    });

    test('settings on one line: only the default goes', () => {
        const text = removeUnused('{\n    "backup": { "keep": { "daily": 14, "weekly": 9 } }\n}\n', settings);
        expect(text).toBe('{\n    "backup": { "keep": { "weekly": 9 } }\n}\n');
    });

    test('the last setting of a section: the comma before it goes', () => {
        const text = removeUnused('{\n    "log": {\n        "level": "debug",\n        "fileLimit": 14\n    }\n}\n', settings);
        expect(text).toBe('{\n    "log": {\n        "level": "debug"\n    }\n}\n');
    });
});

describe('removeComments', () => {
    test('no comments left, the values kept', () => {
        const before = edited();
        const text = removeComments(before);
        expect(text).not.toContain('//');
        expect(parseConfig(text).value).toEqual(parseConfig(before).value);
    });

    test('block and end-of-line comments too', () => {
        expect(removeComments('{\n    /* a\n       b */\n    "port": 1, // the port\n    "tls": true\n}\n')).toBe('{\n    "port": 1,\n    "tls": true\n}\n');
    });
});
