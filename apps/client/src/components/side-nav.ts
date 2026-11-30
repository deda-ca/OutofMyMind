import type { Ref } from 'vue';
import type { TranslationKey } from '../i18n/index.ts';

/** One screen in a side menu: its route name, label and Font Awesome icon. */
export interface SideNavItem {
    name: string;
    label: TranslationKey;
    icon: string;
    /** A count shown next to the label when above 0 (e.g. unread conversations); a dot in the icon strip. */
    badge?: Readonly<Ref<number>>;
}

/** A group of screens under a heading. */
export interface SideNavSection {
    header: TranslationKey;
    items: readonly SideNavItem[];
}

/** Where a menu's collapsed groups are remembered in this browser: one entry per menu. */
export function collapsedKey(navId: string): string {
    return `jarvis.sideNav.collapsed.${navId}`;
}

/** The group headings the person collapsed in this menu. Nothing saved, or storage blocked: none (all open). */
export function readCollapsed(navId: string, storage: Pick<Storage, 'getItem'> | null = typeof window === 'undefined' ? null : window.localStorage): string[] {
    try {
        const parsed: unknown = JSON.parse(storage?.getItem(collapsedKey(navId)) ?? '[]');
        return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
    } catch {
        return [];
    }
}

/** Remembers the collapsed groups. Storage blocked: the choice lasts until reload. */
export function writeCollapsed(navId: string, headers: readonly string[], storage: Pick<Storage, 'setItem'> | null = typeof window === 'undefined' ? null : window.localStorage): void {
    try {
        storage?.setItem(collapsedKey(navId), JSON.stringify(headers));
    } catch {
        // Storage blocked.
    }
}

/** The headings with `header` collapsed if it was open, open if it was collapsed. */
export function toggleCollapsed(collapsed: readonly string[], header: string): string[] {
    return collapsed.includes(header) ? collapsed.filter((entry) => entry !== header) : [...collapsed, header];
}

/** The items a group shows: all of them, or when it's collapsed only the open page's (so the person always sees where they are). */
export function shownItems(section: SideNavSection, collapsed: boolean, activeName: unknown): readonly SideNavItem[] {
    return collapsed ? section.items.filter((item) => item.name === activeName) : section.items;
}

/** The counts of a group's items added up: shown on a collapsed heading, so a count never hides with its group. */
export function groupBadge(section: SideNavSection): number {
    return section.items.reduce((sum, item) => sum + (item.badge?.value ?? 0), 0);
}
