import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createLogger } from '../../src/utility/logger.ts';
import {
    BraveApi,
    DuckDuckGoSource,
    ExaApi,
    FirecrawlApi,
    ParallelApi,
    REST_MS,
    SearchError,
    SerperApi,
    TavilyApi,
    WebSearch,
    cleanText,
    duckDuckGoTarget,
    monthOf,
    readDuckDuckGoPage,
    type SearchFetch,
    type SearchSource,
    type SearchUsageStore
} from '../../src/utility/web-search/index.ts';
import type { SearchResult, SearchSourceId, WebSearchUsage, WebSettings } from '../../src/types/index.ts';

// Searching (docs/web.md): each search API's request and answer, as its documentation showed on 2026-12-03; DuckDuckGo's
// page, saved that day; and taking turns, the monthly limits, and what each source is going through. No test reaches the
// internet.

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, '../fixtures/web', name), 'utf8');
const signal = new AbortController().signal;
const logger = createLogger({ console: false });

/** A stand-in `fetch` that answers every request the same and keeps the last one. */
function stub(status: number, body: unknown): SearchFetch & { url: string; init: RequestInit } {
    const fetcher = async (url: string, init: RequestInit) => {
        Object.assign(fetcher, { url, init });
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    };
    return fetcher as SearchFetch & { url: string; init: RequestInit };
}

const sent = (fetcher: { init: RequestInit }) => JSON.parse(String(fetcher.init.body)) as Record<string, unknown>;
const header = (fetcher: { init: RequestInit }, name: string) => (fetcher.init.headers as Record<string, string>)[name];
const failureOf = async (search: Promise<unknown>) => ((await search.catch((caught: unknown) => caught)) as SearchError).failure;
const options = { count: 3, signal, apiKey: 'KEY' };

