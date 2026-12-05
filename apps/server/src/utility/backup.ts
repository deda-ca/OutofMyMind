import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BackupStatusFileSchema, type BackupKeep, type BackupLastRun, type BackupStatusFile } from '../types/index.ts';
import { build, version } from './build.ts';
import { writeZip, type ZipEntry } from './zip.ts';

// The backups (docs/backup.md): the data folder zip, its retention, the due time, and the status file. Standalone:
// nothing here reads the config file or the server, so the command line and the server both use it.

/** A zip's name: `data-<YYYY-MM-DD>.zip`, or `data-<YYYY-MM-DD>-<HHMMSS>.zip` for a manual run (UTC). */
const ARCHIVE_NAME = /^data-(\d{4}-\d{2}-\d{2})(?:-\d{6})?\.zip$/;
/** The status file, beside the zips. */
export const STATUS_FILE = 'status.json';
/** The manifest's place in the zip: what wrote the backup (see `manifest`). */
export const MANIFEST_FILE = 'manifest.json';

export const DAY_MS = 86_400_000;
/** How long after a failed run the next try waits, so a lasting failure isn't retried in a loop. */
export const RETRY_MS = 60 * 60_000;

/** A zip in the backup folder. */
export interface BackupFile {
    name: string;
    /** The UTC date in the name, `YYYY-MM-DD`. */
    date: string;
    bytes: number;
    mtime: Date;
}

/** A run that didn't start because the disk lacks room for the zip. */
export class BackupNoSpaceError extends Error {
    /** The bytes the run needs, and the bytes free. */
    readonly required: number;
    readonly available: number;

    constructor(required: number, available: number) {
        super(`Not enough free space for the backup: ${required} bytes needed, ${available} free.`);
        this.name = 'BackupNoSpaceError';
        this.required = required;
        this.available = available;
    }
}

//////////////// Data folder zip ////////////////

/** The server a backup comes from, as its config and host give it. */
export interface BackupOrigin {
    env: string;
    domain: string;
    /** The host's IPv4 address, or null when it has none. */
    address: string | null;
    port: number;
}

/** What wrote a backup, at the zip's root: the server version and commit, the database's format version, the time, and the server. */
export interface BackupManifest extends BackupOrigin {
    appVersion: string;
    /** The deployed commit, or null when the server runs from a checkout. */
    commit: string | null;
    /** The database's format version, from its first line (`db.ledger`). Null when it has none. */
    dbVersion: number | null;
    /** When the backup was made (ISO). */
    createdAt: string;
}

/** The manifest of a backup holding the database `db`, made at `now` by the given server. */
export function manifest(db: Buffer, now: Date, origin: BackupOrigin): BackupManifest {
    let dbVersion: number | null = null;
    try {
        const end = db.indexOf(0x0a);
        const parsed: unknown = JSON.parse(db.subarray(0, end < 0 ? db.length : end).toString('utf8'));
        const value = (parsed as { version?: unknown } | null)?.version;
        if (typeof value === 'number') dbVersion = value;
    } catch {
        // No first line: the zip still holds the file as it was.
    }
    const { env, domain, address, port } = origin;
    return { appVersion: version, commit: build.commit, dbVersion, createdAt: now.toISOString(), env, domain, address, port };
}

/** The host's first non-internal IPv4 address (the one the server is reached on), or null when it has none. */
export function hostAddress(): string | null {
    for (const list of Object.values(os.networkInterfaces())) {
        for (const item of list ?? []) {
            if (item.family === 'IPv4' && !item.internal) return item.address;
        }
    }
    return null;
}

/** A data folder file for the zip, with its size (for the room check). */
export interface DataFile extends ZipEntry {
    bytes: number;
}

/**
 * The files of the data folder that go in the zip, read once: everything under `dataDir` except the excluded paths
 * (absolute; a folder excludes what's in it), the backup folder, the database (the run reads it on its own, see
 * `runBackup`) with its lock and an unfinished compaction (`db.ledger.lock`, `db.ledger.compact`), and a `manifest.json` at the root (an older backup's, left by a restore: each zip gets its own).
 * Symbolic links and other non-files are left out, and so is a file removed while the folder is read.
 */
