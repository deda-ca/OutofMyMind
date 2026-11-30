import { ref } from 'vue';
import type { ConfigSetting } from '@jarvis/api';

// Which parts of the Configuration page are collapsed (docs/config-editor.md), remembered in this browser. One set, shared
// by the page's cards and the sections nested in them. A key is the section's path as the server writes it (`auth`,
// `auth.user`), or `general` for the top-level card.

const STORAGE = 'jarvis.system.config.collapsed';

/** The key of the card with the top-level settings. */
export const GENERAL = 'general';

/** The collapsed keys read from a stored text; anything that isn't a list of strings is none. */
export function parseCollapsed(stored: string | null): string[] {
    try {
        const value: unknown = JSON.parse(stored ?? '[]');
        return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [];
    } catch {
        return [];
    }
}

/** The key of every section, nested ones too (`auth`, `auth.user`, …), in the order they appear. */
export function sectionKeys(settings: ConfigSetting[]): string[] {
    return settings.flatMap((setting) => (setting.kind === 'section' ? [setting.path.join('.'), ...sectionKeys(setting.fields ?? [])] : []));
}

/** The stored text, or null when nothing is remembered (or the browser won't say). */
function stored(): string | null {
    try {
        return localStorage.getItem(STORAGE);
    } catch {
        return null;
    }
}

/** Whether a choice was remembered: until then, everything starts collapsed. */
let remembered = stored() !== null;

const collapsed = ref(new Set<string>(parseCollapsed(stored())));

function persist(): void {
    try {
        localStorage.setItem(STORAGE, JSON.stringify([...collapsed.value]));
    } catch {
        // Not remembered; the page still works.
    }
}

export function isCollapsed(key: string): boolean {
    return collapsed.value.has(key);
}

export function toggleCollapsed(key: string): void {
    if (!collapsed.value.delete(key)) collapsed.value.add(key);
    persist();
}

/** The keys that must be open to show the setting at `path` (`auth.user.email`): its card, and the sections around it. */
export function keysAround(path: string): string[] {
    const parts = path.split('.').map((part) => part.replace(/\[\d+\]$/, ''));
    // The last part is the setting itself; a setting with no section is in the General card.
    const sections = parts.slice(0, -1).map((_part, index) => parts.slice(0, index + 1).join('.'));
    return sections.length > 0 ? sections : [GENERAL];
}

/** The first time the page is opened in this browser, with nothing remembered: closes every card and section in `keys`. */
export function collapseUntilChosen(keys: string[]): void {
    if (remembered) return;
    remembered = true;
    collapsed.value = new Set(keys);
    persist();
}

/** Opens the card and the sections that hold the setting at `path`. */
export function openAround(path: string): void {
    const keys = keysAround(path);
    if (!keys.some((key) => collapsed.value.delete(key))) return;
    for (const key of keys) collapsed.value.delete(key);
    persist();
}

/** Opens or closes every card and section named in `keys`. */
export function setAllCollapsed(open: boolean, keys: string[]): void {
    collapsed.value = new Set(open ? [] : keys);
    persist();
}
