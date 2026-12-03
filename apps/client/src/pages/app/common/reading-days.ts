import type { Id, ReadingSummary } from '@jarvis/api';

// The Read aloud list in groups (docs/reading.md): the pinned texts, then one group a calendar day (local time), newest
// first, by `updatedAt`, the date the list is ordered by. Which groups are open is remembered in this browser.

/** Where the open and closed groups are remembered. */
export const READING_DAYS_KEY = 'jarvis.reading.days';

/** The key of the pinned group; a day's key is its local date, `2026-12-03`. */
export const PINNED = 'pinned';

export interface ReadingGroup {
    /** `pinned`, or the day as `YYYY-MM-DD` (local time). */
    key: string;
    /** How the header names it: the pinned texts, today, yesterday, or `date`. */
    kind: 'pinned' | 'today' | 'yesterday' | 'date';
    /** The date as the header shows it, for `date` ("Mon, Nov 30", with the year when it isn't this one). */
    date: string;
    items: ReadingSummary[];
}

function pad(value: number): string {
    return String(value).padStart(2, '0');
}

/** A time's calendar day in local time: `2026-12-03`. */
export function dayKey(iso: string | Date): string {
    const date = new Date(iso);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dayLabel(key: string, now: Date, locale?: string): Pick<ReadingGroup, 'kind' | 'date'> {
    if (key === dayKey(now)) return { kind: 'today', date: '' };
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (key === dayKey(yesterday)) return { kind: 'yesterday', date: '' };
    const [year, month, day] = key.split('-').map(Number) as [number, number, number];
    const date = new Date(year, month - 1, day);
    return { kind: 'date', date: date.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', ...(year === now.getFullYear() ? {} : { year: 'numeric' }) }) };
}

/** The list (in its order: pinned first, then the most recently changed) in groups: the pinned ones, then one a day. */
export function groupReadings(list: readonly ReadingSummary[], now = new Date(), locale?: string): ReadingGroup[] {
    const groups: ReadingGroup[] = [];
    for (const summary of list) {
        const key = summary.pinned ? PINNED : dayKey(summary.updatedAt);
        let group = groups.find((entry) => entry.key === key);
        if (!group) {
            group = { key, ...(key === PINNED ? { kind: 'pinned' as const, date: '' } : dayLabel(key, now, locale)), items: [] };
            groups.push(group);
        }
        group.items.push(summary);
    }
    return groups;
}

/** The group text `id` is in, if it is in the list. */
export function groupOf(groups: readonly ReadingGroup[], id: Id | null): string | null {
    return groups.find((group) => group.items.some((item) => item._id === id))?.key ?? null;
}

/** Whether a group is open: as the user left it, else open for the pinned ones and today, closed for the days before. */
export function isGroupOpen(group: Pick<ReadingGroup, 'key' | 'kind'>, choices: Readonly<Record<string, boolean>>): boolean {
    return choices[group.key] ?? (group.kind === 'pinned' || group.kind === 'today');
}

/** The choices read from a stored text: an object of booleans; anything else is none. */
export function parseChoices(stored: string | null): Record<string, boolean> {
    try {
        const value: unknown = JSON.parse(stored ?? '{}');
        if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
        return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
    } catch {
        return {};
    }
}
