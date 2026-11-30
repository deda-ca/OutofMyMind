import type { BackupLastRun, BackupView, Size } from '@jarvis/api';

// The Maintenance page's logic (docs/backup.md, Maintenance page): how sizes, times and the last run read. Pure, so it's
// tested without the page.

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** A byte count for people: `812 B`, `4.2 KB`, `1.3 GB`. */
export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < UNITS.length - 1) {
        value /= 1024;
        unit++;
    }
    return unit === 0 ? `${Math.round(value)} ${UNITS[unit]}` : `${value.toFixed(1)} ${UNITS[unit]}`;
}

/** A size as text, and whether the count ran out of time (shown as "at least"). */
export function sizeText(size: Size | null): { text: string; partial: boolean } {
    if (size == null) return { text: '—', partial: false };
    return { text: formatBytes(size.bytes), partial: !size.complete };
}

/** The share of the disk in use, 0 to 100, for the bar. */
export function diskUsedPercent(disk: { free: number; total: number } | null): number | null {
    if (disk == null || disk.total <= 0) return null;
    return Math.min(100, Math.max(0, Math.round(((disk.total - disk.free) / disk.total) * 100)));
}

/** The uptime in days, hours and minutes. */
export function uptimeParts(seconds: number): { days: number; hours: number; minutes: number } {
    const total = Math.max(0, Math.floor(seconds));
    return { days: Math.floor(total / 86_400), hours: Math.floor((total % 86_400) / 3600), minutes: Math.floor((total % 3600) / 60) };
}

/** The Backups card's state. While one runs, that's the state; a failed last run stays failed until a later one works. */
export type BackupState = 'off' | 'running' | 'never' | 'ok' | 'failed';

export function backupState(view: Pick<BackupView, 'enabled' | 'running' | 'lastRun'>): BackupState {
    if (view.running) return 'running';
    if (!view.enabled && view.lastRun === null) return 'off';
    if (view.lastRun === null) return 'never';
    return view.lastRun.ok ? 'ok' : 'failed';
}

/** The last run's error, when it failed (empty when it gave none); else null. */
export function lastError(lastRun: BackupLastRun | null): string | null {
    return lastRun && !lastRun.ok ? (lastRun.error ?? '') : null;
}

/** The copies' date range as text: `2026-11-01 → 2026-11-19`, or one date. Null when there are none. */
export function dateRange(oldest: string | null, newest: string | null): string | null {
    if (oldest == null || newest == null) return null;
    return oldest === newest ? oldest : `${oldest} → ${newest}`;
}

/** A time as the page shows it, `2026-11-30 03:30:00` in local time; a dash for none. */
export function formatWhen(value: string | null | undefined): string {
    if (value == null || value === '') return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const pad = (part: number) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
