import type { LogLevel, LogQuery, LogRecord } from '@jarvis/api';
import { LOG_MODULES } from '@jarvis/shared';

/**
 * The log viewer's logic (docs/logger.md, Log viewer): the filters, which run in the browser over the
 * loaded records, the filters in the URL, and the query for the page before the loaded records.
 */

/** The levels, lowest first. */
export const LOG_LEVEL_NAMES: readonly LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

/** The module filter's value for a record with no module. */
export const NO_MODULE = 'none';

/** The module filter's choices: every module, then "none". */
export const MODULE_CHOICES: readonly string[] = [...LOG_MODULES, NO_MODULE];

/** The level shown by default: info and up. */
export const DEFAULT_LEVEL: LogLevel = 'info';

/** What the viewer shows. */
export interface LogFilter {
    /** The lowest level shown. */
    level: LogLevel;
    /** The modules shown (`NO_MODULE` for records without one); empty: all. */
    modules: string[];
    /** Records at or after this time (a `datetime-local` value, local time); empty: no limit. */
    from: string;
    /** Records at or before this time (a `datetime-local` value, local time; the whole minute); empty: no limit. */
    to: string;
    /** Case-insensitive text in the message or the fields; empty: no search. */
    search: string;
}

/** The filter on opening the page. */
export function defaultFilter(): LogFilter {
    return { level: DEFAULT_LEVEL, modules: [], from: '', to: '', search: '' };
}

/** Whether `level` is `lowest` or above. */
export function atLeast(level: LogLevel, lowest: LogLevel): boolean {
    return LOG_LEVEL_NAMES.indexOf(level) >= LOG_LEVEL_NAMES.indexOf(lowest);
}

