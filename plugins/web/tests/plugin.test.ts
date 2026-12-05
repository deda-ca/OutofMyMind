import { describe, expect, it } from 'vitest';

import webPlugin from '../index.ts';
import { usageStore } from '../src/usage.ts';
import { WebSettingsSchema } from '../src/types.ts';
import { memoryStore, quietLogger } from './helpers.ts';

describe('the Web plugin', () => {
    it('is on by default, and its settings are valid when the section is empty', () => {
        expect(webPlugin.id).toBe('web');
        expect(webPlugin.enabledByDefault).toBe(true);
        expect(webPlugin.settings.parse({})).toEqual({ providers: [], duckduckgo: true });
    });

    it('starts with its host: a provider named for it, reading the settings as they are now', async () => {
        let settings = WebSettingsSchema.parse({});
        const instance = await webPlugin.create({
            logger: quietLogger(),
            settings: () => settings,
            store: memoryStore(),
            ask: async () => '',
            model: async () => null,
            dataDir: '/nowhere',
            notify: async () => undefined,
            changed: () => undefined,
            publish: () => undefined,
            vault: { accounts: async () => [], locked: () => false, password: async () => '', token: async () => '' },
            secrets: { get: async () => null, set: async () => undefined },
            events: { on: () => () => undefined }
        });
        expect(instance.provider.id).toBe('web');
        expect(instance.provider.source).toBe('plugin');
        expect(instance.provider.tools().map((tool) => tool.name)).toEqual(['search', 'fetch']);
        // DuckDuckGo off and no API: no search.
        settings = WebSettingsSchema.parse({ duckduckgo: false });
        expect(instance.provider.tools().map((tool) => tool.name)).toEqual(['fetch']);
    });
});

describe('usageStore', () => {
    it('adds up a provider’s searches by month, marks it used up, and keeps a year', async () => {
        const usage = usageStore(memoryStore());
        await usage.record('tavily', '2026-12', { searches: 1 });
        await usage.record('tavily', '2026-12', { searches: 1 });
        await usage.record('exa', '2026-12', { exhausted: true });
        await usage.record('tavily', '2026-01', { searches: 9 });
        await usage.record('tavily', '2025-12', { searches: 9 });
        expect(await usage.findMonth('2026-12')).toEqual([
            { provider: 'tavily', month: '2026-12', searches: 2, exhausted: false },
            { provider: 'exa', month: '2026-12', searches: 0, exhausted: true }
        ]);
        // Writing a month lets go of those more than 11 months before it: the last 12 are kept.
        await usage.record('tavily', '2026-12', { searches: 1 });
        expect(await usage.findMonth('2026-12')).toContainEqual({ provider: 'tavily', month: '2026-12', searches: 3, exhausted: false });
        expect(await usage.findMonth('2026-01')).toHaveLength(1);
        expect(await usage.findMonth('2025-12')).toEqual([]);
    });

    it('writes nothing when nothing changes, and reads a damaged value as none', async () => {
        const store = memoryStore();
        const usage = usageStore(store);
        await usage.record('exa', '2026-12', { exhausted: true });
        await usage.record('exa', '2026-12', { exhausted: true });
        await usage.record('exa', '2026-12', {});
        expect(store.writes).toBe(1);
        await store.set('usage', 'not a list');
        expect(await usage.findMonth('2026-12')).toEqual([]);
    });
});
