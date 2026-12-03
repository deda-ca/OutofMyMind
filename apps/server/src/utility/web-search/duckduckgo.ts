import { parseHTML } from 'linkedom';

import type { SearchResult } from '../../types/index.ts';
import { BROWSER_USER_AGENT } from '../web-page.ts';
import { SearchError, browserHeaders, cleanText, fetchWithin, type SearchFetch, type SearchOptions, type SearchSource } from './engine.ts';

// DuckDuckGo's page for browsers without JavaScript (docs/web.md, DuckDuckGo, the fallback): a form `POST` to
// `https://html.duckduckgo.com/html/`, as SearXNG does. Each result is a `.result` with its title in `a.result__a` and
// its text in `.result__snippet`; ads are `.result--ad`. Its links are sometimes its redirect
// (`//duckduckgo.com/l/?uddg=<url>`), undone here. It shows a CAPTCHA ("bots use DuckDuckGo too", HTTP 202) after a few
// searches close together and then blocks the address for about an hour, so it is only the fallback, and paced.

/** What a results page held. */
export type ResultsPage = { kind: 'results'; results: SearchResult[] } | { kind: 'none' } | { kind: 'challenge' } | { kind: 'unreadable' };

/** The address a DuckDuckGo link stands for: its own when it isn't the redirect, null when it can't be read. */
export function duckDuckGoTarget(href: string): string | null {
    let url: URL;
    try {
        url = new URL(href, 'https://duckduckgo.com/');
    } catch {
        return null;
    }
    if (/(^|\.)duckduckgo\.com$/.test(url.hostname)) {
        const target = url.pathname === '/l/' ? url.searchParams.get('uddg') : null;
        if (!target) return null;
        try {
            url = new URL(target);
        } catch {
            return null;
        }
    }
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
}

/** What a DuckDuckGo results page holds. */
export function readDuckDuckGoPage(html: string): ResultsPage {
    const { document } = parseHTML(html);
    if (document.querySelector('.anomaly-modal__modal, #challenge-form, form[action*="anomaly"]')) return { kind: 'challenge' };
    const results: SearchResult[] = [];
    for (const item of [...document.querySelectorAll('.result')]) {
        if (item.classList.contains('result--ad')) continue;
        const link = item.querySelector('a.result__a');
        const url = link ? duckDuckGoTarget(link.getAttribute('href') ?? '') : null;
        const title = cleanText(link?.textContent);
        if (!url || !title) continue;
        const snippet = cleanText(item.querySelector('.result__snippet')?.textContent);
        const date = cleanText(item.querySelector('.result__timestamp')?.textContent);
        results.push({ title, url, snippet, ...(date ? { date } : {}) });
    }
    if (results.length > 0) return { kind: 'results', results };
    if (document.querySelector('.no-results')) return { kind: 'none' };
    return { kind: 'unreadable' };
}

/** DuckDuckGo's page. */
export class DuckDuckGoSource implements SearchSource {
    readonly id = 'duckduckgo';
    readonly name = 'DuckDuckGo';
    private readonly fetch: SearchFetch;

    constructor(fetcher: SearchFetch = fetch) {
        this.fetch = fetcher;
    }

    public async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
        const form = new URLSearchParams({ q: query, b: '' });
        if (options.recency) form.set('df', options.recency[0]!);
        const response = await fetchWithin(
            this.fetch,
            this.name,
            'https://html.duckduckgo.com/html/',
            {
                method: 'POST',
                body: form.toString(),
                headers: { ...browserHeaders(BROWSER_USER_AGENT), 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://html.duckduckgo.com/' }
            },
            options.signal
        );
        if (response.status === 429 || response.status === 403) throw new SearchError('refused', `HTTP ${response.status}`);
        if (!response.ok) throw new SearchError('unreachable', `HTTP ${response.status}`);
        const page = readDuckDuckGoPage(await response.text());
        // Its CAPTCHA comes as HTTP 202.
        if (page.kind === 'challenge' || (response.status === 202 && page.kind !== 'results')) throw new SearchError('refused', 'a CAPTCHA');
        if (page.kind === 'unreadable') throw new SearchError('unreadable', 'no results could be read off its page');
        return page.kind === 'results' ? page.results.slice(0, options.count) : [];
    }
}
