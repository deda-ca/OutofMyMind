import { ref, type Ref } from 'vue';

// The text size of a screen (Read aloud, Workspace, To-do, Conversations): A− and A+ (TextSizeButtons.vue), the keys + and −, remembered in
// this browser under the screen's own key.

/** The text sizes offered: A− and A+ step through them. */
export const ZOOMS = [0.85, 1, 1.15, 1.3, 1.5, 1.75, 2, 2.4, 2.8];

/** The zoom one step from `zoom` (`step` -1 or 1, or 0 for the nearest size), within `ZOOMS`. */
export function zoomStep(zoom: number, step: number): number {
    const nearest = ZOOMS.reduce((best, item, index) => (Math.abs(item - zoom) < Math.abs(ZOOMS[best]! - zoom) ? index : best), 0);
    return ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, nearest + step))]!;
}

/** The step a key makes: + (or =, + without Shift) bigger, − smaller; 0 for any other key. */
export function zoomKeyStep(key: string): number {
    if (key === '+' || key === '=') return 1;
    if (key === '-') return -1;
    return 0;
}

/** A screen's text size, read from and saved to `localStorage` under `key`. */
export function useTextSize(key: string): { zoom: Ref<number>; setZoom: (step: number) => void } {
    const zoom = ref(1);
    try {
        zoom.value = zoomStep(Number(localStorage.getItem(key)) || 1, 0);
    } catch {
        // Storage refused (private browsing): the usual size.
    }
    function setZoom(step: number): void {
        zoom.value = zoomStep(zoom.value, step);
        try {
            localStorage.setItem(key, String(zoom.value));
        } catch {
            // The size still applies on this page.
        }
    }
    return { zoom, setZoom };
}
