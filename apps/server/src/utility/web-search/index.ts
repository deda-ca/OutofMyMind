import type { Logger } from '../logger.ts';
import { SEARCH_FREE_MONTHLY, type Recency, type SearchResult, type SearchSourceId, type ToolNotice, type WebProviderEntry, type WebSearchUsage, type WebSettings } from '../../types/index.ts';
import { searchApis } from './apis.ts';
import { DuckDuckGoSource } from './duckduckgo.ts';
import { SearchError, type SearchFailure, type SearchFetch, type SearchSource } from './engine.ts';

export * from './engine.ts';
export * from './apis.ts';
export * from './duckduckgo.ts';

// Searching (docs/web.md, Taking turns): one search API per search, taking turns so each one's free allowance lasts; the
// next one when it fails; DuckDuckGo's page, paced, when none answers. How much each API was used this month is kept in
// db.json, so each stops at its allowance; what each source is going through is kept here, for the Tools screen.

/** How long a source that refused (too many requests, a CAPTCHA) is left alone. DuckDuckGo blocks for about an hour. */
export const REST_MS: Record<'api' | 'duckduckgo', number> = { api: 15 * 60_000, duckduckgo: 60 * 60_000 };
/** The least time between two searches on DuckDuckGo's page. */
export const DUCKDUCKGO_GAP_MS = 5000;

/** How the searches are counted, a record per API and month (db.json). */
export interface SearchUsageStore {
    findMonth(month: string): Promise<WebSearchUsage[]>;
    record(provider: string, month: string, change: { searches?: number; exhausted?: boolean }): Promise<void>;
}

/** How a source is doing when it isn't working. */
interface SourceState {
    failure: SearchFailure;
    reason: string;
    since: Date;
    /** Not asked again before this (ms). */
    restUntil: number;
    /** The key it refused: asked again once the key changes. */
    key?: string;
}

/** What a search found, where, and the sources that didn't answer. */
export interface SearchOutcome {
    results: SearchResult[];
    /** The name of the source that answered; null when none did. */
    source: string | null;
    /** Those that failed, by name, with why. */
    failed: { source: string; reason: string }[];
    /** Why nothing could be asked, when no source was tried. */
    nothingToAsk?: string;
}

export interface WebSearchOptions {
    logger: Logger;
    usage: SearchUsageStore;
    /** Its own sources instead of the real ones (tests). */
    sources?: SearchSource[];
    fetch?: SearchFetch;
    now?: () => number;
    /** The wait between DuckDuckGo searches (tests shorten it). */
    duckDuckGoGapMs?: number;
}