export function dataFolderFiles(options: { dataDir: string; backupDir: string; exclude: readonly string[]; dbFile: string }): DataFile[] {
    const { dataDir, backupDir, exclude, dbFile } = options;
    const database = path.resolve(dbFile);
    const oldManifest = path.join(dataDir, MANIFEST_FILE);
    const own = new Set([database, `${database}.lock`, `${database}.compact`, oldManifest]);
    const skipped = (file: string) => own.has(file) || [backupDir, ...exclude].some((item) => file === item || file.startsWith(item + path.sep));

    const files: DataFile[] = [];
    const walk = (folder: string) => {
        let items: fs.Dirent[];
        try {
            items = fs.readdirSync(folder, { withFileTypes: true });
        } catch (error) {
            if (isMissing(error) && folder !== dataDir) return;
            throw error;
        }
        for (const item of items) {
            const file = path.join(folder, item.name);
            if (skipped(file)) continue;
            if (item.isDirectory()) walk(file);
            else if (item.isFile()) {
                let stat: fs.Stats;
                try {
                    stat = fs.statSync(file);
                } catch (error) {
                    if (isMissing(error)) continue;
                    throw error;
                }
                files.push({ name: zipName(dataDir, file), source: file, mtime: stat.mtime, bytes: stat.size });
            }
        }
    };
    walk(dataDir);
    return files;
}

/** A file's name in the zip: its path from the data folder, with forward slashes. */
function zipName(dataDir: string, file: string): string {
    return path.relative(dataDir, file).split(path.sep).join('/');
}

/** Whether an error is a file or folder that isn't there (any more). */
function isMissing(error: unknown): boolean {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

//////////////// Retention ////////////////

/** Whether a `YYYY-MM-DD` date (UTC) is a Sunday. */
function isSunday(date: string): boolean {
    return new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
}

/** The dates each tier keeps, out of the given ones (see `tiersOf`). */
export interface Tiers {
    daily: Set<string>;
    weekly: Set<string>;
    monthly: Set<string>;
}

/**
 * The dates each tier keeps, out of the given ones: the copies of the last `daily` days (counting from the newest
 * copy); the newest `weekly` Sundays; the newest copy of each calendar month within `monthly` months of the newest
 * copy's month. Pure.
 */
export function tiersOf(dates: readonly string[], keep: BackupKeep): Tiers {
    const newestFirst = [...new Set(dates)].sort().reverse();
    // The daily tier is the days within `daily` days of the newest copy: a day with no copy takes no place.
    const dayOf = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
    const newestDay = newestFirst.length > 0 ? dayOf(newestFirst[0]!) : 0;
    const daily = new Set(newestFirst.filter((date) => newestDay - dayOf(date) < keep.daily));
    const weekly = new Set(newestFirst.filter(isSunday).slice(0, keep.weekly));
    // The monthly tier is the calendar months within `monthly` months of the newest copy's month, each with its newest copy.
    const monthOf = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
    const newestMonth = newestFirst.length > 0 ? monthOf(newestFirst[0]!) : 0;
    const monthly = new Set<string>();
    const seen = new Set<number>();
    for (const date of newestFirst) {
        const month = monthOf(date);
        if (newestMonth - month >= keep.monthly || seen.has(month)) continue;
        seen.add(month);
        monthly.add(date);
    }
    return { daily, weekly, monthly };
}

/** The dates to keep, out of the given ones: any date a tier keeps (see `tiersOf`). Pure. */
export function planKeep(dates: readonly string[], keep: BackupKeep): Set<string> {
    const tiers = tiersOf(dates, keep);
    return new Set([...tiers.daily, ...tiers.weekly, ...tiers.monthly]);
}

/** The zips in the backup folder, newest first. Other files are ignored. */
export function listBackups(dir: string): BackupFile[] {
    if (!fs.existsSync(dir)) return [];
    const files: BackupFile[] = [];
    for (const name of fs.readdirSync(dir)) {
        const match = ARCHIVE_NAME.exec(name);
        if (!match) continue;
        const stat = fs.statSync(path.join(dir, name));
        if (!stat.isFile()) continue;
        files.push({ name, date: match[1]!, bytes: stat.size, mtime: stat.mtime });
    }
    // Same date: the newest file first (a manual copy and the scheduled one share a date).
    return files.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.mtime.getTime() - a.mtime.getTime() || (a.name < b.name ? 1 : -1)));
}

/** Deletes the zips no tier keeps. Returns the deleted file names. Other files are left alone. */
export function pruneBackups(dir: string, keep: BackupKeep): string[] {
    const files = listBackups(dir);
    // Every copy of a kept date stays (the scheduled one and any manual ones); a date no tier keeps loses them all.
    const kept = planKeep(
        files.map((file) => file.date),
        keep
    );
    const deleted: string[] = [];
    for (const file of files) {
        if (kept.has(file.date)) continue;
        fs.rmSync(path.join(dir, file.name));
        deleted.push(file.name);
    }
    return deleted;
}

//////////////// Due time ////////////////

/** The UTC date of a time, `YYYY-MM-DD`: the zips' names. */
export function dateOf(date: Date): string {
    return date.toISOString().slice(0, 10);
}

