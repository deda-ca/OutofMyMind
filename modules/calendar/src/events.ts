import crypto from 'node:crypto';

import ICAL from 'ical.js';

import type { Repeat } from '@jarvis/module';

import type { Occurrence } from './types.ts';

// Events in iCalendar (RFC 5545), with ical.js (docs/calendar.md): reading what a server has (repeating events expanded
// over a window, skipped dates, changed occurrences, their alarms), and writing what Jarvis adds or changes. Ported from
// v1's plugin. An event that doesn't repeat is written in UTC, so every client shows it right without a time zone; a
// repeating one in Jarvis's time zone, with its definition, so "every Tuesday at 19:00" stays at 19:00 across a
// daylight-saving change. Nobody is invited: no ATTENDEE or ORGANIZER is ever written.

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** The most steps a repeat is followed for one window (a daily event of 20 years is ~7,300). */
const STEPS_MAX = 20_000;

/** Registers every VTIMEZONE of the object, so times written with a TZID come out right. */
function registerZones(root: ICAL.Component): void {
    for (const tz of root.getAllSubcomponents('vtimezone')) {
        const zone = new ICAL.Timezone(tz);
        if (zone.tzid && !ICAL.TimezoneService.has(zone.tzid)) ICAL.TimezoneService.register(zone);
    }
}

function parse(ics: string): ICAL.Component {
    const root = new ICAL.Component(ICAL.parse(ics));
    registerZones(root);
    return root;
}

const text = (value: unknown) => (typeof value === 'string' ? value : value ? String(value) : '');

/** The event of the object that isn't a changed occurrence (the series, or the only event). */
function master(root: ICAL.Component): ICAL.Component {
    const vevent = root.getAllSubcomponents('vevent').find((item) => !item.hasProperty('recurrence-id')) ?? root.getFirstSubcomponent('vevent');
    if (!vevent) throw new Error('No event in it.');
    return vevent;
}

/** The alarm, as seconds before the start (the first DISPLAY or AUDIO alarm relative to the start, or at a time). */
function alarmOf(vevent: ICAL.Component, start: ICAL.Time | null): number | null {
    for (const alarm of vevent.getAllSubcomponents('valarm')) {
        const action = text(alarm.getFirstPropertyValue('action')).toUpperCase();
        if (action && action !== 'DISPLAY' && action !== 'AUDIO') continue;
        const trigger = alarm.getFirstProperty('trigger');
        const value = trigger?.getFirstValue();
        if (value instanceof ICAL.Duration && trigger?.getParameter('related') !== 'END') return Math.max(0, -value.toSeconds());
        if (value instanceof ICAL.Time && start) return Math.max(0, Math.round((start.toJSDate().getTime() - value.toJSDate().getTime()) / 1000));
    }
    return null;
}

