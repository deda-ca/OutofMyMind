import { ref } from 'vue';

// Which engine cards on AI → Engines are collapsed to one line (docs/engines.md, Client: AI → Engines), remembered in this
// browser by engine id. A card nobody has collapsed is open.

const STORAGE = 'jarvis.ai.engine.collapsed';

/** The collapsed ids read from a stored text; anything that isn't a list of strings is none. */
export function parseCollapsed(stored: string | null): string[] {
    try {
        const value: unknown = JSON.parse(stored ?? '[]');
        return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

/** The stored ids after collapsing (`true`) or opening these engines: each once, in the order first collapsed. */
export function withCollapsed(current: readonly string[], ids: readonly string[], collapse: boolean): string[] {
    if (!collapse) return current.filter((id) => !ids.includes(id));
    return [...current, ...ids.filter((id) => !current.includes(id))];
}

function stored(): string | null {
    try {
        return localStorage.getItem(STORAGE);
    } catch {
        return null;
    }
}

const collapsed = ref<string[]>(parseCollapsed(stored()));

function persist(): void {
    try {
        localStorage.setItem(STORAGE, JSON.stringify(collapsed.value));
    } catch {
        // Not remembered; the screen still works.
    }
}

export function isEngineCollapsed(id: string): boolean {
    return collapsed.value.includes(id);
}

/** Collapses or opens these engines (one, or every one for Collapse all and Expand all). */
export function setEnginesCollapsed(ids: readonly string[], collapse: boolean): void {
    collapsed.value = withCollapsed(collapsed.value, ids, collapse);
    persist();
}

export function toggleEngineCollapsed(id: string): void {
    setEnginesCollapsed([id], !isEngineCollapsed(id));
}

/** Forgets a deleted engine, so a new one with its id starts open. */
export function forgetEngine(id: string): void {
    setEnginesCollapsed([id], false);
}
