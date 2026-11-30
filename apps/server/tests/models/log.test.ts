import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogModel, levelName, toLogRecord } from '../../src/models/log.ts';
import { createLogger, type LogEntry, type Logger, type LoggerOptions } from '../../src/utility/logger.ts';

const NOW = new Date('2026-03-15T10:20:30.000Z');

let tmpDir: string;
const loggers: Logger[] = [];

/** A real logger (no console) and the model over it, built from the same options as the server does. */
function setup(options: LoggerOptions = {}): { logger: Logger; logs: LogModel } {
    const logger = createLogger({ level: 'debug', console: false, ...options });
    loggers.push(logger);
    return { logger, logs: new LogModel({ logger: logger.child({ module: 'Server' }), log: options }) };
}

/** Writes a log file by hand, one record per line. */
function writeLog(name: string, records: Record<string, unknown>[]): void {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, name), records.map((record) => JSON.stringify(record) + '\n').join(''));
}

/** A record `ms` milliseconds after NOW. */
function rec(ms: number, msg: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
    return { level: 30, time: new Date(NOW.getTime() + ms).toISOString(), ...fields, msg };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.stubEnv('TZ', 'UTC');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-model-test-'));
});

afterEach(async () => {
    await Promise.all(loggers.splice(0).map((logger) => logger.$shutdown()));
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('levelName', () => {
    it.each([
        [10, 'trace'],
        [20, 'debug'],
        [30, 'info'],
        [40, 'warn'],
        [50, 'error'],
        [60, 'fatal'],
        [35, 'info'],
        [59, 'error'],
        [100, 'fatal'],
        [5, 'trace'],
        [-1, 'trace']
    ])('test_levelName_%i_is_%s', (level, name) => {
        expect(levelName(level)).toBe(name);
    });
});

describe('toLogRecord', () => {
    it('test_toLogRecord_splitsTheRecord', () => {
        const entry: LogEntry = { level: 40, time: NOW.toISOString(), module: 'Auth', msg: 'careful', uid: 7, err: { message: 'x' } };
        expect(toLogRecord(entry)).toEqual({ time: NOW, level: 'warn', module: 'Auth', msg: 'careful', fields: { uid: 7, err: { message: 'x' } } });
    });

    it('test_toLogRecord_noModule_isNull', () => {
        expect(toLogRecord({ level: 30, time: NOW.toISOString(), msg: 'm' })).toEqual({ time: NOW, level: 'info', module: null, msg: 'm', fields: {} });
    });

    it.each([[''], [42], [{ name: 'x' }], [null]])('test_toLogRecord_module_%j_notAName_isNull_andKeptInFields', (module) => {
        const record = toLogRecord({ level: 30, time: NOW.toISOString(), msg: 'm', module });
        expect(record.module).toBeNull();
        expect(record.fields).toEqual({ module });
    });

    it('test_toLogRecord_truncatedFlag_staysInFields', () => {
        expect(toLogRecord({ level: 30, time: NOW.toISOString(), msg: 'm', truncated: true }).fields).toEqual({ truncated: true });
    });

    it('test_toLogRecord_doesNotChangeTheEntry', () => {
        const entry: LogEntry = { level: 30, time: NOW.toISOString(), msg: 'm', module: 7 };
        const copy = structuredClone(entry);
        toLogRecord(entry);
        expect(entry).toEqual(copy);
    });
});

describe('LogModel.list', () => {
    it('test_list_buffer_newestFirst_shaped', async () => {
        const { logger, logs } = setup({ bufferSize: 10 });
        logger.child({ module: 'Auth' }).info({ userId: 3 }, 'signed in');
        logger.child({ module: 'DB' }).error('slow');
        expect(await logs.list({})).toEqual({
            enabled: true,
            level: 'debug',
            more: false,
            records: [
                { time: NOW, level: 'error', module: 'DB', msg: 'slow', fields: {} },
                { time: NOW, level: 'info', module: 'Auth', msg: 'signed in', fields: { userId: 3 } }
            ]
        });
    });

    it('test_list_level_isTheLoggers', async () => {
        const { logs } = setup({ level: 'warn' });
        expect((await logs.list({})).level).toBe('warn');
    });

    it('test_list_bufferOff_notEnabled_evenWithBefore', async () => {
        const { logger, logs } = setup({ bufferSize: 0, file: path.join(tmpDir, 'app.log') });
        logger.info('x');
        await logger.$shutdown();
        expect(await logs.list({})).toEqual({ enabled: false, level: 'debug', records: [], more: false });
        expect(await logs.list({ before: NOW })).toEqual({ enabled: false, level: 'debug', records: [], more: false });
    });

    it('test_list_withoutFile_fullBuffer_noMore', async () => {
        const { logger, logs } = setup({ bufferSize: 2 });
        for (const msg of ['a', 'b', 'c']) logger.info(msg);
        const view = await logs.list({});
        expect(view.records.map((record) => record.msg)).toEqual(['c', 'b']);
        expect(view.more).toBe(false);
    });

    it('test_list_withFile_bufferNotFull_noMore', async () => {
        const { logger, logs } = setup({ bufferSize: 5, file: path.join(tmpDir, 'app.log') });
        logger.info('a');
        expect((await logs.list({})).more).toBe(false);
    });

    it('test_list_withFile_fullBuffer_more', async () => {
        const { logger, logs } = setup({ bufferSize: 2, file: path.join(tmpDir, 'app.log') });
        for (const msg of ['a', 'b', 'c']) logger.info(msg);
        expect((await logs.list({})).more).toBe(true);
    });

    it('test_list_waitsForTheRefill', async () => {
        writeLog('app-2026-03-15.log', [rec(-2000, 'old1'), rec(-1000, 'old2')]);
        const { logs } = setup({ file: path.join(tmpDir, 'app.log') });
        // Asked right after start-up: the records of the last run are there.
        expect((await logs.list({})).records.map((record) => record.msg)).toEqual(['old2', 'old1']);
    });

    it('test_list_before_readsAPageFromTheFiles', async () => {
        writeLog('app-2026-03-14.log', [rec(-90_000_000, 'y1', { module: 'Server' })]);
        writeLog('app-2026-03-15.log', [rec(-3000, 'a'), rec(-2000, 'b'), rec(-2000, 'c'), rec(-1000, 'd')]);
        const { logs } = setup({ bufferSize: 2, file: path.join(tmpDir, 'app.log') });
        const latest = await logs.list({});
        expect(latest.records.map((record) => record.msg)).toEqual(['d', 'c']);
        expect(latest.more).toBe(true);

        const page = await logs.list({ before: latest.records[1].time, skip: 1 });
        expect(page.records.map((record) => record.msg)).toEqual(['b', 'a']);
        expect(page.more).toBe(true);

        const last = await logs.list({ before: page.records[1].time, skip: 1 });
        expect(last.records).toEqual([{ time: new Date(NOW.getTime() - 90_000_000), level: 'info', module: 'Server', msg: 'y1', fields: {} }]);
        expect(last.more).toBe(false);
    });

    it('test_list_before_pageSizeIsBufferSize', async () => {
        writeLog(
            'app-2026-03-15.log',
            Array.from({ length: 10 }, (_, i) => rec(-10_000 + i, `m${i}`))
        );
        const { logs } = setup({ bufferSize: 3, file: path.join(tmpDir, 'app.log') });
        expect((await logs.list({ before: NOW })).records).toHaveLength(3);
    });

    it('test_list_before_withoutFile_empty', async () => {
        const { logger, logs } = setup();
        logger.info('a');
        expect(await logs.list({ before: NOW })).toEqual({ enabled: true, level: 'debug', records: [], more: false });
    });

    it('test_list_noLogSettings_defaults', async () => {
        const logger = createLogger({ console: false });
        loggers.push(logger);
        const logs = new LogModel({ logger });
        logger.info('x');
        expect(await logs.list({})).toMatchObject({ enabled: true, more: false, records: [{ msg: 'x' }] });
    });
});
