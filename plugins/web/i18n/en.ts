// The Web plugin's text (docs/plugins.md, Its text): the client puts it under `plugin.web`. English only, as the rest.

export default {
    searchUsage: '{source}: {searches} searches this month.',
    searchUsageOf: '{source}: {searches} of {limit} searches this month.',
    searchLimit: '{source} has had its {limit} searches this month; it is used again next month. Raise its "monthly" in plugins.web.providers to go on (it may cost).',
    searchExhausted: '{source} says its searches are used up; it is tried again next month.',
    searchRefused: '{source} is refusing searches since {since} ({reason}). It is left alone for a while; the others answer meanwhile.',
    searchUnauthorized: '{source} refused its API key since {since} ({reason}). Check the key in .env and plugins.web.providers.',
    searchUnreadable: '{source}’s answers couldn’t be read since {since} ({reason}).',
    searchUnreachable: '{source} couldn’t be reached since {since} ({reason}).',
    searchNoApi: 'No search API is set up, so searches go to DuckDuckGo’s page, which blocks after a few searches close together. Add one or more under plugins.web.providers.',
    searchOff: 'Web search is off: no search API is set up and DuckDuckGo is off (plugins.web).'
} as const;
