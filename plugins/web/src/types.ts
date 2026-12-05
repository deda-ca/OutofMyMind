import z from 'zod';

// The web (docs/web.md): searching, and reading a page. A search goes to one of the search APIs set up in the config file,
// taking turns so each one's free allowance lasts; DuckDuckGo's plain page is the fallback without a key.

/** The search APIs Jarvis can use (docs/web.md, The providers). */
export const SEARCH_PROVIDERS = ['brave', 'tavily', 'exa', 'parallel', 'firecrawl', 'serper'] as const;

export type SearchProviderId = (typeof SEARCH_PROVIDERS)[number];

/** Every source of results: the APIs, and DuckDuckGo's page. */
export type SearchSourceId = SearchProviderId | 'duckduckgo';

/**
 * Each API's free searches a month, as it was on 2026-12-03 (docs/web.md, The providers): Jarvis stops using it there,
 * so it never runs into paid use. Serper's free searches are given once, not monthly: null, no monthly stop.
 */
export const SEARCH_FREE_MONTHLY: Record<SearchProviderId, number | null> = {
    brave: 1000,
    tavily: 1000,
    exa: 2000,
    parallel: 5000,
    firecrawl: 500,
    serper: null
};

/** How recent a result must be. */
export const RECENCIES = ['day', 'week', 'month', 'year'] as const;

export type Recency = (typeof RECENCIES)[number];

/** One search API in `plugins.web.providers`. */
export const WebProviderEntrySchema = z
    .object({
        id: z.enum(SEARCH_PROVIDERS).meta({ kind: 'text', description: 'Which one: brave, tavily, exa, parallel, firecrawl or serper.', example: 'tavily' }),
        apiKey: z.string().trim().min(1).max(500).meta({ kind: 'text', ownerOnly: true, description: 'Its API key, written as ${NAME} from .env.', example: '${TAVILY_API_KEY}' }),
        monthly: z
            .int()
            .min(1)
            .max(10_000_000)
            .optional()
            .meta({ kind: 'int', description: 'The most searches a month Jarvis sends it. Default: its free allowance (Serper: none, its free searches are given once).' }),
        enabled: z.boolean().default(true).meta({ kind: 'bool', description: 'Off: kept in the file, but not used.' })
    })
    .strict();

export type WebProviderEntry = z.infer<typeof WebProviderEntrySchema>;

/** `plugins.web` in the config file. Applied on save. */
export const WebSettingsSchema = z
    .object({
        providers: z
            .array(WebProviderEntrySchema)
            .max(SEARCH_PROVIDERS.length)
            .default([])
            .refine((list) => new Set(list.map((entry) => entry.id)).size === list.length, 'A provider is listed twice')
            .meta({
                kind: 'json',
                // Their keys: set on System → Configuration, never by Jarvis (docs/setup-by-talking.md).
                ownerOnly: true,
                description:
                    'The search APIs web__search uses, taking turns: [{ "id": "tavily", "apiKey": "${TAVILY_API_KEY}" }, …]. Each stops at its free searches a month unless "monthly" says otherwise.',
                example: [{ id: 'tavily', apiKey: '${TAVILY_API_KEY}' }]
            }),
        duckduckgo: z
            .boolean()
            .default(true)
            .meta({ kind: 'bool', description: 'Search DuckDuckGo’s page when no API answers (none set up, or all used up). It blocks after a few searches close together, so it is paced.' })
    })
    .strict();

export type WebSettings = z.infer<typeof WebSettingsSchema>;

/** One search result, from any provider. */
export interface SearchResult {
    title: string;
    url: string;
    snippet: string;
    /** As the provider gives it ("4 days ago", "2026-11-08"). */
    date?: string;
}

/** A month as `YYYY-MM`. */
export const MonthSchema = z.string().regex(/^\d{4}-\d{2}$/);

/** How much a search API was used in a month, as Jarvis's database keeps it (docs/web.md, Taking turns). */
export const WebSearchUsageSchema = z.object({
    provider: z.string().max(30),
    month: MonthSchema,
    searches: z.int().nonnegative(),
    /** It said its allowance is used up: not asked again this month. */
    exhausted: z.boolean().default(false)
});

export type WebSearchUsage = z.infer<typeof WebSearchUsageSchema>;
