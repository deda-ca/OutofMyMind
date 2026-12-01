// The machine cards on the Maintenance page (docs/monitor.md): the figures, as text. Plain functions, so they are tested
// without a browser.

/** A memory size from megabytes: `812 MB`, `15.6 GB`. */
export function formatMb(mb: number): string {
    if (!Number.isFinite(mb) || mb < 0) return '—';
    return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(0)} MB`;
}

/** A throughput from megabytes per second, or a dash when there is none yet. */
export function formatRate(mbs: number | null): string {
    if (mbs === null || !Number.isFinite(mbs)) return '—';
    return mbs >= 1024 ? `${(mbs / 1024).toFixed(1)} GB/s` : `${mbs.toFixed(mbs >= 10 ? 0 : 1)} MB/s`;
}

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
