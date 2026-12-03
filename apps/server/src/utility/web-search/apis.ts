import type { SearchResult } from '../../types/index.ts';
import { SearchError, arrayOf, callApi, errorText, recencyStart, resultOf, type SearchFetch, type SearchOptions, type SearchSource } from './engine.ts';

// The search APIs (docs/web.md, The providers), each one request with its key, as their documentation said on
// 2026-12-03. Each asks for short snippets only: no page contents, which cost more and fill the context.

const json = (apiKeyHeader: Record<string, string>): Record<string, string> => ({ 'Content-Type': 'application/json', Accept: 'application/json', ...apiKeyHeader });

/** The results that have an address, at most `count`. */
function results(items: (SearchResult | null)[], count: number): SearchResult[] {
    return items.filter((item): item is SearchResult => item !== null).slice(0, count);
}

/** The key, which the search sends for an API. */
function keyOf(options: SearchOptions): string {
    if (!options.apiKey) throw new SearchError('unauthorized', 'no API key');
    return options.apiKey;
}

abstract class Api implements SearchSource {
    abstract readonly id: SearchSource['id'];
    abstract readonly name: string;
    protected readonly fetch: SearchFetch;

    constructor(fetcher: SearchFetch = fetch) {
        this.fetch = fetcher;
    }

    abstract search(query: string, options: SearchOptions): Promise<SearchResult[]>;
}

/** Brave Search API: its own index. `GET /res/v1/web/search`, key in `X-Subscription-Token`; a refused key is 422, used up a 429 with its code. */
export class BraveApi extends Api {
    readonly id = 'brave';
    readonly name = 'Brave';

    async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
        const params = new URLSearchParams({ q: query, count: String(options.count), text_decorations: 'false', safesearch: 'moderate' });
        if (options.recency) params.set('freshness', { day: 'pd', week: 'pw', month: 'pm', year: 'py' }[options.recency]);
        const data = (await callApi(
            this.fetch,
            this.name,
            `https://api.search.brave.com/res/v1/web/search?${params}`,
            { headers: json({ 'X-Subscription-Token': keyOf(options) }) },
            options.signal,
            (status, body) => {
                const code = (() => {
                    try {
                        return String((JSON.parse(body) as { error?: { code?: unknown } }).error?.code ?? '');
                    } catch {
                        return '';
                    }
                })();
                if (code === 'SUBSCRIPTION_TOKEN_INVALID' || code === 'SUBSCRIPTION_NOT_FOUND') return new SearchError('unauthorized', `the API key was refused (${code})`);
                if (['QUOTA_LIMITED', 'CREDIT_EXHAUSTED', 'USAGE_LIMIT_EXCEEDED'].includes(code)) return new SearchError('exhausted', `its allowance is used up (${code})`);
                if (status === 429) return new SearchError('refused', `too many requests (${code || 'HTTP 429'})`);
                return null;
            }
        )) as { web?: { results?: unknown } };
        return results(
            arrayOf(data.web?.results).map((item) => resultOf(item.title, item.url, item.description, item.age ?? item.page_age)),
            options.count
        );
    }
}

/** Tavily: made for AI agents. `POST /search`, `Authorization: Bearer`; a basic search is one credit; 432 and 433 are its limits. */
export class TavilyApi extends Api {
    readonly id = 'tavily';
    readonly name = 'Tavily';

    async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
        const body = { query, max_results: options.count, search_depth: 'basic', include_published_date: true, ...(options.recency ? { time_range: options.recency } : {}) };
        const data = (await callApi(
            this.fetch,
            this.name,
            'https://api.tavily.com/search',
            { method: 'POST', headers: json({ Authorization: `Bearer ${keyOf(options)}` }), body: JSON.stringify(body) },
            options.signal,
            (status, text) => (status === 432 || status === 433 ? new SearchError('exhausted', `its allowance is used up (HTTP ${status}${errorText(text) ? `: ${errorText(text)}` : ''})`) : null)
        )) as { results?: unknown };
        return results(
            arrayOf(data.results).map((item) => resultOf(item.title, item.url, item.content, item.published_date)),
            options.count
        );
    }
}

/** Exa: its own index, searched by meaning. `POST /search` with `type: lite` and short highlights, key in `x-api-key`; 402 when used up. */
export class ExaApi extends Api {
    readonly id = 'exa';
    readonly name = 'Exa';

