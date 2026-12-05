import { parseTime, WhenError } from '@jarvis/shared';

// Dates for Records (docs/records.md): a date as the owner said it, worked out for a record; a date relative to now for a
// query; and both said back. Pure: the clock is passed in. The owner's time zone is the machine's (decided), as for the
// schedules and the to-dos, so a local day is read with the Date's own local calls.

/** A date the owner said, or a query gave, that isn't one: the words say what is understood. */
export class RecordDateError extends Error {}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: DAY_MS, w: 7 * DAY_MS };

const pad = (n: number): string => String(n).padStart(2, '0');

/** The local day of a moment: `"2026-12-05"`. */
export function localDay(date: Date): string {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The start of a local day (`"2026-12-05"`), a moment. Throws for a day that isn't one. */
export function dayStart(day: string): Date {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    const date = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
    if (!m || !date || date.getMonth() !== Number(m[2]) - 1 || date.getDate() !== Number(m[3])) throw new RecordDateError(`"${day}" isn't a day`);
    return date;
}

/** Whether a string is a real day, `"2026-12-05"`. */
export function isDay(text: string): boolean {
    try {
        dayStart(text);
        return true;
    } catch {
        return false;
    }
}

/** The local day `n` days after (or before) `day`: by the calendar, so a daylight-saving change doesn't move it. */
export function addDays(day: string, n: number): string {
    const start = dayStart(day);
    return localDay(new Date(start.getFullYear(), start.getMonth(), start.getDate() + n));
}

/** A local day and time of day as a moment. */
function at(day: string, hours: number, minutes: number): Date {
    const start = dayStart(day);
    return new Date(start.getFullYear(), start.getMonth(), start.getDate(), hours, minutes);
}

/** An ISO 8601 moment: with a zone or `Z` as given, without one in the owner's. `null` when it isn't one. */
function isoMoment(text: string): Date | null {
    const m = /^(\d{4}-\d{2}-\d{2})[t ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(z|[+-]\d{2}:?\d{2})?$/i.exec(text.trim());
    if (!m) return null;
    if (!isDay(m[1]!) || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4] ?? 0) > 59) return null;
    if (m[6]) {
        const date = new Date(text.trim().replace(' ', 'T').toUpperCase());
        return Number.isNaN(date.getTime()) ? null : date;
    }
    const start = dayStart(m[1]!);
    return new Date(start.getFullYear(), start.getMonth(), start.getDate(), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number((m[5] ?? '0').padEnd(3, '0')));
}

/** `-30d`, `+3d`, `-12h`, `-2w`: that long from now, to the minute. `null` when it isn't one. */
function offset(text: string, now: Date, units = 'dhw'): Date | null {
    const m = /^([+-])\s*(\d{1,5})\s*([a-z])$/.exec(text);
    if (!m || !units.includes(m[3]!)) return null;
    const ms = Number(m[2]) * UNIT_MS[m[3]!]! * (m[1] === '-' ? -1 : 1);
    const date = new Date(now.getTime() + ms);
    date.setSeconds(0, 0);
    return date;
}

/**
 * A date relative to now in a query (docs/records.md, Dates relative to now), as a moment: `now`; `today`, `yesterday`,
 * `tomorrow` (the start of that day); `startOfWeek` (Monday), `startOfMonth`, `startOfYear`; `-30d`, `-12h`, `-2w`,
 * `+3d` (that long from now, a moving window); `2026-12-04` (its start); `2026-12-04T19:30` (in the owner's zone) or with
 * a zone. Throws `RecordDateError` in words.
 */
export function resolveRelative(text: string, now: Date): Date {
    const t = text.trim();
    const today = localDay(now);
    switch (t.toLowerCase()) {
        case 'now':
            return new Date(now);
        case 'today':
            return dayStart(today);
        case 'yesterday':
            return dayStart(addDays(today, -1));
        case 'tomorrow':
            return dayStart(addDays(today, 1));
        case 'startofweek':
            return dayStart(addDays(today, -((now.getDay() + 6) % 7)));
        case 'startofmonth':
            return new Date(now.getFullYear(), now.getMonth(), 1);
        case 'startofyear':
            return new Date(now.getFullYear(), 0, 1);
    }
    const moved = offset(t.toLowerCase(), now);
    if (moved) return moved;
    if (isDay(t)) return dayStart(t);
    const iso = isoMoment(t);
    if (iso) return iso;
    throw new RecordDateError(`"${text}" isn't a date a query takes: now, today, yesterday, tomorrow, startOfWeek, startOfMonth, startOfYear, -30d, -12h, -2w, +3d, 2026-12-04 or 2026-12-04T19:30`);
}