/** The occurrences of the events in `ics` that overlap [from, to), cancelled ones left out, by start. */
export function occurrences(ics: string, from: Date, to: Date, max = 1000): Occurrence[] {
    const root = parse(ics);
    const out: Occurrence[] = [];
    const vevents = root.getAllSubcomponents('vevent');
    // A changed occurrence (RECURRENCE-ID) replaces its series' for that date; one without its series in the object (an
    // invitation to that occurrence alone) is an event of its own.
    const masters = vevents.filter((item) => !item.hasProperty('recurrence-id'));
    const exceptions = vevents.filter((item) => item.hasProperty('recurrence-id'));
    const masterUids = new Set(masters.map((item) => text(item.getFirstPropertyValue('uid'))));
    const orphans = exceptions.filter((item) => !masterUids.has(text(item.getFirstPropertyValue('uid'))));

    const push = (event: ICAL.Event, item: ICAL.Event, start: ICAL.Time, end: ICAL.Time | null, recurrenceId: ICAL.Time | null) => {
        const allDay = start.isDate;
        const s = start.toJSDate();
        const e = end ? end.toJSDate() : new Date(s.getTime() + (allDay ? DAY : HOUR));
        // An event with no length is there at its start.
        if ((e > s ? e <= from : s < from) || s >= to) return;
        out.push({
            uid: event.uid,
            recurrenceId: recurrenceId ? recurrenceId.toJSDate().toISOString() : null,
            summary: text(item.summary).trim() || '(no title)',
            location: text(item.location).trim(),
            description: text(item.description).trim(),
            start: s,
            end: e > s ? e : s,
            allDay,
            recurring: recurrenceId !== null,
            alarmBefore: alarmOf(item.component, start),
            status: text(item.component.getFirstPropertyValue('status')).toUpperCase(),
            attendees: item.component.getAllProperties('attendee').length > 0
        });
    };

    for (const component of [...masters, ...orphans]) {
        const event = new ICAL.Event(component);
        if (!event.startDate) continue;
        if (!event.isRecurring()) {
            push(event, event, event.startDate, event.endDate, null);
            continue;
        }
        for (const exception of exceptions) if (exception.getFirstPropertyValue('uid') === event.uid) event.relateException(exception);
        const iterator = event.iterator();
        for (let next = iterator.next(), steps = 0; next && steps < STEPS_MAX && out.length < max; next = iterator.next(), steps++) {
            const details = event.getOccurrenceDetails(next);
            // A changed occurrence may have moved before the window's end though its date is after: look a day further.
            if (next.toJSDate().getTime() >= to.getTime() + DAY && details.startDate.toJSDate() >= to) break;
            push(event, details.item, details.startDate, details.endDate, details.recurrenceId);
        }
    }
    return out.filter((item) => item.status !== 'CANCELLED').sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** When the series (or the only event) starts. */
export function masterStart(ics: string): Date {
    return new ICAL.Event(master(parse(ics))).startDate.toJSDate();
}

/** The UID of the (first) event in an object. */
export function uidOf(ics: string): string {
    return text(parse(ics).getFirstSubcomponent('vevent')?.getFirstPropertyValue('uid'));
}

/** Whether the series (or the only event) repeats. */
export function isRepeating(ics: string): boolean {
    return new ICAL.Event(master(parse(ics))).isRecurring();
}

/** Whether any event of the object has other people on it. */
export function hasAttendees(ics: string): boolean {
    return parse(ics)
        .getAllSubcomponents('vevent')
        .some((item) => item.getAllProperties('attendee').length > 0);
}

/** What Jarvis adds, or changes in an event. */
export interface EventInput {
    summary: string;
    start: Date;
    end: Date;
    allDay?: boolean;
    location?: string;
    description?: string;
    /** Minutes before to remind (an alarm on the event, seen by every client). */
    reminderMinutes?: number;
    /** How it repeats (Schedules' repeat, as said); null: it stops repeating. */
    repeat?: Repeat | null;
}

const utc = (date: Date) => ICAL.Time.fromJSDate(date, true);

function dateOnly(date: Date): ICAL.Time {
    return ICAL.Time.fromData({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), isDate: true });
}

/** A time in a zone (Jarvis's, or the event's own), or UTC without one. */
function zoned(date: Date, zone: ICAL.Timezone | null): ICAL.Time {
    return zone ? utc(date).convertToZone(zone) : utc(date);
}

function setTime(vevent: ICAL.Component, name: 'dtstart' | 'dtend', value: ICAL.Time): void {
    vevent.removeAllProperties(name);
    const property = new ICAL.Property(name);
    if (!value.isDate && value.zone && value.zone !== ICAL.Timezone.utcTimezone && value.zone !== ICAL.Timezone.localTimezone) property.setParameter('tzid', value.zone.tzid);
    property.setValue(value);
    vevent.addProperty(property);
}

