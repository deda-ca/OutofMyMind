import type { MemoryUsageCollection, MemoryUsageSample, MemoryUsageView } from '@jarvis/api';

// Maintenance → Memory (docs/backup.md, Memory): the figures, as rows and lines. Plain functions, so they are tested
// without a browser.

/** Decoded records take about this many times their JSON in the file (measured on Node 26: 2.4 for small records). */
export const DECODED_LOW = 2;
export const DECODED_HIGH = 3;

/** A row of the breakdown: the server (named by the screen), an engine, or Jarvis's other processes of one name. */
export interface MemoryRow {
    kind: 'server' | 'engine' | 'other';
    name: string;
    /** How many processes it is (1 for the server). */
    count: number;
    rssBytes: number;
    /** The part that is files mapped in (a model loaded with mmap); null for the server, which doesn't say. */
    fileBytes: number | null;
}

/** The breakdown, biggest first, the server among them: what `jarvisBytes` adds up. */
export function memoryRows(view: MemoryUsageView): MemoryRow[] {
    const rows: MemoryRow[] = [{ kind: 'server', name: '', count: 1, rssBytes: view.server.rssBytes, fileBytes: null }];
    for (const item of view.processes ?? []) rows.push({ kind: item.kind, name: item.name, count: item.count, rssBytes: item.rssBytes, fileBytes: item.fileBytes });
    return rows.sort((a, b) => b.rssBytes - a.rssBytes);
}

/** The database's held records, every collection: how many, and their size in the file. */
export function heldTotals(collections: MemoryUsageCollection[]): { held: number; bodyBytes: number } {
    return collections.reduce((total, item) => ({ held: total.held + item.held, bodyBytes: total.bodyBytes + item.heldBodyBytes }), { held: 0, bodyBytes: 0 });
}

/**
 * The database's share of the server's memory, estimated: the index, and the held records decoded at 2 to 3 times their
 * size in the file. A range, since the decoded size depends on the records' shape.
 */
export function databaseEstimate(database: MemoryUsageView['database']): { low: number; high: number } {
    const { bodyBytes } = heldTotals(database.collections);
    return { low: database.indexBytes + bodyBytes * DECODED_LOW, high: database.indexBytes + bodyBytes * DECODED_HIGH };
}

/** The collections worth listing: those with records, the most held first, then the most records. */
export function collectionRows(collections: MemoryUsageCollection[]): MemoryUsageCollection[] {
    return collections.filter((item) => item.records > 0).sort((a, b) => b.heldBodyBytes - a.heldBodyBytes || b.records - a.records || a.name.localeCompare(b.name));
}

/**
 * A line for the chart: the points of an SVG polyline, `width` by `height`, from 0 at the bottom to `max` at the top,
 * oldest at the left, spread evenly. Empty with fewer than two samples.
 */
export function sparkline(values: number[], max: number, width: number, height: number): string {
    if (values.length < 2 || !(max > 0)) return '';
    const step = width / (values.length - 1);
    const y = (value: number) => height - (Math.max(0, Math.min(value, max)) / max) * height;
    return values.map((value, i) => `${round(i * step)},${round(y(value))}`).join(' ');
}

const round = (value: number) => Math.round(value * 10) / 10;

/** The chart's two lines on the same scale (the machine's total): the machine's memory in use, and Jarvis's. */
export function memoryLines(history: MemoryUsageSample[], totalBytes: number, width: number, height: number): { machine: string; jarvis: string } {
    return {
        machine: sparkline(
            history.map((item) => item.machineUsedBytes),
            totalBytes,
            width,
            height
        ),
        jarvis: sparkline(
            history.map((item) => item.jarvisBytes),
            totalBytes,
            width,
            height
        )
    };
}

/** How long the samples span, in whole minutes (0 with fewer than two). */
export function historyMinutes(history: MemoryUsageSample[]): number {
    if (history.length < 2) return 0;
    return Math.round((Date.parse(history.at(-1)!.at) - Date.parse(history[0]!.at)) / 60_000);
}
