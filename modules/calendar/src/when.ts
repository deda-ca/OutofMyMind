import { WhenError, parseDate, parseDue, parseSpokenDuration, parseTime } from '@jarvis/module';

// The Calendar's times (docs/calendar.md): what the model passes as said ("friday 12:00", "tomorrow 3pm", "2026-12-12",
// "in 2 hours") to a moment, with Schedules' when.ts (`@jarvis/shared`, lent through `@jarvis/module`), and moments said
// back the way Schedules says them. The model never works out a date. Times are in Jarvis's time zone (the server's).

const DAY = 86_400_000;
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A day and maybe a time of it, as said. */
export interface Said {
    /** Local midnight of the day; null when only a time was said. */
    day: Date | null;
    /** [hours, minutes], or null when only a day was said. */
    time: [number, number] | null;
}

/** A time of day at the end of what was said: "12:00", "3pm", "6:30 p.m.", "18h30", "noon", "midnight". */
const TIME_AT_END = /(?:^|\s)(?:at\s+)?(\d{1,2}(?:[:h]\d{2})?(?::\d{2})?\s*(?:[ap]\.?m\.?)?|noon|midday|midnight)$/i;

/** A month's name, alone or ending what was said ("Dec", "on 12 december"). */
const MONTH = /(?:^|\s)(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?$/i;

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** A day as said: "today", "tomorrow", "friday", "next friday", "2026-12-12", "Dec 12", "12 december", "in 3 days". */
export function parseDay(text: string, now: Date): Date {
    const t = text
        .trim()
        .toLowerCase()
        .replace(/^on\s+/, '')
        .replace(/,/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    try {
        return parseDate(t, now);
    } catch {
        // Below.
    }
    try {
        const due = parseDue(t, now);
        if (due && due.within === 'day') {
            const [y, m, d] = due.day.split('-').map(Number);
            return new Date(y!, m! - 1, d!);
        }
    } catch {
        // Below.
    }
    throw new WhenError(`"${text}" isn't a day I understand (e.g. "today", "tomorrow", "friday", "Dec 12" or "YYYY-MM-DD").`);
}

/** What was said about a moment: a day, a time, or both ("friday 12:00", "2026-12-12T15:00", "noon"). */
export function parseSaid(text: string, now: Date): Said {
    const t = text.trim().replace(/\s+/g, ' ');
    if (!t) throw new WhenError('Say when: e.g. "friday 12:00", "tomorrow 3pm" or "2026-12-12 15:00".');
    const iso = /^(\d{4}-\d{2}-\d{2})[t ](\d{1,2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/i.exec(t);
    if (iso) return { day: parseDay(iso[1]!, now), time: parseTime(iso[2]!) };
    const timed = TIME_AT_END.exec(t);
    if (timed) {
        const rest = t.slice(0, timed.index).trim();
        // "Dec 12" ends in a number that isn't a time: the whole is a day.
        if (!/^\d{1,2}$/.test(timed[1]!.trim()) || !MONTH.test(rest)) {
            const time = parseTime(timed[1]!.trim());
            return { day: rest ? parseDay(rest.replace(/\s+at$/i, ''), now) : null, time };
        }
    }
    return { day: parseDay(t, now), time: null };
}

/**
 * When something starts, from what was said. A time alone is today, or tomorrow once it has passed (as Schedules); a day
 * alone is that day, all day; "in 2 hours" is from now.
 */
export function parseStart(text: string, now: Date): { at: Date; dayOnly: boolean } {
    const t = text.trim();
    if (/^in\s+/i.test(t)) return { at: new Date(now.getTime() + parseSpokenDuration(t)), dayOnly: false };
    const said = parseSaid(t, now);
    if (!said.time) return { at: said.day!, dayOnly: true };
    const day = said.day ?? startOfDay(now);
    let at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), said.time[0], said.time[1]);
    if (!said.day && at <= now) at = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, said.time[0], said.time[1]);
    return { at, dayOnly: false };
}

/** When something ends, from what was said: a time alone is on the start's day (or the next, when it would be before). */
export function parseEnd(text: string, start: Date, now: Date): Date {
    const t = text.trim();
    if (/^in\s+/i.test(t)) return new Date(now.getTime() + parseSpokenDuration(t));
    const said = parseSaid(t, now);
    if (!said.time) return new Date(said.day!.getTime() + DAY);
    const day = said.day ?? startOfDay(start);
    let at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), said.time[0], said.time[1]);
    if (!said.day && at <= start) at = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, said.time[0], said.time[1]);
    return at;
}

/** A length as said: "90m", "1h30m", "an hour", "2 days". */
export function parseLength(text: string): number {
    const ms = parseSpokenDuration(text);
    if (ms < 60_000) throw new WhenError('An event lasts a minute at least.');
    return ms;
}

/** An hour of the day for `free`: "9", "9am", "17:30". */
export function parseHour(text: string): [number, number] {
    return parseTime(/^\d{1,2}$/.test(text.trim()) ? `${text.trim()}:00` : text);
}

// ------------------------------------------------------------------ saying it

const two = (n: number) => String(n).padStart(2, '0');

/** "10:00". */
export function clock(date: Date): string {
    return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** "Tuesday 9 December", with the year when it isn't this one. */
export function dayName(date: Date, now: Date): string {
    return `${WEEKDAY_NAMES[date.getDay()]} ${date.getDate()} ${date.toLocaleString('en-GB', { month: 'long' })}${date.getFullYear() !== now.getFullYear() ? ` ${date.getFullYear()}` : ''}`;
}

/** "today", "tomorrow", "yesterday", or the day's name. */
export function relativeDay(date: Date, now: Date): string {
    const days = Math.round((startOfDay(date).getTime() - startOfDay(now).getTime()) / DAY);
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    if (days === -1) return 'yesterday';
    return dayName(date, now);
}

/** An event's time: "10:00–11:00", "all day", "all day, to Friday 12 December", "22:00 to tomorrow at 02:00". */
export function span(start: Date, end: Date, allDay: boolean, now: Date): string {
    if (allDay) {
        const last = new Date(end.getTime() - 1);
        return startOfDay(last).getTime() > startOfDay(start).getTime() ? `all day, to ${dayName(last, now)}` : 'all day';
    }
    if (startOfDay(end).getTime() === startOfDay(start).getTime() || end.getTime() === startOfDay(end).getTime()) return `${clock(start)}–${clock(end)}`;
    return `${clock(start)} to ${relativeDay(end, now)} at ${clock(end)}`;
}

/** When, said back: "Tuesday 9 December, 10:00–11:00", "today, all day". */
export function describeWhen(start: Date, end: Date, allDay: boolean, now: Date): string {
    return `${relativeDay(start, now)}, ${span(start, end, allDay, now)}`;
}

export { startOfDay };
