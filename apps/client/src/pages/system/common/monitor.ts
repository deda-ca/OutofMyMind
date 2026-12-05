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

const GIB = 1024 ** 3;

/**
 * Used out of the total, short enough for the menu's bars: `9.6/24G`, `410G/1.8T`. Both in the total's unit (G, or T from
 * 1 TiB), but the used part in G when the total is in T and the used is under 1 TiB. Under 10 with one decimal, else whole.
 */
export function formatUsage(usedBytes: number, totalBytes: number): string {
    if (!(totalBytes > 0) || !Number.isFinite(usedBytes)) return '–';
    const amount = (bytes: number, unit: number): string => {
        const value = Math.max(0, bytes) / unit;
        return value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value));
    };
    if (totalBytes < 1024 * GIB) return `${amount(usedBytes, GIB)}/${amount(totalBytes, GIB)}G`;
    const used = usedBytes < 1024 * GIB ? `${amount(usedBytes, GIB)}G` : amount(usedBytes, 1024 * GIB);
    return `${used}/${amount(totalBytes, 1024 * GIB)}T`;
}

/** Used out of the total in full, for the tooltip: `11.24G / 15.99G`, in the same units as `formatUsage`, two decimals. */
export function formatUsageExact(usedBytes: number, totalBytes: number): string {
    if (!(totalBytes > 0) || !Number.isFinite(usedBytes)) return '–';
    const T = 1024 * GIB;
    const amount = (bytes: number): string => (Math.max(0, bytes) < T ? `${(Math.max(0, bytes) / GIB).toFixed(2)}G` : `${(bytes / T).toFixed(2)}T`);
    return `${amount(usedBytes)} / ${amount(totalBytes)}`;
}

/** The width, in `ch`, of the menu's figure column: the longest figure shown, so the bars end together and close to it. */
export function figureWidth(figures: string[]): string {
    return `${Math.max(3, ...figures.map((figure) => figure.length))}ch`;
}

/** The temperature (°C) above which a card's reading is shown as a warning. */
export const HOT_C = 80;

/** How much of the monitor shows: everything, a shorter list, one small gauge per card and the CPU, or all of them as rings of one gauge. */
export type MonitorMode = 'full' | 'mini' | 'gauges' | 'rings';

const MODES: MonitorMode[] = ['full', 'mini', 'gauges', 'rings'];

/** The state a double click goes to: full, mini, gauges, rings, then full again. */
export function nextMonitorMode(mode: MonitorMode): MonitorMode {
    return MODES[(MODES.indexOf(mode) + 1) % MODES.length];
}

const MODE_KEY = 'jarvis.monitor.mode';

/** The remembered state in this browser; `full` when there is none or storage is refused. `docked`, the old icon, is now the gauges. */
export function readMonitorMode(): MonitorMode {
    try {
        const saved = localStorage.getItem(MODE_KEY);
        if (saved === 'docked') return 'gauges';
        return MODES.find((mode) => mode === saved) ?? 'full';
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

/** One gauge: a short label under it (NV0, AMD, CPU), the full name for the tooltip, and the load (null: not reported). */
export interface MonitorGauge {
    key: string;
    label: string;
    name: string;
    percent: number | null;
}

/**
 * The gauges, the cards first (as the panel lists them), then the CPU: utilization only, no memory or disk. An NVIDIA
 * card is `NV<n>`; an AMD card is `AMD`, or `AMD<n>` when there are several.
 */
export function monitorGauges(
    gpus: readonly { id: string; vendor: 'nvidia' | 'amd'; index: number; name: string; utilizationPct: number | null }[],
    cpuPercent: number,
    cpuName: string
): MonitorGauge[] {
    const amds = gpus.filter((gpu) => gpu.vendor === 'amd').length;
    const cards = gpus.map((gpu) => ({
        key: gpu.id,
        label: gpu.vendor === 'nvidia' ? `NV${gpu.index}` : amds > 1 ? `AMD${gpu.index}` : 'AMD',
        name: gpu.name,
        percent: gpu.utilizationPct === null ? null : Math.max(0, Math.min(100, Math.round(gpu.utilizationPct)))
    }));
    return [...cards, { key: 'cpu', label: 'CPU', name: cpuName, percent: Math.max(0, Math.min(100, Math.round(cpuPercent))) }];
}
