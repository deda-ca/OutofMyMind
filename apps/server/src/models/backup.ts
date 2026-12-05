import path from 'node:path';

import type { Config } from '../config.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { BackupNoSpaceError, lastFailureAt, lastSuccessAt, listBackups, nextRunAt, readStatus, runBackup, tiersOf, type BackupFile, type BackupOrigin, type RunResult } from '../utility/backup.ts';
import type { BackupCopies, BackupKeep, BackupRun, BackupView } from '../types/index.ts';

/** The longest the scheduler sleeps before it checks the clock again. Keeps it right after a clock change. */
const CHECK_EVERY_MS = 60 * 60_000;

/** What the backup model receives. */
export interface BackupContext {
    /** The backup section of the configuration. */
    config: Config['backup'];
    /** The data folder and the database file in it. */
    dataDir: string;
    dbFile: string;
    /** The server the backups come from, for each zip's manifest. */
    origin: BackupOrigin;
    logger: Logger;
    /** The clock. Tests replace it. */
    now?: () => Date;
    /** The free bytes on a folder's disk. Tests replace it. */
    freeBytes?: (dir: string) => number;
    /** Run before each backup: the plugins write what should be in it (the browser's sign-ins). */
    beforeRun?: () => Promise<void>;
    /** Writes a consistent copy of the database for the zip (`Database.snapshot`); without it the file is read as it is. */
    snapshot?: (target: string) => Promise<void>;
}

/** The zips on disk, summed up for the Maintenance page. */
function summarize(files: readonly BackupFile[], keep: BackupKeep): BackupCopies {
    const tiers = tiersOf(
        files.map((file) => file.date),
        keep
    );
    return {
        count: files.length,
        bytes: files.reduce((total, file) => total + file.bytes, 0),
        oldest: files.at(-1)?.date ?? null,
        newest: files.at(0)?.date ?? null,
        tiers: { daily: tiers.daily.size, weekly: tiers.weekly.size, monthly: tiers.monthly.size }
    };
}

/**
 * The server's own backups (docs/backup.md): a due check on a timer, one run at a time, the status file, and "Back up
 * now". Runs the standalone core (`utility/backup.ts`).
 */
export class BackupModel {
    private readonly config: Config['backup'];
    private readonly dataDir: string;
    private readonly dbFile: string;
    private readonly origin: BackupOrigin;
    private readonly logger: Logger;
    private readonly clock: () => Date;
    private readonly freeBytes?: (dir: string) => number;
    private readonly beforeRun?: () => Promise<void>;
    private readonly snapshot?: (target: string) => Promise<void>;
    private startedAt: Date;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private stopped = true;
    /** The run in progress, if any. Set before the run's first wait, so two can't overlap. */
    private current: Promise<unknown> | null = null;
    /**
     * This process's last success and failure. Kept here as well as in the status file, so the schedule moves on even
     * when the file can't be written (a full or read-only disk).
     */
    private lastSuccess: Date | null = null;
    private lastFailure: Date | null;

    constructor(ctx: BackupContext) {
        this.config = ctx.config;
        this.dataDir = ctx.dataDir;
        this.dbFile = ctx.dbFile;
        this.origin = ctx.origin;
        this.logger = ctx.logger;
        this.clock = ctx.now ?? (() => new Date());
        this.freeBytes = ctx.freeBytes;
        this.beforeRun = ctx.beforeRun;
        if (ctx.snapshot) this.snapshot = ctx.snapshot;
        this.startedAt = this.clock();
        this.lastFailure = lastFailureAt(this.config.dir);
    }

    /** Starts the schedule. With `backup.enabled` off, nothing is scheduled; "Back up now" still works. */
    public start(): void {
        if (!this.config.enabled) {
            this.logger.info('Backups are off (backup.enabled is false): none are scheduled.');
            return;
        }
        this.stopped = false;
        this.startedAt = this.clock();
        this.logger.info({ interval: this.config.interval, time: this.config.time, dir: this.config.dir, nextRun: this.nextRun().toISOString() }, 'Backups are scheduled.');
        this.arm();
    }