function setTimes(vevent: ICAL.Component, input: Pick<EventInput, 'start' | 'end' | 'allDay'>, zone: ICAL.Timezone | null): void {
    vevent.removeAllProperties('duration');
    if (input.allDay) {
        setTime(vevent, 'dtstart', dateOnly(input.start));
        setTime(vevent, 'dtend', dateOnly(new Date(Math.max(input.end.getTime(), input.start.getTime() + DAY))));
    } else {
        setTime(vevent, 'dtstart', zoned(input.start, zone));
        setTime(vevent, 'dtend', zoned(input.end, zone));
    }
}

function setText(vevent: ICAL.Component, name: string, value: string | undefined): void {
    if (value === undefined) return;
    if (value.trim()) vevent.updatePropertyWithValue(name, value.trim());
    else vevent.removeAllProperties(name);
}

function setAlarm(vevent: ICAL.Component, minutes: number | undefined): void {
    if (minutes === undefined) return;
    for (const alarm of vevent.getAllSubcomponents('valarm')) vevent.removeSubcomponent(alarm);
    const alarm = new ICAL.Component('valarm');
    alarm.addPropertyWithValue('action', 'DISPLAY');
    alarm.addPropertyWithValue('description', 'Reminder');
    alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-Math.max(0, minutes) * 60));
    vevent.addSubcomponent(alarm);
}

const ICAL_DAYS = { sun: 'SU', mon: 'MO', tue: 'TU', wed: 'WE', thu: 'TH', fri: 'FR', sat: 'SA' } as const;

/** Schedules' repeat as an RRULE. An event repeats daily at most often. */
export function recurOf(repeat: Repeat, start: Date, allDay: boolean): ICAL.Recur {
    if (repeat.every === 'minute' || repeat.every === 'hour') throw new RepeatError('An event repeats daily at most often (daily, weekdays, weekly, monthly, yearly, or day names).');
    const days = repeat.days?.map((day) => ICAL_DAYS[day]);
    const data: Parameters<typeof ICAL.Recur.fromData>[0] = {
        freq: repeat.every === 'day' ? (days?.length ? 'WEEKLY' : 'DAILY') : repeat.every === 'week' ? 'WEEKLY' : repeat.every === 'month' ? 'MONTHLY' : 'YEARLY',
        ...((repeat.interval ?? 1) > 1 ? { interval: repeat.interval } : {}),
        ...(days?.length ? { byday: days } : {})
    };
    // UNTIL is in UTC for a timed event (RFC 5545), a date for an all-day one; the last day counts.
    if (repeat.until) data.until = allDay ? dateOnly(repeat.until) : utc(new Date(Math.max(repeat.until.getTime(), start.getTime())));
    return ICAL.Recur.fromData(data);
}

/** A repeat that an event can't have. */
export class RepeatError extends Error {}

/** A new event, as a whole iCalendar object. `zone` is Jarvis's time zone, used when it repeats. */
export function newEvent(input: EventInput, zone: LocalZone | null = null): { uid: string; ics: string } {
    const uid = `${crypto.randomUUID()}@jarvis`;
    const calendar = new ICAL.Component(['vcalendar', [], []]);
    calendar.addPropertyWithValue('version', '2.0');
    calendar.addPropertyWithValue('prodid', '-//Jarvis//Calendar//EN');
    const vevent = new ICAL.Component('vevent');
    vevent.addPropertyWithValue('uid', uid);
    vevent.addPropertyWithValue('dtstamp', utc(new Date()));
    vevent.addPropertyWithValue('summary', input.summary);
    const repeating = Boolean(input.repeat) && !input.allDay && zone !== null;
    if (repeating) calendar.addSubcomponent(copy(zone!.component));
    setTimes(vevent, input, repeating ? zone!.zone : null);
    if (input.repeat) vevent.addPropertyWithValue('rrule', recurOf(input.repeat, input.start, input.allDay ?? false));
    setText(vevent, 'location', input.location);
    setText(vevent, 'description', input.description);
    setAlarm(vevent, input.reminderMinutes);
    calendar.addSubcomponent(vevent);
    return { uid, ics: calendar.toString() };
}

