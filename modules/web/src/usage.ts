import type { ModuleStore } from '@jarvis/module';

import type { SearchUsageStore } from './search/index.ts';
import { WebSearchUsageSchema, type WebSearchUsage } from './types.ts';

// How many searches each search API had, a record per API and month (docs/web.md, Taking turns), kept in the module's
// store under `usage`. The last 12 months are kept.

const KEY = 'usage';
const UsageListSchema = WebSearchUsageSchema.array();

/** The month `count` months before `month` (`YYYY-MM`). */
export function previousMonths(month: string, count: number): string {
    const [year, number] = month.split('-').map(Number) as [number, number];
    const date = new Date(Date.UTC(year, number - 1 - count, 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The usage records over the module's store. A value that can't be read counts as none. */
export function usageStore(store: ModuleStore): SearchUsageStore {
    const all = async (): Promise<WebSearchUsage[]> => {
        const parsed = UsageListSchema.safeParse((await store.get(KEY)) ?? []);
        return parsed.success ? parsed.data : [];
    };
    return {
        findMonth: async (month) => (await all()).filter((item) => item.month === month),
        /** Adds `searches` to a provider's month, and marks it used up when `exhausted`; writes nothing when nothing changes. */
        record: async (provider, month, change) => {
            const list = await all();
            const before = list.find((item) => item.provider === provider && item.month === month);
            if (!change.searches && (!change.exhausted || before?.exhausted)) return;
            const kept = list.filter((item) => item.month >= previousMonths(month, 11) && !(item.provider === provider && item.month === month));
            const searches = (before?.searches ?? 0) + (change.searches ?? 0);
            await store.set(KEY, [...kept, { provider, month, searches, exhausted: (before?.exhausted ?? false) || (change.exhausted ?? false) }]);
        }
    };
}