describe('The search APIs', () => {
    it('Brave: a GET with the key in X-Subscription-Token, its codes told apart', async () => {
        const fetcher = stub(200, {
            web: { results: [{ title: 'Heat <strong>pumps</strong>', url: 'https://a.com/', description: 'Work &amp; save', age: '2 days ago' }, { title: 'No address' }] }
        });
        expect(await new BraveApi(fetcher).search('heat pumps', { ...options, recency: 'week' })).toEqual([{ title: 'Heat pumps', url: 'https://a.com/', snippet: 'Work & save', date: '2 days ago' }]);
        const url = new URL(fetcher.url);
        expect(url.origin + url.pathname).toBe('https://api.search.brave.com/res/v1/web/search');
        expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: 'heat pumps', count: '3', freshness: 'pw' });
        expect(header(fetcher, 'X-Subscription-Token')).toBe('KEY');

        expect(await failureOf(new BraveApi(stub(422, { error: { code: 'SUBSCRIPTION_TOKEN_INVALID' } })).search('x', options))).toBe('unauthorized');
        expect(await failureOf(new BraveApi(stub(429, { error: { code: 'QUOTA_LIMITED' } })).search('x', options))).toBe('exhausted');
        expect(await failureOf(new BraveApi(stub(429, { error: { code: 'RATE_LIMITED' } })).search('x', options))).toBe('refused');
    });

    it('Tavily: a basic search with a bearer key; 432 is its limit', async () => {
        const fetcher = stub(200, { results: [{ title: 'A', url: 'https://a.com/', content: 'Text', published_date: 'Tue, 11 Mar 2025 17:00:00 GMT', score: 0.9 }] });
        expect(await new TavilyApi(fetcher).search('x', { ...options, recency: 'month' })).toEqual([{ title: 'A', url: 'https://a.com/', snippet: 'Text', date: 'Tue, 11 Mar 2025 17:00:00 GMT' }]);
        expect(fetcher.url).toBe('https://api.tavily.com/search');
        expect(header(fetcher, 'Authorization')).toBe('Bearer KEY');
        expect(sent(fetcher)).toMatchObject({ query: 'x', max_results: 3, search_depth: 'basic', time_range: 'month' });
        expect(await failureOf(new TavilyApi(stub(432, { detail: { error: 'exceeds your plan' } })).search('x', options))).toBe('exhausted');
        expect(await failureOf(new TavilyApi(stub(401, {})).search('x', options))).toBe('unauthorized');
    });

    it('Exa: lite, with short highlights and a start date; 402 when used up', async () => {
        const fetcher = stub(200, { results: [{ title: 'A', url: 'https://a.com/', publishedDate: '2026-11-08T00:00:00.000Z', highlights: ['One.', 'Two.'] }] });
        expect(await new ExaApi(fetcher).search('x', { ...options, recency: 'day' })).toEqual([{ title: 'A', url: 'https://a.com/', snippet: 'One. … Two.', date: '2026-11-08' }]);
        expect(fetcher.url).toBe('https://api.exa.ai/search');
        expect(header(fetcher, 'x-api-key')).toBe('KEY');
        expect(sent(fetcher)).toMatchObject({
            query: 'x',
            type: 'lite',
            numResults: 3,
            contents: { highlights: { maxCharacters: 300 } },
            startPublishedDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/)
        });
        expect(await failureOf(new ExaApi(stub(402, { tag: 'NO_MORE_CREDITS' })).search('x', options))).toBe('exhausted');
    });

    it('Parallel: fast mode, the query as objective and query, results inside advanced_settings', async () => {
        const fetcher = stub(200, { results: [{ url: 'https://a.com/', title: 'A', excerpts: ['## Heading\n**Bold** [link](https://b.com) text'], publish_date: null }] });
        expect(await new ParallelApi(fetcher).search('x', { ...options, recency: 'year' })).toEqual([{ title: 'A', url: 'https://a.com/', snippet: 'Heading Bold link text' }]);
        expect(fetcher.url).toBe('https://api.parallel.ai/v1/search');
        expect(sent(fetcher)).toMatchObject({
            objective: 'x',
            search_queries: ['x'],
            mode: 'fast',
            advanced_settings: { max_results: 3, source_policy: { after_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } }
        });
        expect(await failureOf(new ParallelApi(stub(402, {})).search('x', options))).toBe('exhausted');
    });

    it('Firecrawl: no scraping, its results in data.web', async () => {
        const fetcher = stub(200, { success: true, data: { web: [{ title: 'A', url: 'https://a.com/', description: 'Text', position: 1 }] }, creditsUsed: 2 });
        expect(await new FirecrawlApi(fetcher).search('x', { ...options, recency: 'week' })).toEqual([{ title: 'A', url: 'https://a.com/', snippet: 'Text' }]);
        expect(fetcher.url).toBe('https://api.firecrawl.dev/v2/search');
        expect(sent(fetcher)).toEqual({ query: 'x', limit: 3, tbs: 'qdr:w' });
        expect(sent(fetcher)).not.toHaveProperty('scrapeOptions');
    });

    it('Serper: Google’s organic results, its answer first; a 400 about credits is used up', async () => {
        const fetcher = stub(200, {
            answerBox: { title: 'Library hours', link: 'https://library.example/hours', answer: '9 a.m. to 5 p.m.' },
            organic: [
                { title: 'Hours', link: 'https://library.example/hours', snippet: 'Open daily' },
                { title: 'B', link: 'https://b.com/', snippet: 'Other', date: 'Mar 10, 2022' }
            ]
        });
        expect(await new SerperApi(fetcher).search('x', options)).toEqual([
            { title: 'Library hours', url: 'https://library.example/hours', snippet: '9 a.m. to 5 p.m.' },
            { title: 'B', url: 'https://b.com/', snippet: 'Other', date: 'Mar 10, 2022' }
        ]);
        expect(fetcher.url).toBe('https://google.serper.dev/search');
        expect(header(fetcher, 'X-API-KEY')).toBe('KEY');
        expect(await failureOf(new SerperApi(stub(400, { message: 'Not enough credits' })).search('x', options))).toBe('exhausted');
    });

    it('fails clearly on an error, a broken answer, or no answer', async () => {
        expect(await failureOf(new TavilyApi(stub(500, 'oops')).search('x', options))).toBe('unreachable');
        expect(await failureOf(new TavilyApi(stub(200, '<html>')).search('x', options))).toBe('unreadable');
        const down: SearchFetch = async () => {
            throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') });
        };
        const error = (await new TavilyApi(down).search('x', options).catch((caught: unknown) => caught)) as SearchError;
        expect(error).toMatchObject({ failure: 'unreachable', message: expect.stringContaining('ENOTFOUND') });
    });

    it('cleans snippets and cuts long ones at a word', () => {
        expect(cleanText('<b>A</b> &quot;b&quot;\n\n# c ![img](x.png)')).toBe('A "b" c');
        const long = cleanText('word '.repeat(200));
        expect(long.length).toBeLessThanOrEqual(301);
        expect(long.endsWith('word…')).toBe(true);
    });
});

