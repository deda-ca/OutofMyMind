import { describe, expect, it } from 'vitest';

import { describeIn, describeRepeat, describeTime, nextAfter, parseSpokenDuration, parseTime, parseWhen } from '../../src/utility/when.ts';

// When schedules go off (docs/schedules.md): v1's tests of what the model passes (durations, times, dates, repeats), the
// next time, and saying it. Times are local.

// Monday 9 November 2026, 20:15 local.
const MON = new Date(2026, 10, 9, 20, 15);
const local = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

describe('when', () => {
    it('reads durations and times as people say them', () => {
        expect(parseSpokenDuration('10m')).toBe(600_000);
        expect(parseSpokenDuration('1h30m')).toBe(90 * 60_000);
        expect(parseSpokenDuration('1 hour and 30 minutes')).toBe(90 * 60_000);
        expect(parseSpokenDuration('90 seconds')).toBe(90_000);
        expect(parseSpokenDuration('an hour')).toBe(3_600_000);
        expect(parseSpokenDuration('half an hour')).toBe(1_800_000);
        expect(parseSpokenDuration('1:30')).toBe(90 * 60_000);
        expect(parseSpokenDuration('in 2 hours')).toBe(7_200_000);
        expect(parseSpokenDuration('5')).toBe(5 * 60_000);
        expect(() => parseSpokenDuration('soonish')).toThrow();
        expect(parseTime('06:45')).toEqual([6, 45]);
        expect(parseTime('7am')).toEqual([7, 0]);
        expect(parseTime('6:30 p.m.')).toEqual([18, 30]);
        expect(parseTime('12am')).toEqual([0, 0]);
        expect(parseTime('noon')).toEqual([12, 0]);
        expect(() => parseTime('25:00')).toThrow();
    });

    it('works out in, at, tomorrow, weekdays and every', () => {
        expect(local(parseWhen({ in: '10m' }, MON).start)).toBe('2026-11-09 20:25');
        // 7:00 has passed today: tomorrow.
        expect(local(parseWhen({ time: '07:00' }, MON).start)).toBe('2026-11-10 07:00');
        expect(local(parseWhen({ time: '21:00' }, MON).start)).toBe('2026-11-09 21:00');
        expect(local(parseWhen({ time: '9am', date: 'friday' }, MON).start)).toBe('2026-11-13 09:00');
        expect(() => parseWhen({ time: '07:00', date: '2026-11-09' }, MON)).toThrow(/already passed/);
        const wake = parseWhen({ time: '06:45', repeat: 'weekdays' }, MON);
        expect(local(wake.start)).toBe('2026-11-10 06:45');
        expect(describeRepeat(wake.repeat!, wake.start)).toBe('every weekday at 06:45');
        // Friday's 06:45 → next is Monday.
        expect(local(nextAfter(wake.start, wake.repeat, new Date(2026, 10, 13, 7, 0))!)).toBe('2026-11-16 06:45');
        const bins = parseWhen({ time: '19:00', days: ['tue', 'thu'] }, MON);
        expect(local(bins.start)).toBe('2026-11-10 19:00');
        expect(local(nextAfter(bins.start, bins.repeat, bins.start)!)).toBe('2026-11-12 19:00');
        expect(describeRepeat(bins.repeat!, bins.start)).toBe('every Tuesday and Thursday at 19:00');
        const water = parseWhen({ every: '2h' }, MON);
        expect(local(water.start)).toBe('2026-11-09 22:15');
        expect(local(nextAfter(water.start, water.repeat, water.start)!)).toBe('2026-11-10 00:15');
        const rent = parseWhen({ time: '09:00', date: '2026-12-31', repeat: 'monthly' }, MON);
        // Months without a 31st are skipped.
        expect(local(nextAfter(rent.start, rent.repeat, rent.start)!)).toBe('2027-01-31 09:00');
        expect(local(nextAfter(rent.start, rent.repeat, new Date(2027, 0, 31, 10))!)).toBe('2027-03-31 09:00');
        expect(describeTime(new Date(2026, 10, 10, 6, 45), MON)).toBe('tomorrow at 06:45');
        expect(() => parseWhen({}, MON)).toThrow(/Say when/);
    });

    it('stops a repeat after its last day, that day included', () => {
        const daily = parseWhen({ time: '08:00', repeat: 'daily', until: 'friday' }, MON);
        expect(local(nextAfter(daily.start, daily.repeat, new Date(2026, 10, 12, 9))!)).toBe('2026-11-13 08:00');
        expect(nextAfter(daily.start, daily.repeat, new Date(2026, 10, 13, 9))).toBeNull();
        expect(describeRepeat(daily.repeat!, daily.start)).toBe('every day at 08:00, until 13 November 2026');
    });

    it('keeps a repeat at its wall-clock time across a daylight-saving change', () => {
        const start = new Date(2026, 2, 6, 7, 0);
        const later = nextAfter(start, { every: 'day' }, new Date(2026, 3, 1, 8, 0))!;
        expect([later.getHours(), later.getMinutes()]).toEqual([7, 0]);
    });

    it('says how long until', () => {
        expect(describeIn(30_000)).toBe('in 30 seconds');
        expect(describeIn(5 * 60_000)).toBe('in 5 minutes');
        expect(describeIn(130 * 60_000)).toBe('in 2 hours 10 minutes');
        expect(describeIn(3 * 86_400_000)).toBe('in 3 days');
    });
});
