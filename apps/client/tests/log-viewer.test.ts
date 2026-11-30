import { describe, expect, test } from 'vitest';
import type { LogLevel, LogRecord } from '@jarvis/api';
import { LOG_MODULES } from '@jarvis/shared';
import {
    DEFAULT_LEVEL,
    MODULE_CHOICES,
    NO_MODULE,
    atLeast,
    defaultFilter,
    filterFromQuery,
    filterLogs,
    filterToQuery,
    formatTime,
    hasError,
    localTime,
    olderQuery,
    plainFields,
    rawJson,
    recordErrors,
    streamLevels,
    toLocalInput,
    withOlder,
    type LogFilter
} from '../src/pages/system/common/log-viewer.ts';

/** A record at a local time (`YYYY-MM-DDTHH:mm:ss.sss`, read in the test's time zone). */
function rec(local: string, msg: string, extra: Partial<LogRecord> = {}): LogRecord {
    return { time: new Date(local).toISOString(), level: 'info', module: null, msg, fields: {}, ...extra };
}

function filter(changes: Partial<LogFilter> = {}): LogFilter {
    return { ...defaultFilter(), level: 'trace', ...changes };
}

function msgs(records: LogRecord[]): string[] {
    return records.map((record) => record.msg);
}

describe('atLeast', () => {
    test.each([
        ['trace', 'trace', true],
        ['debug', 'info', false],
        ['info', 'info', true],
        ['warn', 'info', true],
        ['fatal', 'error', true],
        ['error', 'fatal', false]
    ] as [LogLevel, LogLevel, boolean][])('%s at least %s: %s', (level, lowest, expected) => {
        expect(atLeast(level, lowest)).toBe(expected);
    });
});

describe('defaultFilter', () => {
    test('info and up, nothing else', () => {
        expect(defaultFilter()).toEqual({ level: 'info', modules: [], from: '', to: '', search: '' });
        expect(DEFAULT_LEVEL).toBe('info');
    });

    test('a new object each time', () => {
        const first = defaultFilter();
        first.modules.push('Auth');
        expect(defaultFilter().modules).toEqual([]);
    });
});

describe('MODULE_CHOICES', () => {
    test('every module, then none', () => {
        expect(MODULE_CHOICES).toEqual([...LOG_MODULES, NO_MODULE]);
    });
});

describe('localTime and toLocalInput', () => {
    test('round trip in local time', () => {
        const date = new Date(2026, 2, 15, 9, 5);
        expect(toLocalInput(date)).toBe('2026-03-15T09:05');
        expect(localTime('2026-03-15T09:05')).toBe(date.getTime());
    });

    test('drops seconds', () => {
        expect(toLocalInput(new Date(2026, 0, 2, 3, 4, 59, 999))).toBe('2026-01-02T03:04');
    });

    test.each(['', 'yesterday', '2026-13-45T99:99'])('%j is no time', (value) => {
        expect(localTime(value)).toBeNull();
    });
});