    /** Stops the schedule, and waits for a run in progress to finish. */
    public async stop(): Promise<void> {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        await this.current?.catch(() => undefined);
    }

    /** Runs a backup now. Refused while one runs (409), and when the disk lacks the room (507). */
    public async runNow(): Promise<BackupRun> {
        if (this.current) throw new AppError(StatusCode.Conflict, 'api.backup.running');
        try {
            const result = await this.execute('manual');
            return { archive: path.basename(result.archive), deleted: result.deleted, bytes: result.bytes, durationMs: result.durationMs };
        } catch (error) {
            if (error instanceof BackupNoSpaceError) throw new AppError(StatusCode.InsufficientStorage, 'api.backup.noSpace');
            throw error;
        }
    }

    /** The state for the Maintenance page: the last run, the next one, and the zips on disk. */
    public view(): BackupView {
        return {
            enabled: this.config.enabled,
            running: this.current !== null,
            nextRun: this.config.enabled ? this.nextRun().toISOString() : null,
            lastRun: readStatus(this.config.dir).lastRun,
            dir: this.config.dir,
            keep: { ...this.config.keep },
            copies: summarize(listBackups(this.config.dir), this.config.keep)
        };
    }

    /**
     * When the next run is due: from the last success (this process's, or the status file's when later, e.g. a run
     * from the command line), and an hour after the last failure at the soonest.
     */
    private nextRun(): Date {
        const fromFile = lastSuccessAt(this.config.dir);
        const lastRun = this.lastSuccess && (!fromFile || this.lastSuccess > fromFile) ? this.lastSuccess : fromFile;
        return nextRunAt(this.clock(), { time: this.config.time, interval: this.config.interval, lastRun, startedAt: this.startedAt, lastFailure: this.lastFailure });
    }

    /** Sleeps until the next run is due (checking at least hourly), then runs it if it is. */
    private arm(): void {
        if (this.stopped) return;
        const delay = Math.max(1000, Math.min(this.nextRun().getTime() - this.clock().getTime(), CHECK_EVERY_MS));
        this.timer = setTimeout(() => void this.tick(), delay);
    }

    /** One check: a due run goes first (unless one is running), then the next check is armed. */
    private async tick(): Promise<void> {
        this.timer = null;
        if (this.stopped) return;
        if (!this.current && this.nextRun().getTime() <= this.clock().getTime()) {
            // Logged by `execute`; the schedule retries in an hour.
            await this.execute('schedule').catch(() => undefined);
        }
        this.arm();
    }

    /** One run, logged. A failure is logged as an error and rethrown, so the caller can answer with it. */
    private execute(trigger: 'schedule' | 'manual'): Promise<RunResult> {
        // The plugins write what should be in the zip first (the browser's sign-ins); that failing doesn't stop the backup.
        const ready = this.beforeRun ? this.beforeRun().catch((error: unknown) => this.logger.warn({ err: error }, 'Getting ready for the backup failed; backing up anyway.')) : Promise.resolve();
        const run = ready
            .then(() =>
                runBackup({
                    dataDir: this.dataDir,
                    dbFile: this.dbFile,
                    dir: this.config.dir,
                    keep: this.config.keep,
                    exclude: this.config.exclude,
                    origin: this.origin,
                    now: this.clock(),
                    manual: trigger === 'manual',
                    freeBytes: this.freeBytes,
                    ...(this.snapshot ? { snapshot: this.snapshot } : {})
                })
            )
            .then(
                (result) => {
                    const recovered = this.lastFailure !== null;
                    this.lastSuccess = this.clock();
                    this.lastFailure = null;
                    this.logger.info(
                        { trigger, archive: path.basename(result.archive), deleted: result.deleted, bytes: result.bytes, durationMs: result.durationMs },
                        recovered ? 'Backup finished; backups are working again.' : 'Backup finished.'
                    );
                    return result;
                },
                (error: unknown) => {
                    this.lastFailure = this.clock();
                    this.logger.error({ trigger, err: error }, 'Backup failed.');
                    throw error;
                }
            );
        this.current = run;
        return run.finally(() => {
            if (this.current === run) this.current = null;
        });
    }
}
