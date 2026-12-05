/** The previews switch, remembered in this browser (docs/ledger-viewer.md, Records): off by default. */
const PREVIEWS_KEY = 'ledgerViewer.previews';

export function readPreviews(): boolean {
    try {
        return globalThis.localStorage?.getItem(PREVIEWS_KEY) === '1';
    } catch {
        return false;
    }
}

export function writePreviews(on: boolean): void {
    try {
        globalThis.localStorage?.setItem(PREVIEWS_KEY, on ? '1' : '0');
    } catch {
        // Private browsing can refuse storage: the switch still holds for this page.
    }
}
