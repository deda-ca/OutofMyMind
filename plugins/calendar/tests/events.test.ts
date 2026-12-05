// Times are Jarvis's (the server's): the tests run in Toronto, as v1's did.
process.env.TZ = 'America/Toronto';

import { describe, expect, it } from 'vitest';

import { changeEvent, hasAttendees, isRepeating, localZone, masterStart, newEvent, occurrences, skipOccurrence, uidOf } from '../src/events.ts';
import { remindAt } from '../src/reminders.ts';

// Events in iCalendar (docs/calendar.md): v1's calendar tests ported (a repeating event in a time zone, a skipped and a
// moved occurrence, its own alarm; what Jarvis writes read back), and what v2 adds: occurrences named by when they were
// due, repeating events written in Jarvis's time zone, and never an attendee.

export const WEEKLY = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTIMEZONE',
    'TZID:America/Toronto',
    'BEGIN:STANDARD',
    'DTSTART:19701101T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
    'TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500',
    'END:STANDARD',
    'BEGIN:DAYLIGHT',
    'DTSTART:19700308T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
    'TZOFFSETFROM:-0500',
    'TZOFFSETTO:-0400',
    'END:DAYLIGHT',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:scouts@example.com',
    'DTSTART;TZID=America/Toronto:20261103T190000',
    'DTEND;TZID=America/Toronto:20261103T203000',
    'RRULE:FREQ=WEEKLY;COUNT=6',
    'EXDATE;TZID=America/Toronto:20261117T190000',
    'SUMMARY:Scouts meeting',
    'LOCATION:Church hall',
    'BEGIN:VALARM',
    'TRIGGER:-PT1H',
    'ACTION:DISPLAY',
    'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:scouts@example.com',
    'RECURRENCE-ID;TZID=America/Toronto:20261124T190000',
    'DTSTART;TZID=America/Toronto:20261124T183000',
    'DTEND;TZID=America/Toronto:20261124T200000',
    'SUMMARY:Scouts meeting (early)',
    'END:VEVENT',
    'END:VCALENDAR'
].join('\r\n');

const NOV = new Date('2026-11-01T00:00:00Z');
const DEC_END = new Date('2026-12-31T00:00:00Z');

