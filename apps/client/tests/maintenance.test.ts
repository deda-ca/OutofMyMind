import { describe, expect, test } from 'vitest';
import { backupState, dateRange, diskUsedPercent, formatBytes, formatWhen, lastError, sizeText, uptimeParts } from '../src/pages/system/common/maintenance.ts';

describe('formatBytes', () => {
    test('picks the unit', () => {
        expect(formatBytes(0)).toBe('0 B');
        expect(formatBytes(812)).toBe('812 B');
        expect(formatBytes(1024)).toBe('1.0 KB');
        expect(formatBytes(4.2 * 1024)).toBe('4.2 KB');
        expect(formatBytes(1.3 * 1024 ** 3)).toBe('1.3 GB');
        expect(formatBytes(5 * 1024 ** 5)).toBe('5120.0 TB');
    });

    test('a dash for a value that is not a size', () => {
        expect(formatBytes(-1)).toBe('—');
        expect(formatBytes(Number.NaN)).toBe('—');
    });
});

test('sizeText marks a count that ran out of time', () => {
    expect(sizeText({ bytes: 2048, complete: true })).toEqual({ text: '2.0 KB', partial: false });
    expect(sizeText({ bytes: 2048, complete: false })).toEqual({ text: '2.0 KB', partial: true });
    expect(sizeText(null)).toEqual({ text: '—', partial: false });
});

test('diskUsedPercent', () => {
    expect(diskUsedPercent({ free: 25, total: 100 })).toBe(75);
    expect(diskUsedPercent({ free: 0, total: 100 })).toBe(100);
    expect(diskUsedPercent({ free: 0, total: 0 })).toBeNull();
    expect(diskUsedPercent(null)).toBeNull();
});

test('uptimeParts', () => {
    expect(uptimeParts(0)).toEqual({ days: 0, hours: 0, minutes: 0 });
    expect(uptimeParts(2 * 86_400 + 3 * 3600 + 4 * 60 + 59)).toEqual({ days: 2, hours: 3, minutes: 4 });
    expect(uptimeParts(-5)).toEqual({ days: 0, hours: 0, minutes: 0 });
});

describe('backupState', () => {
    const ok = { at: '2026-11-30T03:30:00.000Z', ok: true, durationMs: 5 };
    const failed = { at: '2026-11-30T03:30:00.000Z', ok: false, durationMs: 5, error: 'disk full' };

    test('running wins', () => {
        expect(backupState({ enabled: true, running: true, lastRun: failed })).toBe('running');
    });

    test('off only when nothing has run', () => {
        expect(backupState({ enabled: false, running: false, lastRun: null })).toBe('off');
        expect(backupState({ enabled: false, running: false, lastRun: ok })).toBe('ok');
    });

    test('never, ok, failed', () => {
        expect(backupState({ enabled: true, running: false, lastRun: null })).toBe('never');
        expect(backupState({ enabled: true, running: false, lastRun: ok })).toBe('ok');
        expect(backupState({ enabled: true, running: false, lastRun: failed })).toBe('failed');
    });
});

test('lastError is only for a failed run', () => {
    expect(lastError(null)).toBeNull();
    expect(lastError({ at: '', ok: true, durationMs: 1 })).toBeNull();
    expect(lastError({ at: '', ok: false, durationMs: 1, error: 'boom' })).toBe('boom');
    expect(lastError({ at: '', ok: false, durationMs: 1 })).toBe('');
});

test('dateRange', () => {
    expect(dateRange(null, null)).toBeNull();
    expect(dateRange('2026-11-30', '2026-11-30')).toBe('2026-11-30');
    expect(dateRange('2026-11-01', '2026-11-30')).toBe('2026-11-01 → 2026-11-30');
});

test('formatWhen', () => {
    expect(formatWhen(null)).toBe('—');
    expect(formatWhen('')).toBe('—');
    expect(formatWhen('not a date')).toBe('not a date');
    const local = new Date(2026, 10, 30, 3, 5, 9);
    expect(formatWhen(local.toISOString())).toBe('2026-11-30 03:05:09');
});