/**
 * The object with its series (or only event) changed: what's given replaces what's there. A start or end moves it; the
 * other keeps its length. Times stay in the zone they were in (a repeating one), else are written in UTC.
 */
export function changeEvent(ics: string, change: Partial<EventInput>, zone: LocalZone | null = null): string {
    const root = parse(ics);
    const vevent = master(root);
    const event = new ICAL.Event(vevent);
    setText(vevent, 'summary', change.summary);
    setText(vevent, 'location', change.location);
    setText(vevent, 'description', change.description);
    const wasAllDay = event.startDate.isDate;
    const allDay = change.allDay ?? wasAllDay;
    if (change.start || change.end || change.allDay !== undefined) {
        const oldStart = event.startDate.toJSDate();
        const length = event.endDate ? event.endDate.toJSDate().getTime() - oldStart.getTime() : allDay ? DAY : HOUR;
        const start = change.start ?? oldStart;
        const end = change.end ?? new Date(start.getTime() + (allDay === wasAllDay ? length : allDay ? DAY : HOUR));
        // Its own zone (a repeating event written by a calendar app), else Jarvis's for a repeating one, else UTC.
        const own = event.startDate.isDate ? null : event.startDate.zone;
        const ownZone = own && own !== ICAL.Timezone.utcTimezone && own !== ICAL.Timezone.localTimezone && own.tzid ? own : null;
        const repeating = change.repeat === undefined ? event.isRecurring() : Boolean(change.repeat);
        let timeZone = ownZone;
        if (!timeZone && repeating && zone) {
            if (!root.getAllSubcomponents('vtimezone').some((item) => item.getFirstPropertyValue('tzid') === zone.zone.tzid)) root.addSubcomponent(copy(zone.component));
            timeZone = zone.zone;
        }
        setTimes(vevent, { start, end, allDay }, timeZone);
    }
    if (change.repeat !== undefined) {
        vevent.removeAllProperties('rrule');
        vevent.removeAllProperties('exdate');
        vevent.removeAllProperties('rdate');
        // The changed occurrences belonged to the old repeat.
        for (const exception of root.getAllSubcomponents('vevent').filter((item) => item.hasProperty('recurrence-id'))) root.removeSubcomponent(exception);
        if (change.repeat) vevent.addPropertyWithValue('rrule', recurOf(change.repeat, change.start ?? event.startDate.toJSDate(), allDay));
    }
    setAlarm(vevent, change.reminderMinutes);
    stamp(vevent);
    return root.toString();
}

function stamp(vevent: ICAL.Component): void {
    vevent.updatePropertyWithValue('dtstamp', utc(new Date()));
    vevent.updatePropertyWithValue('sequence', Number(vevent.getFirstPropertyValue('sequence') ?? 0) + 1);
}

/**
 * One occurrence of a repeating event left out (an EXDATE at its RECURRENCE-ID): "cancel just this one". A changed copy
 * of that occurrence, if there was one, goes too.
 */
export function skipOccurrence(ics: string, recurrenceId: Date): string {
    const root = parse(ics);
    const vevent = master(root);
    const event = new ICAL.Event(vevent);
    const property = new ICAL.Property('exdate');
    if (event.startDate.isDate) property.setValue(dateOnly(recurrenceId));
    else {
        const own = event.startDate.zone;
        if (own && own !== ICAL.Timezone.utcTimezone && own !== ICAL.Timezone.localTimezone && own.tzid) {
            property.setParameter('tzid', own.tzid);
            property.setValue(utc(recurrenceId).convertToZone(own));
        } else property.setValue(utc(recurrenceId));
    }
    vevent.addProperty(property);
    for (const exception of root.getAllSubcomponents('vevent')) {
        const id = exception.getFirstPropertyValue('recurrence-id');
        if (id instanceof ICAL.Time && Math.abs(id.toJSDate().getTime() - recurrenceId.getTime()) < 1000) root.removeSubcomponent(exception);
    }
    stamp(vevent);
    return root.toString();
}

