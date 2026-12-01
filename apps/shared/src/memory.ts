// Memory (docs/memory.md): what Jarvis is told to remember. The kinds and modes the server and the client share.

/**
 * The kinds, in the order they are put in the prompt when it is full (instructions are the last cut). To add one, change
 * this list and `MEMORY_KIND_MODE`, and give it its text in the client's `en.ts` (`assistant.memory.kind.<id>`).
 */
export const MEMORY_KINDS = ['instruction', 'preference', 'fact', 'project', 'decision', 'context'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/** `always`: in every prompt. `recall`: found when it matters (put in the prompt while there is room, or looked up). */
export const MEMORY_MODES = ['always', 'recall'] as const;
export type MemoryMode = (typeof MEMORY_MODES)[number];

/** The mode a memory of each kind gets when none is said. The two kinds that change how Jarvis behaves are always on. */
export const MEMORY_KIND_MODE: Record<MemoryKind, MemoryMode> = {
    instruction: 'always',
    preference: 'always',
    fact: 'recall',
    project: 'recall',
    decision: 'recall',
    context: 'recall'
};

/** The kinds that are rules: put first in the prompt, under "Follow these rules". */
export const MEMORY_RULE_KINDS: readonly MemoryKind[] = ['instruction', 'preference'];

/** How the facts get to the model (`memory.facts` in the config file): all in the prompt while they fit, or only looked up. */
export const MEMORY_FACTS = ['inject', 'recall'] as const;
export type MemoryFacts = (typeof MEMORY_FACTS)[number];

/** Limits. */
export const MEMORY_TEXT_MAX = 500;
export const MEMORY_TOPIC_MAX = 40;
export const MEMORY_MAX = 1000;
export const MEMORY_AGENTS_MAX = 50;
/** The prompt's block, in characters, when the config file doesn't say. */
export const MEMORY_DEFAULT_BUDGET = 3000;

/** What a memory's history records happening to it. */
export const MEMORY_ACTIONS = ['created', 'changed', 'deleted', 'restored'] as const;
export type MemoryAction = (typeof MEMORY_ACTIONS)[number];

/** Who made a change: the user, on the screen, or Jarvis, when asked. */
export const MEMORY_BY = ['user', 'jarvis'] as const;
export type MemoryBy = (typeof MEMORY_BY)[number];