describe('DuckDuckGo', () => {
    it('reads its results page', () => {
        const page = readDuckDuckGoPage(fixture('duckduckgo-results.html'));
        expect(page.kind).toBe('results');
        if (page.kind !== 'results') return;
        expect(page.results).toHaveLength(10);
        expect(page.results[0]).toEqual({
            title: 'Node.js — Node.js Releases',
            url: 'https://nodejs.org/en/about/previous-releases',
            snippet: expect.stringContaining('free, open-source, cross-platform JavaScript runtime')
        });
    });

    it('knows its CAPTCHA, which comes as HTTP 202', async () => {
        const challenge = fixture('duckduckgo-challenge.html');
        expect(readDuckDuckGoPage(challenge)).toEqual({ kind: 'challenge' });
        expect(await failureOf(new DuckDuckGoSource(stub(202, challenge)).search('x', options))).toBe('refused');
    });

    it('skips ads, undoes its redirect, and tells no results from an unreadable page', () => {
        const page = readDuckDuckGoPage(
            `<div class="result result--ad"><a class="result__a" href="https://ads.example.com/">Buy</a></div>` +
                `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://example.com/page')}&rut=x">Page</a><a class="result__snippet">Text</a></div>`
        );
        expect(page).toEqual({ kind: 'results', results: [{ title: 'Page', url: 'https://example.com/page', snippet: 'Text' }] });
        expect(duckDuckGoTarget('https://duckduckgo.com/y.js?ad=1')).toBeNull();
        expect(readDuckDuckGoPage('<div class="no-results">No results.</div>')).toEqual({ kind: 'none' });
        expect(readDuckDuckGoPage('<div class="new-layout"></div>')).toEqual({ kind: 'unreadable' });
    });

    it('sends the query as a form, with the recency', async () => {
        const fetcher = stub(200, fixture('duckduckgo-results.html'));
        await new DuckDuckGoSource(fetcher).search('heat pumps', { ...options, recency: 'week' });
        expect(new URLSearchParams(String(fetcher.init.body)).get('q')).toBe('heat pumps');
        expect(new URLSearchParams(String(fetcher.init.body)).get('df')).toBe('w');
    });
});

