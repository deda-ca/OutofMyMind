import { computed, ref } from 'vue';

/**
 * The right-hand panel: lists, or details about what is open in the page (docs/client.md, The layout). The layout keeps
 * one panel area; a page fills it with `<SidePanel>`, and a page without one gets the full width.
 *
 * On a wide screen the panel sits beside the page, and the person can hide it; the choice is remembered in this browser.
 * Below `lg` it slides over the page from the right, and starts closed each time.
 */

/** Where the wide-screen choice is remembered. */
export const OPEN_KEY = 'jarvis.sidePanel.open';

/** Below this width (Bootstrap 6's `lg`) the panel slides over the page instead of sitting beside it. */
export const NARROW_QUERY = '(width < 1024px)';

/** Whether the panel is open on a wide screen. Nothing saved, or storage blocked: open. */
export function readOpen(storage: Pick<Storage, 'getItem'> | null = typeof window === 'undefined' ? null : window.localStorage): boolean {
    try {
        return storage?.getItem(OPEN_KEY) !== 'false';
    } catch {
        return true;
    }
}

/** Remembers the wide-screen choice. Storage blocked: it lasts until reload. */
export function writeOpen(open: boolean, storage: Pick<Storage, 'setItem'> | null = typeof window === 'undefined' ? null : window.localStorage): void {
    try {
        storage?.setItem(OPEN_KEY, String(open));
    } catch {
        // Storage blocked.
    }
}

const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_QUERY) : null;

/** The screen is narrower than `lg`: the panel slides over the page. */
export const narrow = ref(media?.matches ?? false);
media?.addEventListener('change', (event) => {
    narrow.value = event.matches;
});

/** How many `<SidePanel>`s are on screen (0 or 1; a count, so a page switch can't leave it wrong). */
export const panelCount = ref(0);
/** Open on a wide screen (remembered). */
const wideOpen = ref(readOpen());
/** Open on a narrow screen (not remembered: it covers the page). */
const narrowOpen = ref(false);

/** The page has a panel. */
export const hasPanel = computed(() => panelCount.value > 0);
/** The panel is showing. */
export const panelShown = computed(() => hasPanel.value && (narrow.value ? narrowOpen.value : wideOpen.value));

/** Opens or closes the panel, for the screen size it is on. */
export function togglePanel(): void {
    if (narrow.value) narrowOpen.value = !narrowOpen.value;
    else {
        wideOpen.value = !wideOpen.value;
        writeOpen(wideOpen.value);
    }
}

/** Closes the panel when it covers the page (narrow screens): after picking something in it, or on Escape. */
export function closeNarrowPanel(): void {
    narrowOpen.value = false;
}
