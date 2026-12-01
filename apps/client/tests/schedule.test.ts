import { describe, expect, it } from 'vitest';
import type { Schedule } from '@jarvis/api';

import { clockText, groups, isDone, progress, timeLeft } from '../src/pages/assistant/common/schedule.ts';

// The Schedules screen's helpers (docs/schedules.md): the groups, a timer's countdown and its bar.

const NOW = Date.parse('2026-12-01T10:00:00.000Z');

function schedule(change: Partial<Schedule> = {}): Schedule {
    return {
        _id: 1,
        createdAt: '2026-12-01T09:58:00.000Z',
        updatedAt: '2026-12-01T09:58:00.000Z',
        kind: 'timer',
        title: 'Oven',
        message: '',
        instructions: '',
        start: '2026-12-01T09:58:00.000Z',
        repeat: null,
        next: '2026-12-01T10:03:00.000Z',
        enabled: true,
        duration: 300_000,
        pausedLeft: null,
        notify: { untilAcknowledged: false },
        snooze: 300_000,
        agent: null,
        allowChanges: false,
        conversationId: null,
        source: { kind: 'conversation', id: 5 },
        last: null,
        repeatText: null,
        ringing: null,
        ...change
    };
}

describe('schedule helpers', () => {
    it('groups timers, then alarms, then reminders and tasks, leaving out empty groups', () => {
        const list = [schedule({ _id: 1, kind: 'reminder' }), schedule({ _id: 2 }), schedule({ _id: 3, kind: 'task' })];
        expect(groups(list).map((group) => [group.key, group.items.map((item) => item._id)])).toEqual([
            ['timers', [2]],
            ['others', [1, 3]]
        ]);
    });

    it('counts a timer down, holds it while paused, and stops at zero', () => {
        expect(timeLeft(schedule(), NOW)).toBe(180_000);
        expect(clockText(180_000)).toBe('3:00');
        expect(clockText(3_723_400)).toBe('1:02:04');
        expect(progress(schedule(), NOW)).toBeCloseTo(0.4);
        expect(timeLeft(schedule({ next: null, pausedLeft: 42_000 }), NOW)).toBe(42_000);
        expect(timeLeft(schedule({ next: '2026-12-01T09:59:00.000Z' }), NOW)).toBe(0);
        expect(timeLeft(schedule({ kind: 'alarm' }), NOW)).toBeNull();
    });

    it('knows a one-off that went off is done, but not a paused timer', () => {
        expect(isDone(schedule({ next: null }))).toBe(true);
        expect(isDone(schedule({ next: null, pausedLeft: 1000 }))).toBe(false);
        expect(isDone(schedule())).toBe(false);
    });
});