// ------------------------------------------------------------------ Jarvis's time zone

/** Jarvis's time zone (the server's, as Schedules uses), with a VTIMEZONE written for it. */
export interface LocalZone {
    zone: ICAL.Timezone;
    component: ICAL.Component;
}

/** A copy of a component, to add to an object (a component has one parent). */
const copy = (component: ICAL.Component) => new ICAL.Component(structuredClone(component.toJSON()));
const two = (n: number) => String(n).padStart(2, '0');
const offsetText = (minutes: number) => `${minutes < 0 ? '-' : '+'}${two(Math.floor(Math.abs(minutes) / 60))}${two(Math.abs(minutes) % 60)}`;
/** Minutes east of UTC at a moment, in the server's zone. */
const offsetAt = (time: number) => -new Date(time).getTimezoneOffset();

/**
 * The server's time zone as a VTIMEZONE: its name (`America/Toronto`) and its daylight-saving changes, worked out from
 * the clock for `year` and written as yearly rules (the second Sunday of March, the last Sunday of October). A zone
 * without changes is one STANDARD part.
 */
export function localZone(year = new Date().getFullYear(), tzid = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'): LocalZone {
    const component = new ICAL.Component('vtimezone');
    component.addPropertyWithValue('tzid', tzid);
    const changes: { at: number; from: number; to: number }[] = [];
    const first = new Date(year, 0, 1).getTime();
    for (let day = 0; day < 366; day++) {
        const a = first + day * DAY;
        const b = a + DAY;
        if (offsetAt(a) === offsetAt(b)) continue;
        // The hour it changes.
        let low = a;
        let high = b;
        while (high - low > 60_000) {
            const middle = low + Math.floor((high - low) / 2 / 60_000) * 60_000;
            if (offsetAt(middle) === offsetAt(a)) low = middle;
            else high = middle;
        }
        changes.push({ at: high, from: offsetAt(a), to: offsetAt(b) });
    }
    const days = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    if (!changes.length) {
        const part = new ICAL.Component('standard');
        const offset = offsetAt(first);
        part.addPropertyWithValue('dtstart', ICAL.Time.fromData({ year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0 }));
        part.addPropertyWithValue('tzoffsetfrom', ICAL.UtcOffset.fromString(offsetText(offset)));
        part.addPropertyWithValue('tzoffsetto', ICAL.UtcOffset.fromString(offsetText(offset)));
        component.addSubcomponent(part);
    }
    for (const change of changes) {
        // The wall-clock time it changes at, in the offset before.
        const wall = new Date(change.at + change.from * 60_000);
        const month = wall.getUTCMonth() + 1;
        const date = wall.getUTCDate();
        const inMonth = new Date(Date.UTC(wall.getUTCFullYear(), month, 0)).getUTCDate();
        const nth = date + 7 > inMonth ? -1 : Math.ceil(date / 7);
        const part = new ICAL.Component(change.to > change.from ? 'daylight' : 'standard');
        part.addPropertyWithValue('dtstart', ICAL.Time.fromData({ year: wall.getUTCFullYear(), month, day: date, hour: wall.getUTCHours(), minute: wall.getUTCMinutes(), second: 0 }));
        part.addPropertyWithValue('rrule', ICAL.Recur.fromData({ freq: 'YEARLY', bymonth: [month], byday: [`${nth}${days[wall.getUTCDay()]}`] }));
        part.addPropertyWithValue('tzoffsetfrom', ICAL.UtcOffset.fromString(offsetText(change.from)));
        part.addPropertyWithValue('tzoffsetto', ICAL.UtcOffset.fromString(offsetText(change.to)));
        component.addSubcomponent(part);
    }
    const zone = ICAL.TimezoneService.has(tzid) ? ICAL.TimezoneService.get(tzid)! : new ICAL.Timezone(component);
    if (!ICAL.TimezoneService.has(tzid)) ICAL.TimezoneService.register(zone);
    return { zone, component };
}