describe('filterLogs', () => {
    const records = [
        rec('2026-03-15T10:30:00.000', 'fatal db', { level: 'fatal', module: 'DB' }),
        rec('2026-03-15T10:20:00.000', 'auth warn', { level: 'warn', module: 'Auth', fields: { email: 'Ada@Test.ca' } }),
        rec('2026-03-15T10:10:59.999', 'routes info', { level: 'info', module: 'Routes', fields: { id: 'ERR-42' } }),
        rec('2026-03-15T10:10:00.000', 'no module debug', { level: 'debug' }),
        rec('2026-03-15T09:00:00.000', 'old trace', { level: 'trace', module: 'Server' })
    ];

    test('the default shows info and up', () => {
        expect(msgs(filterLogs(records, defaultFilter()))).toEqual(['fatal db', 'auth warn', 'routes info']);
    });

    test.each([
        ['trace', 5],
        ['debug', 4],
        ['info', 3],
        ['warn', 2],
        ['error', 1],
        ['fatal', 1]
    ] as [LogLevel, number][])('level %s keeps %i', (level, count) => {
        expect(filterLogs(records, filter({ level }))).toHaveLength(count);
    });

    test('modules: any of them', () => {
        expect(msgs(filterLogs(records, filter({ modules: ['Auth', 'DB'] })))).toEqual(['fatal db', 'auth warn']);
    });

    test('modules: none matches records without a module', () => {
        expect(msgs(filterLogs(records, filter({ modules: [NO_MODULE] })))).toEqual(['no module debug']);
        expect(msgs(filterLogs(records, filter({ modules: [NO_MODULE, 'Server'] })))).toEqual(['no module debug', 'old trace']);
    });

    test('from is inclusive', () => {
        expect(msgs(filterLogs(records, filter({ from: '2026-03-15T10:20' })))).toEqual(['fatal db', 'auth warn']);
    });

    test('to takes in the whole minute', () => {
        expect(msgs(filterLogs(records, filter({ to: '2026-03-15T10:10' })))).toEqual(['routes info', 'no module debug', 'old trace']);
    });

    test('from and to together', () => {
        expect(msgs(filterLogs(records, filter({ from: '2026-03-15T10:10', to: '2026-03-15T10:20' })))).toEqual(['auth warn', 'routes info', 'no module debug']);
    });

    test('a bad time is no limit', () => {
        expect(filterLogs(records, filter({ from: 'nope', to: 'nope' }))).toHaveLength(5);
    });

    test('search: message, case-insensitive, trimmed', () => {
        expect(msgs(filterLogs(records, filter({ search: '  FATAL ' })))).toEqual(['fatal db']);
    });

    test('search: field values, e.g. an error ID or an email', () => {
        expect(msgs(filterLogs(records, filter({ search: 'err-42' })))).toEqual(['routes info']);
        expect(msgs(filterLogs(records, filter({ search: 'ada@test' })))).toEqual(['auth warn']);
    });

    test('search: field names and the module', () => {
        expect(msgs(filterLogs(records, filter({ search: 'email' })))).toEqual(['auth warn']);
        expect(msgs(filterLogs(records, filter({ search: 'server' })))).toEqual(['old trace']);
    });

    test('all filters together', () => {
        expect(msgs(filterLogs(records, filter({ level: 'warn', modules: ['Auth', 'DB'], from: '2026-03-15T10:00', search: 'warn' })))).toEqual(['auth warn']);
    });

    test('keeps the order and does not change the list', () => {
        const copy = [...records];
        filterLogs(records, filter({ search: 'x' }));
        expect(records).toEqual(copy);
    });

    test('nothing loaded', () => {
        expect(filterLogs([], defaultFilter())).toEqual([]);
    });
});

describe('olderQuery', () => {
    test('nothing loaded: no query', () => {
        expect(olderQuery([])).toBeNull();
    });

    test('before the oldest, skipping those at its exact time', () => {
        const records = [rec('2026-03-15T10:00:02.000', 'a'), rec('2026-03-15T10:00:01.000', 'b'), rec('2026-03-15T10:00:00.500', 'c'), rec('2026-03-15T10:00:00.500', 'd')];
        expect(olderQuery(records)).toEqual({ before: records[3].time, skip: 2 });
    });

    test('one at the oldest time', () => {
        const records = [rec('2026-03-15T10:00:00.500', 'a'), rec('2026-03-15T10:00:00.000', 'b')];
        expect(olderQuery(records)).toEqual({ before: records[1].time, skip: 1 });
    });

    test('all at the same time', () => {
        const records = [rec('2026-03-15T10:00:00.000', 'a'), rec('2026-03-15T10:00:00.000', 'b'), rec('2026-03-15T10:00:00.000', 'c')];
        expect(olderQuery(records)).toEqual({ before: records[0].time, skip: 3 });
    });
});

describe('errors', () => {
    const err = { type: 'AppError', message: 'outer', stack: 'AppError: outer\n    at x', cause: { type: 'TypeError', message: 'inner', stack: 'TypeError: inner\n    at y', cause: 'a reason' } };

    test('recordErrors: each error field, then its causes', () => {
        expect(recordErrors({ id: 1, err, error: { type: 'Error', message: 'second', stack: 'Error: second' } })).toEqual([
            { path: 'err', type: 'AppError', message: 'outer', stack: 'AppError: outer\n    at x' },
            { path: 'err.cause', type: 'TypeError', message: 'inner', stack: 'TypeError: inner\n    at y' },
            { path: 'error', type: 'Error', message: 'second', stack: 'Error: second' }
        ]);
    });

    test('recordErrors: not errors without a stack', () => {
        expect(recordErrors({ err: { message: 'no stack' }, msg: 'x', n: null, list: [{ stack: 'in an array' }] })).toEqual([]);
    });

    test('recordErrors: missing type and message are null', () => {
        expect(recordErrors({ err: { stack: 's' } })).toEqual([{ path: 'err', type: null, message: null, stack: 's' }]);
    });

    test('recordErrors: a long cause chain stops at 10', () => {
        let chain: Record<string, unknown> = { stack: 's' };
        for (let i = 0; i < 20; i++) chain = { stack: `s${i}`, cause: chain };
        expect(recordErrors({ err: chain })).toHaveLength(10);
    });

    test('hasError', () => {
        expect(hasError(rec('2026-03-15T10:00', 'x', { fields: { err } }))).toBe(true);
        expect(hasError(rec('2026-03-15T10:00', 'x', { fields: { err: { message: 'm' } } }))).toBe(false);
        expect(hasError(rec('2026-03-15T10:00', 'x'))).toBe(false);
    });

    test('plainFields: everything but the errors, objects as JSON', () => {
        expect(plainFields({ id: 7, email: 'a@b.c', ok: false, data: { n: [1, 2] }, none: null, err })).toEqual([
            ['id', '7'],
            ['email', 'a@b.c'],
            ['ok', 'false'],
            ['data', '{"n":[1,2]}'],
            ['none', 'null']
        ]);
    });
});