    async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
        const body = {
            query,
            type: 'lite',
            numResults: options.count,
            contents: { highlights: { maxCharacters: 300 } },
            ...(options.recency ? { startPublishedDate: `${recencyStart(options.recency)}T00:00:00.000Z` } : {})
        };
        const data = (await callApi(
            this.fetch,
            this.name,
            'https://api.exa.ai/search',
            { method: 'POST', headers: json({ 'x-api-key': keyOf(options) }), body: JSON.stringify(body) },
            options.signal
        )) as {
            results?: unknown;
        };
        return results(
            arrayOf(data.results).map((item) => {
                const highlights = Array.isArray(item.highlights) ? item.highlights.filter((text): text is string => typeof text === 'string').join(' … ') : '';
                const date = typeof item.publishedDate === 'string' ? item.publishedDate.slice(0, 10) : undefined;
                return resultOf(item.title, item.url, highlights || item.summary || item.text, date);
            }),
            options.count
        );
    }
}

/** Parallel: an index for AI agents. `POST /v1/search` in `fast` mode, the question as the objective and the query; key in `x-api-key`. */
export class ParallelApi extends Api {
    readonly id = 'parallel';
    readonly name = 'Parallel';

    async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
        const body = {
            objective: query,
            search_queries: [query],
            mode: 'fast',
            // Its excerpts are long by default; the price doesn't depend on them.
            max_chars_total: options.count * 600,
            advanced_settings: { max_results: options.count, ...(options.recency ? { source_policy: { after_date: recencyStart(options.recency) } } : {}) }
        };
        const data = (await callApi(
            this.fetch,
            this.name,
            'https://api.parallel.ai/v1/search',
            { method: 'POST', headers: json({ 'x-api-key': keyOf(options) }), body: JSON.stringify(body) },
            options.signal
        )) as {
            results?: unknown;
        };
        return results(
            arrayOf(data.results).map((item) => {
                const excerpts = Array.isArray(item.excerpts) ? item.excerpts.filter((text): text is string => typeof text === 'string').join(' … ') : '';
                return resultOf(item.title, item.url, excerpts, item.publish_date);
            }),
            options.count
        );
    }
}

/** Firecrawl: `POST /v2/search` without scraping (two credits per ten results), `Authorization: Bearer`; 402 when used up. */
export class FirecrawlApi extends Api {
    readonly id = 'firecrawl';
    readonly name = 'Firecrawl';

    async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
        const body = { query, limit: options.count, ...(options.recency ? { tbs: `qdr:${options.recency[0]}` } : {}) };
        const data = (await callApi(
            this.fetch,
            this.name,
            'https://api.firecrawl.dev/v2/search',
            { method: 'POST', headers: json({ Authorization: `Bearer ${keyOf(options)}` }), body: JSON.stringify(body) },
            options.signal
        )) as { data?: { web?: unknown } | unknown[] };
        // Its documentation shows `data.web`; an older form is `data` as the list.
        const list = Array.isArray(data.data) ? data.data : (data.data as { web?: unknown } | undefined)?.web;
        return results(
            arrayOf(list).map((item) => resultOf(item.title, item.url, item.description ?? item.snippet, item.date)),
            options.count
        );
    }
}

/** Serper: Google's results. `POST https://google.serper.dev/search`, key in `X-API-KEY`; out of credits is a 400 that says so. */
export class SerperApi extends Api {
    readonly id = 'serper';
    readonly name = 'Serper';

    async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
        const body = { q: query, num: options.count, ...(options.recency ? { tbs: `qdr:${options.recency[0]}` } : {}) };
        const data = (await callApi(
            this.fetch,
            this.name,
            'https://google.serper.dev/search',
            { method: 'POST', headers: json({ 'X-API-KEY': keyOf(options) }), body: JSON.stringify(body) },
            options.signal,
            (status, text) => (status === 400 && /credit/i.test(text) ? new SearchError('exhausted', `its credits are used up (${errorText(text) || 'HTTP 400'})`) : null)
        )) as { organic?: unknown; answerBox?: Record<string, unknown> };
        const found = arrayOf(data.organic).map((item) => resultOf(item.title, item.link, item.snippet, item.date));
        // Google's own answer, when it has one ("9 a.m. to 5 p.m."), first.
        const answer = data.answerBox;
        const direct = answer && typeof answer.link === 'string' ? resultOf(answer.title, answer.link, answer.answer ?? answer.snippet, answer.date) : null;
        return results([direct, ...found.filter((item) => item?.url !== direct?.url)], options.count);
    }
}

/** Every API, by id. */
export function searchApis(fetcher?: SearchFetch): Api[] {
    return [new BraveApi(fetcher), new TavilyApi(fetcher), new ExaApi(fetcher), new ParallelApi(fetcher), new FirecrawlApi(fetcher), new SerperApi(fetcher)];
}