/** The weekday a word names (`fri`, `friday`), or -1. */
function weekdayOf(word: string): number {
    if (word.length < 3) return -1;
    return WEEKDAYS.findIndex((day) => day.startsWith(word));
}

/** A month and day said in words (`dec 4`, `4 december`, `december 4th`), with a year if given, the latest such day not after `today` unless the year says. */
function monthDay(text: string, today: string): string | null {
    const m = /^(?:([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?|(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\.?)(?:,?\s+(\d{4}))?$/.exec(text);
    if (!m) return null;
    const name = m[1] ?? m[4]!;
    const month = MONTHS.findIndex((item) => item.startsWith(name) && name.length >= 3);
    if (month < 0) return null;
    const day = Number(m[2] ?? m[3]);
    const year = m[5] ? Number(m[5]) : Number(today.slice(0, 4));
    const found = `${year}-${pad(month + 1)}-${pad(day)}`;
    if (!isDay(found)) return null;
    // Logs are of what happened: "Dec 28" said on 5 Dec without a year is last year's.
    return !m[5] && found > today ? `${year - 1}-${pad(month + 1)}-${pad(day)}` : found;
}

/**
 * A day said in words, and the part of it named: `hour` the time it means when no time is said (morning 8, afternoon 15,
 * evening 19), `pm` whether a time said with it is after noon ("this evening at 7"); `null` when the words aren't a day.
 * "Last night" and "tonight" take a late hour as the evening's and a small one (1 to 5) as after midnight.
 */
function saidDay(words: string, now: Date): { day: string; hour?: number; pm?: boolean; night?: boolean } | null {
    const today = localDay(now);
    switch (words) {
        case 'today':
            return { day: today };
        case 'this morning':
            return { day: today, hour: 8 };
        case 'this afternoon':
            return { day: today, hour: 15, pm: true };
        case 'this evening':
            return { day: today, hour: 19, pm: true };
        case 'tonight':
            return { day: today, hour: 19, pm: true, night: true };
        case 'yesterday':
            return { day: addDays(today, -1) };
        case 'yesterday morning':
            return { day: addDays(today, -1), hour: 8 };
        case 'yesterday afternoon':
            return { day: addDays(today, -1), hour: 15, pm: true };
        case 'yesterday evening':
            return { day: addDays(today, -1), hour: 19, pm: true };
        case 'last night':
            return { day: addDays(today, -1), hour: 19, pm: true, night: true };
        case 'tomorrow':
            return { day: addDays(today, 1) };
    }
    if (isDay(words)) return { day: words };
    const ago = /^(\d{1,4})\s+days?\s+ago$/.exec(words);
    if (ago) return { day: addDays(today, -Number(ago[1])) };
    const weekday = /^(last|next|this|on)?\s*([a-z]+)$/.exec(words);
    if (weekday) {
        const wd = weekdayOf(weekday[2]!);
        if (wd >= 0) {
            const back = (now.getDay() - wd + 7) % 7;
            // A log is of what happened: a weekday alone is the latest one (today if it is today); "next" looks ahead.
            if (weekday[1] === 'next') return { day: addDays(today, (wd - now.getDay() + 7) % 7 || 7) };
            if (weekday[1] === 'last') return { day: addDays(today, -(back || 7)) };
            return { day: addDays(today, -back) };
        }
    }
    const named = monthDay(words.replace(/^on\s+/, ''), today);
    return named ? { day: named } : null;
}

const SAID_HELP = 'say "now", "this morning at 8", "yesterday 7pm", "friday 08:30", "-2h", "2 hours ago" or "2026-12-04 19:30"';

/**
 * A moment as the owner said it, for a `datetime` field: "now", "this morning at 8", "yesterday 7pm", "friday",
 * "2026-12-04 19:30", "-2h", "2 hours ago", an ISO moment. A day with no time is now when it is today, else noon (the
 * middle of that day, so it stays in it); a time with no day is today. Throws `RecordDateError` in words.
 */
export function parseSaidMoment(text: string, now: Date): Date {
    const t = text.trim().toLowerCase().replace(/[,@]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) throw new RecordDateError(`No time was given: ${SAID_HELP}`);
    if (t === 'now' || t === 'just now' || t === 'right now') return new Date(now);
    const iso = isoMoment(t);
    if (iso) return iso;
    const moved = offset(t.replace(/\s+/g, ''), now, 'mhdw');
    if (moved) return moved;
    const spoken = /^(in\s+)?(\d{1,4})\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?)(\s+ago)?$/.exec(t);
    if (spoken && !!spoken[1] !== !!spoken[4]) {
        const moved = offset(`${spoken[1] ? '+' : '-'}${spoken[2]}${spoken[3]![0]}`, now, 'mhdw');
        if (moved) return moved;
    }
    // A day and a time, either way round: "yesterday at 7pm", "7pm yesterday", "friday 08:30", "2026-12-04 19:30".
    const words = t
        .replace(/\bat\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const parts = words.split(' ');
    for (let cut = parts.length; cut >= 0; cut--) {
        const candidates: [string, string][] = [
            [parts.slice(0, cut).join(' '), parts.slice(cut).join(' ')],
            [parts.slice(parts.length - cut).join(' '), parts.slice(0, parts.length - cut).join(' ')]
        ];
        for (const [dayWords, timeWords] of candidates) {
            const day = dayWords ? saidDay(dayWords, now) : { day: localDay(now) };
            if (!day) continue;
            if (!timeWords) {
                if (!dayWords) continue;
                if (day.day === localDay(now) && day.hour === undefined) return new Date(now);
                return at(day.day, day.hour ?? 12, 0);
            }
            let time: [number, number];
            try {
                time = parseTime(timeWords);
            } catch (error) {
                if (error instanceof WhenError) continue;
                throw error;
            }
            let [hours, minutes] = time;
            // "this evening at 7": the evening's 7. A time said with am or pm, or past 12, is as said. "Last night at 1":
            // after midnight, so the next day's 1 am.
            if (day.night && hours >= 1 && hours <= 5 && !/am|pm/.test(timeWords)) return at(addDays(day.day, 1), hours, minutes);
            if (day.pm && hours < 12 && !/am|pm/.test(timeWords)) hours += 12;
            return at(day.day, hours, minutes);
        }
    }
    throw new RecordDateError(`"${text}" isn't a time I understand: ${SAID_HELP}`);
}

/** A day as the owner said it, for a `date` field: "today", "yesterday", "friday", "dec 4", "2026-12-04", "-2d"; a time with it is dropped. */
export function parseSaidDay(text: string, now: Date): string {
    const t = text.trim().toLowerCase();
    if (isDay(t)) return t;
    const moved = offset(t.replace(/\s+/g, ''), now, 'dw');
    if (moved) return localDay(moved);
    try {
        return localDay(parseSaidMoment(text, now));
    } catch {
        throw new RecordDateError(`"${text}" isn't a day I understand: say "today", "yesterday", "friday", "Dec 4", "-2d" or "2026-12-04"`);
    }
}

/** "Sat 5 Dec" (with the year when it isn't this one): a day said back. */
export function formatDay(day: string, now: Date): string {
    const date = dayStart(day);
    const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`;
    return `${WEEKDAY_SHORT[date.getDay()]} ${date.getDate()} ${MONTH_SHORT[date.getMonth()]}${year}`;
}

/** "19:04 today", or "Sat 5 Dec 08:00": a moment said back, in the owner's time zone. */
export function formatMoment(iso: string | Date, now: Date): string {
    const date = typeof iso === 'string' ? new Date(iso) : iso;
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const day = localDay(date);
    if (day === localDay(now)) return `${time} today`;
    return `${formatDay(day, now)} ${time}`;
}