/** A zip's name: `data-<date>.zip`, with `-<HHMMSS>` (UTC) after the date for a manual run. */
export function archiveName(date: Date, manual: boolean): string {
    const time = manual ? `-${date.toISOString().slice(11, 19).replaceAll(':', '')}` : '';
    return `data-${dateOf(date)}${time}.zip`;
}

/** The local time `HH:MM` on the local day of `date`. */
function slotOn(date: Date, time: string): Date {
    const [hour, minute] = time.split(':').map(Number);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
}

/** The same local time, `days` days from `date`. */
function addDays(date: Date, days: number): Date {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
}

/**
 * When the next backup is due. Pure: pass the clock, the last successful run, and the last failed one.
 * - Daily (`interval` of a day): at `time` each day. A run missed while the server was down (the last success is
 *   before the latest due time) is due now. With no success yet, the first due time is the next `time`.
 * - Other intervals: `interval` after the last success, or after start-up when there's none. Overdue is due now.
 * - A failure doesn't count as a run: a due backup stays due, but waits `retryMs` after the last failure, so a lasting
 *   problem is retried hourly, not in a loop. With failures and no success yet, it's due (after that wait).
 * Returns `now` when a run is due.
 */
export function nextRunAt(now: Date, options: { time: string; interval: number; lastRun: Date | null; startedAt: Date; lastFailure?: Date | null; retryMs?: number }): Date {
    const { time, interval, lastRun, startedAt, lastFailure = null, retryMs = RETRY_MS } = options;
    let due: Date;
    if (interval === DAY_MS) {
        const today = slotOn(now, time);
        const latest = today <= now ? today : slotOn(addDays(now, -1), time);
        const upcoming = today > now ? today : slotOn(addDays(now, 1), time);
        // No run yet: the first run is today's time if it hasn't passed (exactly on it counts as due).
        if (lastRun === null) due = today >= now ? today : upcoming;
        else due = lastRun < latest ? now : upcoming;
    } else {
        const at = new Date((lastRun ?? startedAt).getTime() + interval);
        due = at <= now ? now : at;
    }
    if (lastFailure !== null && lastRun === null) due = now;
    if (lastFailure !== null && due.getTime() <= now.getTime()) {
        const retry = new Date(lastFailure.getTime() + retryMs);
        if (retry > now) return retry;
    }
    return due;
}

//////////////// Status and runs ////////////////

/** Reads the status file; a missing, unreadable or invalid one is no status. */
export function readStatus(dir: string): BackupStatusFile {
    try {
        const parsed = BackupStatusFileSchema.safeParse(JSON.parse(fs.readFileSync(path.join(dir, STATUS_FILE), 'utf8')));
        if (parsed.success) return parsed.data;
    } catch {
        // No file yet, or damaged: start again from the zips on disk.
    }
    return { lastRun: null, lastSuccess: null };
}

/** Writes the status file, atomically. */
export function writeStatus(dir: string, status: BackupStatusFile): void {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, STATUS_FILE);
    const partial = `${file}.${process.pid}.partial`;
    fs.writeFileSync(partial, JSON.stringify(status, null, 4) + '\n', { mode: 0o600 });
    fs.renameSync(partial, file);
}

/** When the last successful run was: the status file's, else the newest zip's time, else none. */
export function lastSuccessAt(dir: string): Date | null {
    const { lastSuccess } = readStatus(dir);
    if (lastSuccess) return new Date(lastSuccess);
    const newest = listBackups(dir).at(0);
    return newest ? newest.mtime : null;
}

/** When the last run failed, if the last run did; else null. */
export function lastFailureAt(dir: string): Date | null {
    const { lastRun } = readStatus(dir);
    return lastRun && !lastRun.ok ? new Date(lastRun.at) : null;
}

/** The free (to a non-root user) and total bytes of the disk a folder is on. Throws when the host can't tell. */
export function diskSpace(dir: string): { free: number; total: number } {
    const stat = fs.statfsSync(dir);
    return { free: Number(stat.bavail) * Number(stat.bsize), total: Number(stat.blocks) * Number(stat.bsize) };
}

export interface RunOptions {
    /** The data folder. */
    dataDir: string;
    /** The database file, in the data folder. */
    dbFile: string;
    /** Where the zips go. */
    dir: string;
    keep: BackupKeep;
    /** Absolute paths left out of the zip. */
    exclude: readonly string[];
    /** The server the backup comes from, for the manifest. */
    origin: BackupOrigin;
    now?: Date;
    /** A run a person asked for: its zip's name has the time too, so it never replaces that day's other copies. */
    manual?: boolean;
    /** The free bytes on the disk of a folder. Defaults to the disk's report (tests replace it). */
    freeBytes?: (dir: string) => number;
    /**
     * Writes a consistent copy of the open database to a path where there is no file (`Database.snapshot`): the server's
     * runs. Without it (the command line, the server stopped) the file is read as it is.
     */
    snapshot?: (target: string) => Promise<void>;
}

