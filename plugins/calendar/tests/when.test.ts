process.env.TZ = 'America/Toronto';

import { describe, expect, it } from 'vitest';

import { describeWhen, parseDay, parseEnd, parseStart, span } from '../src/when.ts';

// The Calendar's times (docs/calendar.md): what the model passes as said, to a moment, and said back.

// Thursday 3 December 2026, 14:20.
const NOW = new Date(2026, 11, 3, 14, 20);
const local = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

describe('when', () => {
    it('reads a start as said', () => {
        expect(local(parseStart('friday 12:00', NOW).at)).toBe('2026-12-04 12:00');
        expect(local(parseStart('tomorrow at 3pm', NOW).at)).toBe('2026-12-04 15:00');
        expect(local(parseStart('2026-12-12 15:00', NOW).at)).toBe('2026-12-12 15:00');
        expect(local(parseStart('2026-12-12T15:00', NOW).at)).toBe('2026-12-12 15:00');
        expect(local(parseStart('Dec 12 9:30am', NOW).at)).toBe('2026-12-12 09:30');
        expect(local(parseStart('next monday noon', NOW).at)).toBe('2026-12-07 12:00');
        expect(local(parseStart('in 2 hours', NOW).at)).toBe('2026-12-03 16:20');
        // A time alone: today, or tomorrow once it has passed.
        expect(local(parseStart('18:00', NOW).at)).toBe('2026-12-03 18:00');
        expect(local(parseStart('9am', NOW).at)).toBe('2026-12-04 09:00');
        // A day alone: all day.
        expect(parseStart('Dec 12', NOW)).toEqual({ at: new Date(2026, 11, 12), dayOnly: true });
        expect(parseStart('12 december', NOW)).toEqual({ at: new Date(2026, 11, 12), dayOnly: true });
        expect(parseStart('saturday', NOW)).toEqual({ at: new Date(2026, 11, 5), dayOnly: true });
        expect(() => parseStart('someday soon', NOW)).toThrow(/isn't a day/);
        expect(() => parseStart('friday 25:00', NOW)).toThrow();
    });

    it('reads an end on the start’s day, and days', () => {
        const start = new Date(2026, 11, 4, 12, 0);
        expect(local(parseEnd('14:00', start, NOW))).toBe('2026-12-04 14:00');
        expect(local(parseEnd('02:00', new Date(2026, 11, 4, 22, 0), NOW))).toBe('2026-12-05 02:00');
        expect(local(parseEnd('saturday 10:00', start, NOW))).toBe('2026-12-05 10:00');
        expect(local(parseDay('today', NOW))).toBe('2026-12-03 00:00');
        expect(local(parseDay('in 3 days', NOW))).toBe('2026-12-06 00:00');
    });

    it('says times back', () => {
        expect(describeWhen(new Date(2026, 11, 4, 12), new Date(2026, 11, 4, 13), false, NOW)).toBe('tomorrow, 12:00–13:00');
        expect(describeWhen(new Date(2026, 11, 9, 10), new Date(2026, 11, 9, 11), false, NOW)).toBe('Wednesday 9 December, 10:00–11:00');
        expect(describeWhen(new Date(2026, 11, 3), new Date(2026, 11, 4), true, NOW)).toBe('today, all day');
        expect(span(new Date(2026, 11, 24), new Date(2026, 11, 27), true, NOW)).toBe('all day, to Saturday 26 December');
        expect(span(new Date(2026, 11, 4, 22), new Date(2026, 11, 5, 2), false, NOW)).toBe('22:00 to Saturday 5 December at 02:00');
        expect(describeWhen(new Date(2027, 0, 4, 9), new Date(2027, 0, 4, 10), false, NOW)).toBe('Monday 4 January 2027, 09:00–10:00');
    });
});
