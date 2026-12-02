import en from './i18n/en.ts';
import { t, type TranslationKey } from './i18n/index.ts';
import { nextInPool, type WaitKind, type WaitStage } from './components/waiting-lines.ts';

// The words of the waiting lines (docs/voices.md, Waiting lines): a pool in `en.ts` (`waiting`) for each kind of wait and
// stage. The thinking lines are fixed, so they are said ahead into the speech cache; the tool lines name the tool, so
// they are said when needed (and kept then).

type Pool = keyof (typeof en)['waiting'];

const POOLS: Record<WaitKind, Record<WaitStage, Pool>> = {
    thinking: { first: 'thinkingFirst', second: 'thinkingSecond', third: 'thinkingThird', every: 'thinkingEvery' },
    tool: { first: 'toolFirst', second: 'toolSecond', third: 'toolThird', every: 'toolEvery' }
};

/** A pool's keys, in the catalog's order. */
function keys(pool: Pool): TranslationKey[] {
    return Object.keys(en.waiting[pool]).map((leaf) => `waiting.${pool}.${leaf}` as TranslationKey);
}

/** The next line for this wait and stage, from its pool's shuffled loop; `tool` fills `{tool}`. */
export function waitingLine(kind: WaitKind, stage: WaitStage, tool: string | null): string {
    const pool = POOLS[kind][stage];
    const all = keys(pool);
    return t(all[nextInPool(pool, all.length)]!, { tool: tool ?? '' });
}

/** Every thinking line: the ones said ahead into the speech cache. */
export function thinkingLines(): string[] {
    return Object.values(POOLS.thinking).flatMap((pool) => keys(pool).map((key) => t(key)));
}