describe('Taking turns', () => {
    /** A source that answers, or throws what `fail` gives. */
    function source(id: SearchSourceId, fail?: () => SearchError) {
        const calls: string[] = [];
        const item: SearchSource & { calls: string[] } = {
            id,
            name: id,
            calls,
            search: async (_query, given) => {
                calls.push(given.apiKey ?? '');
                const error = fail?.();
                if (error) throw error;
                return [{ title: id, url: `https://${id}.example/`, snippet: '' } satisfies SearchResult];
            }
        };
        return item;
    }

    /** db.json's usage records, in memory. */
    function memoryUsage(): SearchUsageStore & { records: WebSearchUsage[] } {
        const records: WebSearchUsage[] = [];
        return {
            records,
            findMonth: async (month) => records.filter((item) => item.month === month).map((item) => ({ ...item })),
            record: async (provider, month, change) => {
                let found = records.find((item) => item.provider === provider && item.month === month);
                if (!found) records.push((found = { provider, month, searches: 0, exhausted: false }));
                found.searches += change.searches ?? 0;
                found.exhausted ||= change.exhausted ?? false;
            }
        };
    }

    const settings = (ids: SearchSourceId[], extra: Partial<WebSettings> = {}): WebSettings => ({
        providers: ids.filter((id) => id !== 'duckduckgo').map((id) => ({ id: id as WebSettings['providers'][number]['id'], apiKey: `key-${id}`, enabled: true })),
        duckduckgo: false,
        ...extra
    });
    const ask = { count: 5, signal };

    it('spreads the searches over the APIs, one per search, and counts them by month', async () => {
        const usage = memoryUsage();
        const tavily = source('tavily');
        const exa = source('exa');
        const search = new WebSearch({ logger, usage, sources: [tavily, exa] });
        const answered = [];
        for (let i = 0; i < 4; i++) answered.push((await search.search('x', settings(['tavily', 'exa']), ask)).source);
        expect(answered).toEqual(['tavily', 'exa', 'tavily', 'exa']);
        expect(tavily.calls).toEqual(['key-tavily', 'key-tavily']);
        expect(usage.records).toEqual([
            { provider: 'tavily', month: monthOf(Date.now()), searches: 2, exhausted: false },
            { provider: 'exa', month: monthOf(Date.now()), searches: 2, exhausted: false }
        ]);
    });

    it('goes on to the next when one fails, in the same search', async () => {
        const search = new WebSearch({ logger, usage: memoryUsage(), sources: [source('tavily', () => new SearchError('unreachable', 'it took too long to answer')), source('exa')] });
        const outcome = await search.search('x', settings(['tavily', 'exa']), ask);
        expect(outcome).toMatchObject({ source: 'exa', failed: [{ source: 'tavily', reason: 'it took too long to answer' }] });
    });

    it('stops an API at its free searches a month, or the monthly set, and goes on to the next', async () => {
        const usage = memoryUsage();
        await usage.record('firecrawl', monthOf(Date.now()), { searches: 500 });
        const firecrawl = source('firecrawl');
        const search = new WebSearch({ logger, usage, sources: [firecrawl, source('exa')] });
        expect((await search.search('x', settings(['firecrawl', 'exa']), ask)).source).toBe('exa');
        expect(firecrawl.calls).toEqual([]);
        // Its own monthly, above the free allowance.
        const raised = settings(['firecrawl']);
        raised.providers[0]!.monthly = 600;
        expect((await search.search('x', raised, ask)).source).toBe('firecrawl');
        expect(await search.notices(raised)).toContainEqual({ key: 'assistant.tool.searchUsageOf', params: { source: 'firecrawl', searches: 501, limit: 600 }, level: 'info', since: null });
    });

    it('marks an API used up when it says so, and doesn’t ask it again this month', async () => {
        const usage = memoryUsage();
        const brave = source('brave', () => new SearchError('exhausted', 'its allowance is used up (QUOTA_LIMITED)'));
        const search = new WebSearch({ logger, usage, sources: [brave, source('tavily')] });
        await search.search('x', settings(['brave', 'tavily']), ask);
        await search.search('x', settings(['brave', 'tavily']), ask);
        expect(brave.calls).toHaveLength(1);
        expect(usage.records.find((item) => item.provider === 'brave')).toMatchObject({ exhausted: true });
        expect(await search.notices(settings(['brave', 'tavily']))).toContainEqual({ key: 'assistant.tool.searchExhausted', params: { source: 'brave' }, level: 'warning', since: null });
    });

    it('leaves an API whose key was refused until the key changes', async () => {
        const exa = source('exa', () => new SearchError('unauthorized', 'HTTP 401: the API key was refused'));
        const search = new WebSearch({ logger, usage: memoryUsage(), sources: [exa] });
        expect((await search.search('x', settings(['exa']), ask)).source).toBeNull();
        expect((await search.search('x', settings(['exa']), ask)).nothingToAsk).toBeTruthy();
        expect(exa.calls).toHaveLength(1);
        const newKey = settings(['exa']);
        newKey.providers[0]!.apiKey = 'new';
        await search.search('x', newKey, ask);
        expect(exa.calls).toEqual(['key-exa', 'new']);
    });

    it('rests an API that refused, then asks it again', async () => {
        let now = 1_000_000;
        let refuse = true;
        const serper = source('serper', () => (refuse ? new SearchError('refused', 'HTTP 429: too many requests') : (undefined as unknown as SearchError)));
        const search = new WebSearch({ logger, usage: memoryUsage(), sources: [serper], now: () => now });
        await search.search('x', settings(['serper']), ask);
        expect((await search.notices(settings(['serper']))).map((notice) => notice.key)).toContain('assistant.tool.searchRefused');
        now += REST_MS.api - 1;
        await search.search('x', settings(['serper']), ask);
        expect(serper.calls).toHaveLength(1);
        now += 2;
        refuse = false;
        expect((await search.search('x', settings(['serper']), ask)).source).toBe('serper');
        expect((await search.notices(settings(['serper']))).filter((notice) => notice.level === 'warning')).toEqual([]);
    });

    it('falls back on DuckDuckGo, paced, when no API answers', async () => {
        let now = 0;
        const duckDuckGo = source('duckduckgo');
        const search = new WebSearch({ logger, usage: memoryUsage(), sources: [source('tavily', () => new SearchError('exhausted', 'used up')), duckDuckGo], now: () => now, duckDuckGoGapMs: 30 });
        const outcome = await search.search('x', settings(['tavily'], { duckduckgo: true }), ask);
        expect(outcome).toMatchObject({ source: 'duckduckgo', failed: [{ source: 'tavily' }] });
        // A second search right away waits for the gap (the clock here moves only when told; the wait is real).
        const started = Date.now();
        now = 10;
        await search.search('x', settings([], { duckduckgo: true }), ask);
        expect(Date.now() - started).toBeGreaterThanOrEqual(15);
        expect(duckDuckGo.calls).toHaveLength(2);
    });

    it('says when there is nothing to search with', async () => {
        const search = new WebSearch({ logger, usage: memoryUsage(), sources: [] });
        expect(WebSearch.possible(settings([]))).toBe(false);
        expect(WebSearch.possible(settings([], { duckduckgo: true }))).toBe(true);
        expect(await search.notices(settings([], { duckduckgo: true }))).toEqual([{ key: 'assistant.tool.searchNoApi', params: {}, level: 'warning', since: null }]);
    });
});