/** `YYYY-MM` of a time, local. */
export function monthOf(time: number): string {
    const date = new Date(time);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** The most searches a month Jarvis sends an API: its setting, else its free allowance; null for no limit. */
export function monthlyLimit(entry: WebProviderEntry): number | null {
    return entry.monthly ?? SEARCH_FREE_MONTHLY[entry.id];
}

/** The search APIs and DuckDuckGo, taking turns, and how each is doing. */
export class WebSearch {
    private readonly logger: Logger;
    private readonly usage: SearchUsageStore;
    private readonly sources: Map<SearchSourceId, SearchSource>;
    private readonly states = new Map<SearchSourceId, SourceState>();
    private readonly now: () => number;
    private readonly gapMs: number;
    /** The API that answered last: the next search starts after it. */
    private lastUsed: SearchSourceId | null = null;
    /** DuckDuckGo's searches, one after the other. */
    private duckDuckGoQueue: Promise<unknown> = Promise.resolve();
    private duckDuckGoLast = 0;

    constructor(options: WebSearchOptions) {
        this.logger = options.logger;
        this.usage = options.usage;
        const sources = options.sources ?? [...searchApis(options.fetch), new DuckDuckGoSource(options.fetch)];
        this.sources = new Map(sources.map((source) => [source.id, source]));
        this.now = options.now ?? Date.now;
        this.gapMs = options.duckDuckGoGapMs ?? DUCKDUCKGO_GAP_MS;
    }

    /** Whether a search can be tried at all: an API is set up, or DuckDuckGo is allowed. */
    public static possible(settings: WebSettings): boolean {
        return settings.duckduckgo || settings.providers.some((entry) => entry.enabled);
    }

    /** One search: the next API whose turn it is, the one after when it fails, then DuckDuckGo. Never throws but for `signal`. */
    public async search(query: string, settings: WebSettings, options: { count: number; recency?: Recency; signal: AbortSignal }): Promise<SearchOutcome> {
        const started = this.now();
        const month = monthOf(started);
        const used = new Map((await this.usage.findMonth(month)).map((item) => [item.provider, item]));
        const failed: SearchOutcome['failed'] = [];
        const ask = { count: options.count, ...(options.recency ? { recency: options.recency } : {}), signal: options.signal };
        let tried = 0;

        for (const entry of this.inTurn(settings.providers)) {
            const source = this.sources.get(entry.id);
            if (!source || this.unavailable(entry, used.get(entry.id))) continue;
            tried++;
            try {
                const results = await source.search(query, { ...ask, apiKey: entry.apiKey });
                await this.usage.record(entry.id, month, { searches: 1 });
                this.working(source);
                this.lastUsed = entry.id;
                this.logDone(query, source.name, results.length, failed, started);
                return { results, source: source.name, failed };
            } catch (error) {
                if (options.signal.aborted) throw error;
                const failure = this.failing(source, error, entry.apiKey);
                if (failure.failure === 'exhausted') await this.usage.record(entry.id, month, { exhausted: true });
                failed.push({ source: source.name, reason: describeFailure(failure) });
            }
        }

        const duckDuckGo = this.sources.get('duckduckgo');
        if (settings.duckduckgo && duckDuckGo && !this.resting('duckduckgo')) {
            tried++;
            try {
                const results = await this.paced(() => duckDuckGo.search(query, ask), options.signal);
                this.working(duckDuckGo);
                this.logDone(query, duckDuckGo.name, results.length, failed, started);
                return { results, source: duckDuckGo.name, failed };
            } catch (error) {
                if (options.signal.aborted) throw error;
                failed.push({ source: duckDuckGo.name, reason: describeFailure(this.failing(duckDuckGo, error)) });
            }
        } else if (settings.duckduckgo && this.resting('duckduckgo')) failed.push({ source: 'DuckDuckGo', reason: 'resting after it refused searches' });

        this.logger.debug({ query, failed, ms: this.now() - started }, 'Web search: no source answered.');
        if (tried === 0 && failed.length === 0)
            return { results: [], source: null, failed, nothingToAsk: 'every search API set up has used up its searches this month, or isn’t working, and DuckDuckGo is off' };
        return { results: [], source: null, failed };
    }

    /** What the Tools screen shows: each API's searches this month, and what isn't working. */
    public async notices(settings: WebSettings): Promise<ToolNotice[]> {
        const month = monthOf(this.now());
        const used = new Map((await this.usage.findMonth(month)).map((item) => [item.provider, item]));
        const notices: ToolNotice[] = [];
        const enabled = settings.providers.filter((entry) => entry.enabled);
        if (enabled.length === 0) notices.push({ key: settings.duckduckgo ? 'assistant.tool.searchNoApi' : 'assistant.tool.searchOff', params: {}, level: 'warning', since: null });
        for (const entry of enabled) {
            const name = this.sources.get(entry.id)?.name ?? entry.id;
            const usage = used.get(entry.id);
            const limit = monthlyLimit(entry);
            const searches = usage?.searches ?? 0;
            notices.push(
                limit === null
                    ? { key: 'assistant.tool.searchUsage', params: { source: name, searches }, level: 'info', since: null }
                    : { key: 'assistant.tool.searchUsageOf', params: { source: name, searches, limit }, level: 'info', since: null }
            );
            if (usage?.exhausted) notices.push({ key: 'assistant.tool.searchExhausted', params: { source: name }, level: 'warning', since: null });
            else if (limit !== null && searches >= limit) notices.push({ key: 'assistant.tool.searchLimit', params: { source: name, limit }, level: 'warning', since: null });
            const state = this.states.get(entry.id);
            if (state && state.failure !== 'exhausted' && (state.failure !== 'unauthorized' || state.key === entry.apiKey)) notices.push(this.stateNotice(name, state));
        }
        const duckDuckGo = this.states.get('duckduckgo');
        if (settings.duckduckgo && duckDuckGo) notices.push(this.stateNotice('DuckDuckGo', duckDuckGo));
        return notices;
    }

    private stateNotice(name: string, state: SourceState): ToolNotice {
        const key = {
            refused: 'assistant.tool.searchRefused',
            exhausted: 'assistant.tool.searchExhausted',
            unauthorized: 'assistant.tool.searchUnauthorized',
            unreadable: 'assistant.tool.searchUnreadable',
            unreachable: 'assistant.tool.searchUnreachable'
        }[state.failure];
        return { key, params: { source: name, reason: state.reason }, level: 'warning', since: state.since.toISOString() };
    }

    /** The APIs in turn: those after the last one used first, so the searches spread over them. */
    private inTurn(entries: readonly WebProviderEntry[]): WebProviderEntry[] {
        const enabled = entries.filter((entry) => entry.enabled);
        const last = enabled.findIndex((entry) => entry.id === this.lastUsed);
        return last < 0 ? enabled : [...enabled.slice(last + 1), ...enabled.slice(0, last + 1)];
    }

    /** Why an API isn't asked now: used up, at its limit, its key refused, or resting. */
    private unavailable(entry: WebProviderEntry, usage: WebSearchUsage | undefined): boolean {
        const limit = monthlyLimit(entry);
        if (usage?.exhausted || (limit !== null && (usage?.searches ?? 0) >= limit)) return true;
        const state = this.states.get(entry.id);
        if (state?.failure === 'unauthorized' && state.key === entry.apiKey) return true;
        return this.resting(entry.id);
    }

    private resting(id: SearchSourceId): boolean {
        const state = this.states.get(id);
        return state !== undefined && state.restUntil > this.now();
    }

    /** Runs a DuckDuckGo search after the last one, at least the gap apart. */
    private paced<T>(search: () => Promise<T>, signal: AbortSignal): Promise<T> {
        const run = this.duckDuckGoQueue.then(async () => {
            const wait = this.duckDuckGoLast + this.gapMs - this.now();
            if (wait > 0) await sleep(wait, signal);
            this.duckDuckGoLast = this.now();
            return search();
        });
        this.duckDuckGoQueue = run.catch(() => {});
        return run;
    }

    private working(source: SearchSource): void {
        const state = this.states.get(source.id);
        if (state) this.logger.info({ source: source.id, failedSince: state.since }, `${source.name} is searching again.`);
        this.states.delete(source.id);
    }

    /** Keeps the failure (logged when it starts or changes, not on every search) and returns it. */
    private failing(source: SearchSource, error: unknown, key?: string): SearchError {
        const failure = error instanceof SearchError ? error : new SearchError('unreachable', (error as Error).message);
        const now = this.now();
        const before = this.states.get(source.id);
        const same = before?.failure === failure.failure;
        const rest = failure.failure === 'refused' ? REST_MS[source.id === 'duckduckgo' ? 'duckduckgo' : 'api'] : 0;
        this.states.set(source.id, { failure: failure.failure, reason: failure.message, since: same ? before.since : new Date(now), restUntil: now + rest, ...(key ? { key } : {}) });
        if (!same) this.logger.warn({ source: source.id, failure: failure.failure, reason: failure.message }, `${source.name} isn’t searching: ${describeFailure(failure)}.`);
        return failure;
    }

    private logDone(query: string, source: string, results: number, failed: SearchOutcome['failed'], started: number): void {
        this.logger.debug({ query, source, results, failed, ms: this.now() - started }, 'Web search.');
    }
}

function describeFailure(error: SearchError): string {
    if (error.failure === 'refused') return `refusing searches for now (${error.message})`;
    if (error.failure === 'exhausted') return `its searches are used up for this month (${error.message})`;
    if (error.failure === 'unauthorized') return `its API key was refused (${error.message})`;
    if (error.failure === 'unreadable') return `its answer couldn’t be read (${error.message})`;
    return error.message;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener(
            'abort',
            () => {
                clearTimeout(timer);
                reject(signal.reason as Error);
            },
            { once: true }
        );
    });
}