describe('rawJson', () => {
    test('the record as one object', () => {
        const record = rec('2026-03-15T10:00', 'hello', { level: 'warn', module: 'Auth', fields: { id: 1 } });
        expect(JSON.parse(rawJson(record))).toEqual({ time: record.time, level: 'warn', module: 'Auth', msg: 'hello', id: 1 });
        expect(rawJson(record)).toContain('\n  "msg": "hello"');
    });

    test('no module: left out', () => {
        expect(JSON.parse(rawJson(rec('2026-03-15T10:00', 'x')))).not.toHaveProperty('module');
    });
});

describe('the filter in the URL', () => {
    test('the default is an empty query', () => {
        expect(filterToQuery(defaultFilter())).toEqual({});
        expect(filterFromQuery({})).toEqual(defaultFilter());
    });

    test('round trip', () => {
        const value: LogFilter = { level: 'debug', modules: ['Auth', NO_MODULE], from: '2026-03-15T10:00', to: '2026-03-15T11:00', search: 'err-42' };
        const query = filterToQuery(value);
        expect(query).toEqual({ level: 'debug', module: 'Auth,none', from: '2026-03-15T10:00', to: '2026-03-15T11:00', q: 'err-42' });
        expect(filterFromQuery(query)).toEqual(value);
    });

    test('a blank search is left out, and kept trimmed', () => {
        expect(filterToQuery({ ...defaultFilter(), search: '   ' })).toEqual({});
        expect(filterToQuery({ ...defaultFilter(), search: ' x ' })).toEqual({ q: 'x' });
    });

    test('bad values take the default', () => {
        expect(filterFromQuery({ level: 'loud', module: 'Auth,Nope,,DB,Auth', from: 'soon', to: 42, q: ['first', 'second'] })).toEqual({
            level: 'info',
            modules: ['Auth', 'DB'],
            from: '',
            to: '',
            search: 'first'
        });
    });
});

describe('withOlder', () => {
    test('puts the older page in front of the list', () => {
        const list = [rec('2026-03-15T10:00:01.000', 'b'), rec('2026-03-15T10:00:02.000', 'c')];
        expect(msgs(withOlder(list, list[0], [rec('2026-03-15T10:00:00.000', 'a')])!)).toEqual(['a', 'b', 'c']);
    });

    test('live records added while it loaded stay at the end', () => {
        const list = [rec('2026-03-15T10:00:01.000', 'b')];
        const later = [...list, rec('2026-03-15T10:00:05.000', 'live')];
        expect(msgs(withOlder(later, list[0], [rec('2026-03-15T10:00:00.000', 'a')])!)).toEqual(['a', 'b', 'live']);
    });

    test('the list started over while it loaded (new levels): the page is dropped, not glued on with a gap', () => {
        const before = [rec('2026-03-15T09:00:00.000', 'old filter')];
        const restarted = [rec('2026-03-15T10:00:00.000', 'new filter')];
        expect(withOlder(restarted, before[0], [rec('2026-03-15T08:00:00.000', 'page')])).toBeNull();
    });
});

describe('formatTime', () => {
    test('local time with milliseconds', () => {
        expect(formatTime(new Date('2026-03-05T04:03:02.001').toISOString())).toBe('2026-03-05 04:03:02.001');
        expect(formatTime(new Date('2026-12-31T23:59:59.999'))).toBe('2026-12-31 23:59:59.999');
    });

    test('a value that is not a time is shown as is', () => {
        expect(formatTime('soon')).toBe('soon');
    });
});

describe('streamLevels', () => {
    test('no module chosen: every module at the level', () => {
        expect(streamLevels({ level: 'debug', modules: [] })).toEqual({ '*': 'debug' });
    });

    test('each module chosen at the level, and records without one as -', () => {
        expect(streamLevels({ level: 'warn', modules: ['Auth', NO_MODULE] })).toEqual({ Auth: 'warn', '-': 'warn' });
    });
});
