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

// Replies: the model, and how a reply went (docs/conversations.md, Reply stats).

/** A model's name without its engine: `llama/Qwen3-8B` → `Qwen3-8B`. */
export function modelName(ref: string): string {
    const at = ref.indexOf('/');
    return at < 0 ? ref : ref.slice(at + 1);
}

/** A duration, short: `850 ms`, `4.2 s`, `38 s`, `2 min 5 s`. */
export function shortDuration(ms: number): string {
    if (ms < 1000) return `${Math.round(ms)} ms`;
    const seconds = ms / 1000;
    if (seconds < 10) return `${seconds.toFixed(1)} s`;
    if (seconds < 60) return `${Math.round(seconds)} s`;
    const whole = Math.round(seconds);
    return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

/** A token count, short: `850`, `12.3k`, `262k`, `1.05M`. */
export function shortCount(count: number): string {
    if (count < 1000) return String(count);
    if (count < 10_000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
    return `${(count / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
}

/** How full the context is: the tokens the last reply left in it, and the model's size. */
export interface ContextUse {
    used: number;
    size: number;
    /** 0 to 1. */
    share: number;
}

/**
 * How full the model's context is after the last reply: what it read and wrote, over its context size. Null when the last
 * reply doesn't say, or came from another model than `model` (whose context is another size).
 */
export function contextUse(messages: readonly ConversationMessage[], model: string | null): ContextUse | null {
    const last = [...messages].reverse().find((message) => message.role === 'assistant' && message.stats);
    const stats = last?.stats;
    if (!stats?.contextSize || stats.inputTokens === undefined || (model !== null && last!.model !== undefined && last!.model !== model)) return null;
    const used = stats.inputTokens + (stats.outputTokens ?? 0);
    return { used, size: stats.contextSize, share: Math.min(1, used / stats.contextSize) };
}
