import { describe, expect, it } from 'vitest';
import type { ReadingSummary } from '@jarvis/api';
import { dayKey, groupOf, groupReadings, isGroupOpen, parseChoices, PINNED } from '../src/pages/app/common/reading-days.ts';

// The Read aloud list in day groups (docs/reading.md).

/** A local time, as the server would send it (ISO, UTC). */
const local = (year: number, month: number, day: number, hour = 12): string => new Date(year, month - 1, day, hour).toISOString();
const summary = (id: number, updatedAt: string, pinned = false): ReadingSummary => ({ _id: id, title: '', pinned, preview: '', length: 1, createdAt: updatedAt, updatedAt });
const now = new Date(2026, 11, 3, 15);

describe('dayKey', () => {
    it('is the local calendar day', () => {
        expect(dayKey(local(2026, 12, 3, 0))).toBe('2026-12-03');
        expect(dayKey(local(2026, 12, 3, 23))).toBe('2026-12-03');
        expect(dayKey(new Date(2026, 0, 5))).toBe('2026-01-05');
    });
});

describe('groupReadings', () => {
    it('pinned first, then one group a day in the list order, named today, yesterday, then by date', () => {
        const list = [
            summary(9, local(2026, 11, 1), true),
            summary(1, local(2026, 12, 3, 14)),
            summary(2, local(2026, 12, 3, 1)),
            summary(3, local(2026, 12, 2)),
            summary(4, local(2026, 11, 30)),
            summary(5, local(2025, 11, 30))
        ];
        const groups = groupReadings(list, now, 'en-US');
        expect(groups.map((group) => [group.key, group.kind, group.items.map((item) => item._id)])).toEqual([
            [PINNED, 'pinned', [9]],
            ['2026-12-03', 'today', [1, 2]],
            ['2026-12-02', 'yesterday', [3]],
            ['2026-11-30', 'date', [4]],
            ['2025-11-30', 'date', [5]]
        ]);
        expect(groups[3]!.date).toBe('Mon, Nov 30');
        expect(groups[4]!.date).toBe('Sun, Nov 30, 2025');
    });

    it('yesterday across a month and a year', () => {
        expect(groupReadings([summary(1, local(2025, 12, 31))], new Date(2026, 0, 1, 9))[0]!.kind).toBe('yesterday');
    });

    it('no texts, no groups', () => {
        expect(groupReadings([], now)).toEqual([]);
    });
});

describe('groupOf', () => {
    it('the group a text is in', () => {
        const groups = groupReadings([summary(1, local(2026, 12, 3)), summary(2, local(2026, 11, 20))], now);
        expect(groupOf(groups, 2)).toBe('2026-11-20');
        expect(groupOf(groups, 7)).toBeNull();
        expect(groupOf(groups, null)).toBeNull();
    });
});

describe('isGroupOpen', () => {
    it('pinned and today open, older days closed, unless chosen', () => {
        expect(isGroupOpen({ key: PINNED, kind: 'pinned' }, {})).toBe(true);
        expect(isGroupOpen({ key: '2026-12-03', kind: 'today' }, {})).toBe(true);
        expect(isGroupOpen({ key: '2026-12-02', kind: 'yesterday' }, {})).toBe(false);
        expect(isGroupOpen({ key: '2026-11-30', kind: 'date' }, { '2026-11-30': true })).toBe(true);
        expect(isGroupOpen({ key: '2026-12-03', kind: 'today' }, { '2026-12-03': false })).toBe(false);
    });
});

describe('parseChoices', () => {
    it('reads an object of booleans, and nothing else', () => {
        expect(parseChoices('{"2026-12-01":true,"pinned":false,"x":1}')).toEqual({ '2026-12-01': true, pinned: false });
        expect(parseChoices('[true]')).toEqual({});
        expect(parseChoices('null')).toEqual({});
        expect(parseChoices('not json')).toEqual({});
        expect(parseChoices(null)).toEqual({});
    });
});