describe('events', () => {
    it('reads a repeating event in a time zone, one occurrence skipped and one moved, with its own alarm', () => {
        const list = occurrences(WEEKLY, NOV, DEC_END);
        // 6 weekly from Nov 3, minus Nov 17.
        expect(list.map((o) => [o.start.toISOString(), o.summary])).toEqual([
            ['2026-11-04T00:00:00.000Z', 'Scouts meeting'], // Nov 3, 19:00 EST (after the switch on Nov 1)
            ['2026-11-11T00:00:00.000Z', 'Scouts meeting'],
            ['2026-11-24T23:30:00.000Z', 'Scouts meeting (early)'],
            ['2026-12-02T00:00:00.000Z', 'Scouts meeting'],
            ['2026-12-09T00:00:00.000Z', 'Scouts meeting']
        ]);
        expect(list[0]).toMatchObject({ recurring: true, alarmBefore: 3600, location: 'Church hall', uid: 'scouts@example.com', recurrenceId: '2026-11-04T00:00:00.000Z', attendees: false });
        // The moved one is named by when it was due, not where it went.
        expect(list[2]!.recurrenceId).toBe('2026-11-25T00:00:00.000Z');
        expect(masterStart(WEEKLY).toISOString()).toBe('2026-11-04T00:00:00.000Z');
        expect(isRepeating(WEEKLY)).toBe(true);
        expect(uidOf(WEEKLY)).toBe('scouts@example.com');
        // Only what overlaps the window.
        expect(occurrences(WEEKLY, new Date('2026-11-10T00:00:00Z'), new Date('2026-11-12T00:00:00Z'))).toHaveLength(1);
    });

    it('writes events that read back the same, in UTC, with nobody invited; changes keep the length', () => {
        const made = newEvent({ summary: 'Dentist', start: new Date('2026-11-12T20:00:00Z'), end: new Date('2026-11-12T21:00:00Z'), location: 'Smile Dental', reminderMinutes: 30 });
        expect(uidOf(made.ics)).toBe(made.uid);
        const [o] = occurrences(made.ics, new Date('2026-11-12T00:00:00Z'), new Date('2026-11-13T00:00:00Z'));
        expect([o!.summary, o!.location, o!.start.toISOString(), o!.end.toISOString(), o!.alarmBefore, o!.recurring]).toEqual([
            'Dentist',
            'Smile Dental',
            '2026-11-12T20:00:00.000Z',
            '2026-11-12T21:00:00.000Z',
            1800,
            false
        ]);
        expect(made.ics).toMatch(/DTSTART:20261112T200000Z/);
        expect(made.ics).not.toMatch(/ATTENDEE|ORGANIZER|VTIMEZONE/);
        expect(hasAttendees(made.ics)).toBe(false);
        // Moved an hour later, retitled; the length stays.
        const changed = changeEvent(made.ics, { summary: 'Dentist (cleaning)', start: new Date('2026-11-12T21:00:00Z') });
        const [c] = occurrences(changed, new Date('2026-11-12T00:00:00Z'), new Date('2026-11-13T00:00:00Z'));
        expect([c!.summary, c!.start.toISOString(), c!.end.toISOString(), c!.alarmBefore]).toEqual(['Dentist (cleaning)', '2026-11-12T21:00:00.000Z', '2026-11-12T22:00:00.000Z', 1800]);
        expect(changed).toMatch(/SEQUENCE:1/);
        // A place emptied is gone.
        expect(changeEvent(changed, { location: '' })).not.toMatch(/LOCATION/);
        // All day.
        const day = newEvent({ summary: 'Holiday', start: new Date(2026, 11, 25), end: new Date(2026, 11, 26), allDay: true });
        const [h] = occurrences(day.ics, new Date(2026, 11, 24), new Date(2026, 11, 27));
        expect(h).toMatchObject({ allDay: true, start: new Date(2026, 11, 25), end: new Date(2026, 11, 26) });
        expect(day.ics).toMatch(/DTSTART;VALUE=DATE:20261225/);
    });

    it('skips one occurrence by when it was due, taking its changed copy with it', () => {
        // The moved one (due Nov 24 19:00, moved to 18:30) and its change go.
        const skipped = skipOccurrence(WEEKLY, new Date('2026-11-25T00:00:00Z'));
        expect(occurrences(skipped, NOV, DEC_END).map((o) => o.start.toISOString().slice(0, 10))).toEqual(['2026-11-04', '2026-11-11', '2026-12-02', '2026-12-09']);
        expect(skipped).not.toMatch(/RECURRENCE-ID/);
        const skip2 = skipOccurrence(WEEKLY, new Date('2026-12-02T00:00:00Z'));
        expect(occurrences(skip2, NOV, DEC_END).map((o) => o.start.toISOString().slice(0, 10))).toEqual(['2026-11-04', '2026-11-11', '2026-11-24', '2026-12-09']);
        // In the event's own zone.
        expect(skip2).toMatch(/EXDATE;TZID=America\/Toronto:20261201T190000/);
    });

    it('writes a repeating event in Jarvis’s time zone, so it stays at its hour across daylight saving', () => {
        const zone = localZone(2026);
        expect(zone.component.toString()).toMatch(/TZID:America\/Toronto/);
        expect(zone.component.toString()).toMatch(/BYMONTH=3;BYDAY=2SU/);
        expect(zone.component.toString()).toMatch(/BYMONTH=11;BYDAY=1SU/);
        // Tuesdays at 19:00 from 20 October, across the change on 1 November.
        const made = newEvent({ summary: 'Choir', start: new Date(2026, 9, 20, 19, 0), end: new Date(2026, 9, 20, 20, 0), repeat: { every: 'week' } }, zone);
        expect(made.ics).toMatch(/DTSTART;TZID=America\/Toronto:20261020T190000/);
        expect(made.ics).toMatch(/RRULE:FREQ=WEEKLY/);
        const hours = occurrences(made.ics, new Date(2026, 9, 19), new Date(2026, 10, 20)).map((o) => `${o.start.getDate()} ${o.start.getHours()}:00`);
        expect(hours).toEqual(['20 19:00', '27 19:00', '3 19:00', '10 19:00', '17 19:00']);
        // Weekdays, until a day.
        const weekdays = newEvent(
            {
                summary: 'Standup',
                start: new Date(2026, 11, 3, 9),
                end: new Date(2026, 11, 3, 9, 15),
                repeat: { every: 'day', days: ['mon', 'tue', 'wed', 'thu', 'fri'], until: new Date(2026, 11, 8, 23, 59) }
            },
            zone
        );
        expect(occurrences(weekdays.ics, new Date(2026, 11, 1), new Date(2026, 11, 31)).map((o) => o.start.getDate())).toEqual([3, 4, 7, 8]);
        // A series stops repeating.
        expect(isRepeating(changeEvent(made.ics, { repeat: null }))).toBe(false);
    });

    it('moves a series in its own zone, and sees attendees and orphaned occurrences', () => {
        const moved = changeEvent(WEEKLY, { start: new Date(2026, 10, 3, 20, 0) });
        expect(moved).toMatch(/DTSTART;TZID=America\/Toronto:20261103T200000/);
        const invite = WEEKLY.replace('SUMMARY:Scouts meeting (early)', 'SUMMARY:Scouts meeting (early)\r\nATTENDEE:mailto:leader@example.com');
        expect(hasAttendees(invite)).toBe(true);
        // An invitation to one occurrence only: its series isn't in the object.
        const orphan = WEEKLY.replace(/BEGIN:VEVENT\r\nUID:scouts@example.com\r\nDTSTART[\s\S]*?END:VEVENT\r\n/, '');
        const list = occurrences(orphan, NOV, DEC_END);
        expect(list.map((o) => o.summary)).toEqual(['Scouts meeting (early)']);
    });

    it('says when to remind: the event’s alarm, else the default; all-day at 08:00', () => {
        const at3 = new Date(2026, 10, 12, 15, 0);
        expect(remindAt({ start: at3, allDay: false, alarmBefore: null }, 15).getMinutes()).toBe(45);
        expect(remindAt({ start: at3, allDay: false, alarmBefore: 3600 }, 15).getHours()).toBe(14);
        expect(remindAt({ start: new Date(2026, 10, 12), allDay: true, alarmBefore: null }, 15).getHours()).toBe(8);
    });
});