/** A time as the viewer shows it, local, with milliseconds (records often share a second): `2026-03-15 10:20:30.123`. */
export function formatTime(value: string | Date): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const pad = (part: number, size = 2) => String(part).padStart(size, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** The level filter's choices, and the stream's levels for a filter: the level for each module chosen, or for every module. */
export function streamLevels(filter: Pick<LogFilter, 'level' | 'modules'>): Record<string, LogLevel> {
    if (filter.modules.length === 0) return { '*': filter.level };
    return Object.fromEntries(filter.modules.map((module) => [module === NO_MODULE ? '-' : module, filter.level]));
}

/** A `datetime-local` value (`YYYY-MM-DDTHH:mm`, local time) as ms, or null when empty or invalid. */
export function localTime(value: string): number | null {
    if (value === '') return null;
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? null : ms;
}

/** A time as a `datetime-local` value (`YYYY-MM-DDTHH:mm`), in local time. */
export function toLocalInput(date: Date): string {
    const pad = (part: number) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The text a search looks in: the message, the module and the fields as JSON, lowercased. Computed once per record. */
const searchTexts = new WeakMap<LogRecord, string>();
function searchText(record: LogRecord): string {
    let text = searchTexts.get(record);
    if (text === undefined) {
        text = `${record.msg}\n${record.module ?? ''}\n${JSON.stringify(record.fields)}`.toLowerCase();
        searchTexts.set(record, text);
    }
    return text;
}

/** The records the filter lets through, in the same order. */
export function filterLogs<T extends LogRecord>(records: readonly T[], filter: LogFilter): T[] {
    const from = localTime(filter.from);
    // `to` is a whole minute: everything in that minute is in.
    const toValue = localTime(filter.to);
    const to = toValue == null ? null : toValue + 59_999;
    const modules = new Set(filter.modules);
    const search = filter.search.trim().toLowerCase();
    return records.filter((record) => {
        if (!atLeast(record.level, filter.level)) return false;
        if (modules.size > 0 && !modules.has(record.module ?? NO_MODULE)) return false;
        if (from != null || to != null) {
            const time = new Date(record.time).getTime();
            if (from != null && time < from) return false;
            if (to != null && time > to) return false;
        }
        return search === '' || searchText(record).includes(search);
    });
}

/**
 * The query for the page before the loaded records (newest first): `before` the oldest one's time, and `skip` the
 * records loaded at exactly that time, so none is lost or loaded twice. Null when nothing is loaded.
 */
export function olderQuery(records: readonly LogRecord[]): LogQuery | null {
    if (records.length === 0) return null;
    const oldest = records[records.length - 1].time;
    let skip = 0;
    for (let i = records.length - 1; i >= 0 && records[i].time === oldest; i--) skip++;
    return { before: oldest, skip };
}

/**
 * The list with an older page in front of it, or null when the list was started over while the page loaded (the
 * level or modules changed): its oldest record is no longer `oldest`, the one the page was asked before, so the page
 * would leave a gap. `records` and `older` are oldest first.
 */
export function withOlder<T>(records: readonly T[], oldest: T | undefined, older: readonly T[]): T[] | null {
    if (records[0] !== oldest) return null;
    return [...older, ...records];
}

/** One error in a record: where it is, and its type, message, stack and causes. */
export interface LogError {
    /** The field path, e.g. `err` or `err.cause`. */
    path: string;
    type: string | null;
    message: string | null;
    stack: string | null;
}

/** Whether a value is a serialized error: an object with a `stack` string. */
function isError(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && typeof (value as { stack?: unknown }).stack === 'string';
}

/** The errors in a record's fields (any field whose value has a `stack`), each followed by its causes. */
export function recordErrors(fields: Record<string, unknown>): LogError[] {
    const errors: LogError[] = [];
    for (const [key, value] of Object.entries(fields)) {
        let path = key;
        let current: unknown = value;
        // A cause chain is finite in the log (it's JSON), but stop at 10 anyway.
        for (let depth = 0; isError(current) && depth < 10; depth++) {
            errors.push({
                path,
                type: typeof current.type === 'string' ? current.type : null,
                message: typeof current.message === 'string' ? current.message : null,
                stack: current.stack as string
            });
            current = current.cause;
            path = `${path}.cause`;
        }
    }
    return errors;
}

/** Whether a record holds an error. */
export function hasError(record: LogRecord): boolean {
    return Object.values(record.fields).some(isError);
}

/** The fields shown as key/value rows: everything but the errors (shown on their own). */
export function plainFields(fields: Record<string, unknown>): [string, string][] {
    return Object.entries(fields)
        .filter(([, value]) => !isError(value))
        .map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]);
}

/** A record as one JSON object, pretty-printed: as the server wrote it, give or take the field order. */
export function rawJson(record: LogRecord): string {
    return JSON.stringify({ time: record.time, level: record.level, ...(record.module == null ? {} : { module: record.module }), msg: record.msg, ...record.fields }, null, 2);
}

/** The URL query for a filter: only what differs from the default. */
export function filterToQuery(filter: LogFilter): Record<string, string> {
    const query: Record<string, string> = {};
    if (filter.level !== DEFAULT_LEVEL) query.level = filter.level;
    if (filter.modules.length > 0) query.module = filter.modules.join(',');
    if (filter.from !== '') query.from = filter.from;
    if (filter.to !== '') query.to = filter.to;
    if (filter.search.trim() !== '') query.q = filter.search.trim();
    return query;
}

/** The filter in a URL query; anything missing or not valid takes the default. */
export function filterFromQuery(query: Record<string, unknown>): LogFilter {
    const text = (value: unknown): string => (typeof value === 'string' ? value : Array.isArray(value) && typeof value[0] === 'string' ? value[0] : '');
    const level = text(query.level);
    const modules = text(query.module)
        .split(',')
        .filter((module) => MODULE_CHOICES.includes(module));
    const from = text(query.from);
    const to = text(query.to);
    return {
        level: (LOG_LEVEL_NAMES as readonly string[]).includes(level) ? (level as LogLevel) : DEFAULT_LEVEL,
        modules: [...new Set(modules)],
        from: localTime(from) == null ? '' : from,
        to: localTime(to) == null ? '' : to,
        search: text(query.q)
    };
}
