import type { Recency, SearchResult, SearchSourceId } from '../../types/index.ts';

// What every source of search results is (docs/web.md, The seam): a search API, or DuckDuckGo's page. A source that fails
// throws `SearchError` saying how, so the search can go on with the next one and the Tools screen can say what is wrong.

export interface SearchOptions {
    count: number;
    recency?: Recency;
    signal: AbortSignal;
    /** The API key, for an API. */
    apiKey?: string;
}

export interface SearchSource {
    readonly id: SearchSourceId;
    readonly name: string;
    search(query: string, options: SearchOptions): Promise<SearchResult[]>;
}

/**
 * How a source failed. `refused`: too many requests, or a CAPTCHA: it is rested. `exhausted`: its allowance is used up:
 * not asked again this month. `unauthorized`: its key was refused: not asked again until the key changes. `unreadable`:
 * it answered, but its answer couldn't be read. `unreachable`: no answer, or an error of its own.
 */
export type SearchFailure = 'refused' | 'exhausted' | 'unauthorized' | 'unreadable' | 'unreachable';

export class SearchError extends Error {
    readonly failure: SearchFailure;

    constructor(failure: SearchFailure, message: string) {
        super(message);
        this.failure = failure;
    }
}

/** What the sources are given to fetch with: the standard `fetch`, so tests can stand in for it. */
export type SearchFetch = (url: string, init: RequestInit) => Promise<Response>;

/** How long one source may take. */
export const SEARCH_TIMEOUT_MS = 10_000;

/** Fetches with the time limit; no answer is `unreachable`. Aborting `signal` throws as it is. */
export async function fetchWithin(fetcher: SearchFetch, name: string, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    try {
        return await fetcher(url, { ...init, redirect: 'follow', signal: AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]) });
    } catch (error) {
        if (signal.aborted) throw error;
        const failure = error as Error & { cause?: { message?: string } };
        throw new SearchError('unreachable', failure.name === 'TimeoutError' ? 'it took too long to answer' : `it couldn’t be reached (${failure.cause?.message ?? failure.message})`);
    }
}

/**
 * Calls a search API and returns its JSON. An error status becomes a `SearchError`: `classify` decides first (each API
 * has its own codes), then the usual meanings: 401 and 403 a refused key, 402 used up, 429 too many requests.
 */
export async function callApi(
    fetcher: SearchFetch,
    name: string,
    url: string,
    init: RequestInit,
    signal: AbortSignal,
    classify: (status: number, body: string) => SearchError | null = () => null
): Promise<unknown> {
    const response = await fetchWithin(fetcher, name, url, init, signal);
    const body = await response.text().catch(() => '');
    if (!response.ok) {
        const known = classify(response.status, body);
        if (known) throw known;
        if (response.status === 401 || response.status === 403) throw new SearchError('unauthorized', `HTTP ${response.status}: the API key was refused`);
        if (response.status === 402) throw new SearchError('exhausted', 'HTTP 402: out of credits');
        if (response.status === 429) throw new SearchError('refused', 'HTTP 429: too many requests');
        throw new SearchError('unreachable', `HTTP ${response.status}${errorText(body) ? `: ${errorText(body)}` : ''}`);
    }
    try {
        return JSON.parse(body) as unknown;
    } catch {
        throw new SearchError('unreadable', 'its answer wasn’t JSON');
    }
}

/** An API's error message, if its body has one in a usual place. */
export function errorText(body: string): string {
    try {
        const json = JSON.parse(body) as Record<string, unknown>;
        const error = json.error ?? json.detail ?? json.message;
        const text =
            typeof error === 'string' ? error : typeof (error as Record<string, unknown>)?.message === 'string' ? (error as { message: string }).message : (error as { error?: string })?.error;
        return typeof text === 'string' ? text.slice(0, 200) : '';
    } catch {
        return body.trim().slice(0, 200);
    }
}

/** How many days back a recency reaches. */
export const RECENCY_DAYS: Record<Recency, number> = { day: 1, week: 7, month: 31, year: 365 };

/** The day a recency starts at, `YYYY-MM-DD`. */
export function recencyStart(recency: Recency, now = Date.now()): string {
    return new Date(now - RECENCY_DAYS[recency] * 86_400_000).toISOString().slice(0, 10);
}

/** The longest snippet kept. */
const SNIPPET_MAX = 300;

/** Text for a snippet: no tags, entities, Markdown marks or runs of whitespace; cut at a word near 300 characters. */
export function cleanText(value: string | null | undefined): string {
    const text = decodeEntities((value ?? '').replace(/<[^>]*>/g, ''))
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*|__|`/g, '')
        .replace(/(^|\n)\s*(#+|>|[-*] )\s*/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    if (text.length <= SNIPPET_MAX) return text;
    const cut = text.slice(0, SNIPPET_MAX);
    return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), SNIPPET_MAX - 40))}…`;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decodeEntities(value: string): string {
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (whole, name: string) => {
        if (name[0] === '#') {
            const code = name[1]!.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
        }
        return NAMED[name.toLowerCase()] ?? whole;
    });
}

/** The headers a browser sends: DuckDuckGo refuses what doesn't look like one. */
export function browserHeaders(userAgent: string): Record<string, string> {
    return {
        'User-Agent': userAgent,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
    };
}

/** A result from an API's item, or none without an address. */
export function resultOf(title: unknown, url: unknown, snippet: unknown, date?: unknown): SearchResult | null {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
    const result: SearchResult = { title: cleanText(typeof title === 'string' ? title : '') || url, url, snippet: cleanText(typeof snippet === 'string' ? snippet : '') };
    if (typeof date === 'string' && date.trim()) result.date = date.trim();
    return result;
}

/** An array at `value`, or none. */
export function arrayOf(value: unknown): Record<string, unknown>[] {
    return Array.isArray(value) ? (value.filter((item) => typeof item === 'object' && item !== null) as Record<string, unknown>[]) : [];
}
