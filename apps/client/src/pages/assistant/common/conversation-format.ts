import type { ConversationMessage, ConversationSummary } from '@jarvis/api';

// How conversations read on screen: the list's order and labels, and the times in the list and the transcript.

/** Messages further apart than this get a time divider between them. */
export const DIVIDER_GAP_MS = 10 * 60_000;

/** Pinned first, then the most recently updated (the server's order, kept after a change made here). */
export function sortSummaries(list: readonly ConversationSummary[]): ConversationSummary[] {
    return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b._id - a._id);
}

/** Markdown as plain text on one line, for a label: no emphasis, code, heading, quote or table marks, links as their text. */
export function plainText(markdown: string): string {
    return markdown
        .replace(/```[^\s`]*/g, ' ')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/(^|\s)(#{1,6}|>|[-*+]|\d+\.)\s+/g, '$1')
        .replace(/\*+|~~|`+|(?<!\w)_+|_+(?!\w)/g, '')
        .replace(/\|/g, ' ')
        .replace(/(^|\s)[-:]{3,}(?=\s|$)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

/** What a conversation is called: its title, else its first message as plain text (`untitled`: shown in italics), else nothing. */
export function conversationLabel(summary: Pick<ConversationSummary, 'title' | 'preview'>): { text: string; untitled: boolean } {
    if (summary.title) return { text: summary.title, untitled: false };
    return { text: plainText(summary.preview), untitled: true };
}

function sameDay(a: Date, b: Date): boolean {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** A time in the list: "14:30" today, "Nov 27" this year, "Nov 27, 2025" before. */
export function shortTime(iso: string, now = new Date(), locale?: string): string {
    const date = new Date(iso);
    if (sameDay(date, now)) return date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
    return date.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** A divider in the transcript: "14:30" today, "Thu, Nov 27, 14:30" before (with the year when it isn't this one). */
export function dividerLabel(iso: string, now = new Date(), locale?: string): string {
    const date = new Date(iso);
    const time = date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
    if (sameDay(date, now)) return time;
    const day = date.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
    return `${day}, ${time}`;
}

/** The time dividers: before the first message, and before each message more than `gap` after the one before. By message id. */
export function timeDividers(messages: readonly Pick<ConversationMessage, '_id' | 'createdAt'>[], now = new Date(), locale?: string, gap = DIVIDER_GAP_MS): Map<number, string> {
    const dividers = new Map<number, string>();
    let previous: number | null = null;
    for (const message of messages) {
        const at = Date.parse(message.createdAt);
        if (previous === null || at - previous > gap) dividers.set(message._id, dividerLabel(message.createdAt, now, locale));
        previous = at;
    }
    return dividers;
}
