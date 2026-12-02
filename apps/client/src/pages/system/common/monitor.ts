// The mini monitor in the side menu (docs/monitor.md): the figures, as text. Plain functions, so they are tested
// without a browser.

/** Used as a whole percent of the total, 0 to 100; 0 when there is no total. */
export function percentOf(used: number, total: number): number {
    if (!(total > 0) || !Number.isFinite(used)) return 0;
    return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
}

/** The Bootstrap theme of a bar by how full it is: calm under 50, warm to 80, hot above. */
export function loadTheme(percent: number): 'success' | 'warning' | 'danger' {
    if (percent > 80) return 'danger';
    return percent >= 50 ? 'warning' : 'success';
}

/** The PCIe link as `PCIe 4.0 x16`; null when the card reports neither the generation nor the width. */
export function formatPcie(gen: number | null, width: number | null): string | null {
    if (gen === null && width === null) return null;
    const parts = [gen !== null ? `PCIe ${gen}.0` : 'PCIe', width !== null ? `x${width}` : ''];
    return parts.filter(Boolean).join(' ');
}

/** The temperature (°C) above which a card's reading is shown as a warning. */
export const HOT_C = 80;

/** How much of the monitor shows: everything, a shorter list, or only a docked icon. */
export type MonitorMode = 'full' | 'mini' | 'docked';

/** The state a double click goes to: full, then mini, then docked, then full again. */
export function nextMonitorMode(mode: MonitorMode): MonitorMode {
    return mode === 'full' ? 'mini' : mode === 'mini' ? 'docked' : 'full';
}

const MODE_KEY = 'jarvis.monitor.mode';

/** The remembered state in this browser; `full` when there is none or storage is refused. */
export function readMonitorMode(): MonitorMode {
    try {
        const saved = localStorage.getItem(MODE_KEY);
        return saved === 'mini' || saved === 'docked' ? saved : 'full';
    } catch {
        return 'full';
    }
}

export function writeMonitorMode(mode: MonitorMode): void {
    try {
        localStorage.setItem(MODE_KEY, mode);
    } catch {
        // The choice still holds until reload.
    }
}
