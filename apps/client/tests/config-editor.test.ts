import { describe, expect, test } from 'vitest';
import type { ConfigSetting } from '@jarvis/api';
import {
    changedCount,
    defaultText,
    formatPath,
    fromInput,
    isReference,
    issueCounts,
    issuesAt,
    newListItem,
    parseConfig,
    setSetting,
    toInput,
    valueAt
} from '../src/pages/system/common/config-editor.ts';

// The Configuration page's logic (docs/config-editor.md). Ported from JustWash v4.

const setting = (kind: ConfigSetting['kind'], extra: Partial<ConfigSetting> = {}): ConfigSetting => ({ key: 'x', path: ['x'], kind, ...extra });

describe('parseConfig', () => {
    test('JSONC: comments and trailing commas', () => {
        expect(parseConfig('// note\n{ "port": 1, }')).toEqual({ value: { port: 1 }, errors: [] });
    });

    test('bad JSON: errors by line', () => {
        const { value, errors } = parseConfig('{\n "a": 1\n "b": 2 }');
        expect(value).toBeNull();
        expect(errors[0]).toMatch(/^Line 3: /);
    });

    test('not an object', () => {
        expect(parseConfig('[]').value).toBeNull();
    });
});

describe('setSetting', () => {
    test('sets a nested setting, creating its sections, and keeps the comments', () => {
        const text = setSetting('{\n    // keep me\n    "port": 1\n}\n', ['log', 'level'], 'info');
        expect(text).toContain('// keep me');
        expect(parseConfig(text).value).toEqual({ port: 1, log: { level: 'info' } });
    });

    test('undefined removes the setting', () => {
        expect(parseConfig(setSetting('{ "port": 1, "tls": true }', ['port'], undefined)).value).toEqual({ tls: true });
    });

    test('an empty text starts an object', () => {
        expect(parseConfig(setSetting('', ['port'], 8080)).value).toEqual({ port: 8080 });
    });

    test('a list item field', () => {
        const text = setSetting('{ "items": [{ "_id": 1 }] }', ['items', 0, 'name'], 'One');
        expect(valueAt(parseConfig(text).value, ['items', 0])).toEqual({ _id: 1, name: 'One' });
    });
});

describe('inputs', () => {
    test('toInput: lists comma-separated, numbers and booleans as JSON, unset empty', () => {
        expect(toInput(setting('strings'), ['a', 'b'])).toBe('a, b');
        expect(toInput(setting('int'), 8)).toBe('8');
        expect(toInput(setting('json'), false)).toBe('false');
        expect(toInput(setting('text'), undefined)).toBe('');
    });

    test('fromInput: empty removes, numbers parse, lists split, JSON parses', () => {
        expect(fromInput(setting('text'), '  ')).toBeUndefined();
        expect(fromInput(setting('int'), '8080')).toBe(8080);
        expect(fromInput(setting('int'), '80x')).toBe('80x');
        expect(fromInput(setting('strings'), 'a, , b')).toEqual(['a', 'b']);
        expect(fromInput(setting('json'), '1')).toBe(1);
        expect(fromInput(setting('json'), '["logs", "backups"]')).toEqual(['logs', 'backups']);
        expect(fromInput(setting('json'), 'yes')).toBe('yes');
    });

    test('fromInput: a reference stays a string, whatever the kind', () => {
        expect(fromInput(setting('int'), '${PORT}')).toBe('${PORT}');
    });

    test('defaultText: the default, or the example', () => {
        expect(defaultText(setting('duration', { default: '15min' }))).toBe('15min');
        expect(defaultText(setting('email', { example: 'you@example.com' }))).toBe('e.g. you@example.com');
        expect(defaultText(setting('json', { default: ['logs'] }))).toBe('["logs"]');
        expect(defaultText(setting('text'))).toBe('');
    });
});

describe('helpers', () => {
    test('isReference', () => {
        expect(isReference('${JARVIS_PORT}')).toBe(true);
        expect(isReference('a ${X} b')).toBe(true);
        expect(isReference('$${X}')).toBe(false);
        expect(isReference('plain')).toBe(false);
        expect(isReference(1)).toBe(false);
    });

    test('formatPath and issuesAt', () => {
        expect(formatPath(['items', 0, 'name'])).toBe('items[0].name');
        const issues = [
            { path: 'port', message: 'bad', level: 'error' as const },
            { path: 'log.level', message: 'bad', level: 'error' as const }
        ];
        expect(issuesAt(issues, ['port'])).toEqual([issues[0]]);
        expect(issueCounts([...issues, { path: '', message: 'w', level: 'warning' }])).toEqual({ errors: 2, warnings: 1 });
    });

    test('newListItem: the required fields, the next _id, the first option', () => {
        const list = setting('list', {
            fields: [
                setting('int', { key: '_id', required: true }),
                setting('enum', { key: 'type', required: true, options: ['a', 'b'] }),
                setting('text', { key: 'name', required: true }),
                setting('bool', { key: 'disabled', default: false })
            ]
        });
        expect(newListItem(list, [{ _id: 1 }, { _id: 4 }])).toEqual({ _id: 5, type: 'a', name: '' });
    });
});

describe('changedCount', () => {
    const fields: ConfigSetting[] = [
        setting('int', { key: 'port', default: 6080 }),
        setting('email', { key: 'email', example: 'you@example.com' }),
        setting('list', { key: 'items', fields: [] }),
        setting('section', {
            key: 'log',
            fields: [
                setting('enum', { key: 'level', default: 'debug' }),
                setting('bool', { key: 'console', default: true }),
                setting('section', { key: 'deep', fields: [setting('text', { key: 'name', default: 'a' })] })
            ]
        })
    ];

    test('counts what differs from the default, with the sections inside rolled up', () => {
        expect(changedCount(fields, {})).toBe(0);
        expect(changedCount(fields, { port: 6080, log: { level: 'debug', console: true } })).toBe(0);
        expect(changedCount(fields, { port: 7000, log: { level: 'info', deep: { name: 'b' } } })).toBe(3);
    });

    test('a setting with no default counts when set, a reference always, a list when it has items', () => {
        expect(changedCount(fields, { email: 'a@b.ca' })).toBe(1);
        expect(changedCount(fields, { port: '${JARVIS_PORT}' })).toBe(1);
        expect(changedCount(fields, { items: [] })).toBe(0);
        expect(changedCount(fields, { items: [{}] })).toBe(1);
    });

    test('a section on its own, from its path', () => {
        expect(changedCount(fields[3]!.fields!, { log: { level: 'info', console: false } }, ['log'])).toBe(2);
        expect(changedCount(fields[3]!.fields!, { port: 1 }, ['log'])).toBe(0);
    });
});
