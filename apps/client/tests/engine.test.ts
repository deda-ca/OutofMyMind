import { describe, expect, it } from 'vitest';
import { appendLog, canStart, canStop, logLines, runningFor } from '../src/pages/ai/common/engine.ts';

// The Engines screen's logic (docs/engines.md, Client: AI → Engines).

describe('Start and Stop', () => {
    it('offers Start to a stopped or failed engine Jarvis runs, and Stop to a starting or running one', () => {
        expect(canStart({ managed: true, enabled: true, status: 'stopped' })).toBe(true);
        expect(canStart({ managed: true, enabled: true, status: 'failed' })).toBe(true);
        expect(canStart({ managed: true, enabled: true, status: 'running' })).toBe(false);
        expect(canStart({ managed: false, enabled: true, status: 'stopped' })).toBe(false);
        // Turned off: no Start, whatever its status (docs/engines.md, Turning an engine off).
        expect(canStart({ managed: true, enabled: false, status: 'stopped' })).toBe(false);
        expect(canStop({ managed: true, status: 'starting' })).toBe(true);
        expect(canStop({ managed: true, status: 'running' })).toBe(true);
        expect(canStop({ managed: true, status: 'stopping' })).toBe(false);
        expect(canStop({ managed: false, status: 'running' })).toBe(false);
    });
});

describe('appendLog', () => {
    it('adds a read, starts over on reset, and keeps the last lines whole', () => {
        expect(appendLog('a\n', { text: 'b\n', offset: 4, reset: false })).toBe('a\nb\n');
        expect(appendLog('a\n', { text: 'new\n', offset: 4, reset: true })).toBe('new\n');
        expect(appendLog('line one\nline two\n', { text: 'line three\n', offset: 0, reset: false }, 15)).toBe('line three\n');
    });
});

describe('runningFor', () => {
    it('counts days, hours and minutes since the start', () => {
        const now = Date.parse('2026-11-30T12:00:00Z');
        expect(runningFor('2026-11-29T09:30:00Z', now)).toEqual({ days: 1, hours: 2, minutes: 30 });
        expect(runningFor(null, now)).toBeNull();
    });
});

describe('Log colors', () => {
    it('colors by the level letter, and lets a line without one follow the line before', () => {
        const rows = logLines('[jarvis] start\n[55735] 0.00.802.398 E load failed\n  detail\n[55735] 0.00.9 W slow\n[55735] 0.01.0 I ok\n');
        expect(rows.map((r) => r.level)).toEqual([null, 'error', 'error', 'warn', null, null]);
        expect(rows.map((r) => r.text).join('')).toContain('E load failed');
    });
});