export interface RunResult {
    /** The zip's path. */
    archive: string;
    deleted: string[];
    bytes: number;
    durationMs: number;
}

/**
 * One backup run: checks there's room, zips the data folder, prunes the old zips, and records the run in the status
 * file, pass or fail. Throws `BackupNoSpaceError` when the disk is short, and the error of whatever else failed; the
 * status file records either.
 *
 * The database goes in the zip as `db.ledger`: with `snapshot`, a consistent copy written by the database itself, in
 * its line of writes, so it is one moment (written beside the zip and removed after). Without it, the file read once,
 * whole: it is only ever appended to (or replaced whole by a compaction, renamed over it), so a read is every change
 * before it and at most an unfinished one at the end, which the next open cuts back (docs/backup.md).
 */
export async function runBackup(options: RunOptions): Promise<RunResult> {
    const started = Date.now();
    const now = options.now ?? new Date();
    try {
        fs.mkdirSync(options.dir, { recursive: true, mode: 0o700 });

        // The data folder is read once: its files' sizes for the room check, then the files themselves for the zip.
        const files = dataFolderFiles({ dataDir: options.dataDir, backupDir: options.dir, exclude: options.exclude, dbFile: options.dbFile });

        // Room: twice the size of what goes in the zip, so a backup never fills the disk to the last byte. A snapshot
        // is no bigger than the file, and it is counted too: it sits beside the zip while the zip is written.
        const dbBytes = fs.statSync(options.dbFile).size;
        const required = 2 * (dbBytes + files.reduce((total, file) => total + file.bytes, 0)) + (options.snapshot ? dbBytes : 0);
        const available = (options.freeBytes ?? ((dir: string) => diskSpace(dir).free))(options.dir);
        if (available < required) throw new BackupNoSpaceError(required, available);

        const archive = path.join(options.dir, archiveName(now, options.manual === true));
        // Written beside the final name, then renamed: an interrupted backup never replaces a good one. The process ID
        // keeps two runs (the server's and a command line one) from writing the same partial file.
        const partial = `${archive}.${process.pid}.partial`;
        const copy = `${archive}.${process.pid}.ledger`;
        try {
            let db: Buffer;
            if (options.snapshot) {
                fs.rmSync(copy, { force: true }); // a crashed run's, if any: a snapshot is written only where there is no file
                await options.snapshot(copy);
                db = fs.readFileSync(copy);
            } else db = fs.readFileSync(options.dbFile);
            const entries: ZipEntry[] = [
                ...files.map(({ name, source, mtime }) => ({ name, source, mtime })),
                { name: zipName(options.dataDir, path.resolve(options.dbFile)), source: db, mtime: now }
            ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            const manifestEntry = { name: MANIFEST_FILE, source: Buffer.from(JSON.stringify(manifest(db, now, options.origin), null, 4) + '\n'), mtime: now };
            // A file removed since the folder was read is left out, not a failed backup.
            writeZip(partial, [manifestEntry, ...entries], { skipMissing: true });
            fs.renameSync(partial, archive);
        } finally {
            // The partial zip is left only when the zip failed; the snapshot is never kept.
            fs.rmSync(partial, { force: true });
            fs.rmSync(copy, { force: true });
        }
        const deleted = pruneBackups(options.dir, options.keep);
        const bytes = fs.statSync(archive).size;
        const result: RunResult = { archive, deleted, bytes, durationMs: Date.now() - started };
        recordRun(options.dir, { at: new Date().toISOString(), ok: true, durationMs: result.durationMs, archive: path.basename(archive), deleted, bytes });
        return result;
    } catch (error) {
        recordRun(options.dir, { at: new Date().toISOString(), ok: false, durationMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
        throw error;
    }
}

/**
 * Keeps the last run in the status file, and the last success (carried over from the file when this run failed). A
 * status that can't be written is not a failed backup. The server keeps the times in memory too, so its schedule
 * doesn't depend on this file being writable.
 */
function recordRun(dir: string, lastRun: BackupLastRun): void {
    try {
        const lastSuccess = lastRun.ok ? lastRun.at : readStatus(dir).lastSuccess;
        writeStatus(dir, { lastRun, lastSuccess });
    } catch {
        // The zip is already written (or failed, and the error goes to the caller). Nothing more to do here.
    }
}
