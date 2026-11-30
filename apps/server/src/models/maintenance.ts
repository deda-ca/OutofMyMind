import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

import type { Config } from '../config.ts';
import { AppError, StatusCode, build, version, type Logger } from '../utility/index.ts';
import { checkStart, detectRunner, restartMode, restartProcess, type RestartMode } from '../utility/restart.ts';
import { diskSpace, hostAddress } from '../utility/backup.ts';
import type { MaintenanceView, RestartStarted, Size } from '../types/index.ts';
import type { BackupModel } from './backup.ts';
import type { SystemModel } from './system.ts';

/** How long one folder's size may take before it's shown as "at least". */
const SIZE_BUDGET_MS = 1500;

/** How long after answering "Restart server" the restart begins, so the answer reaches the browser first. */
const RESTART_DELAY_MS = 500;

/** What the maintenance model receives. */
export interface MaintenanceContext {
    logger: Logger;
    config: Config;
    backup: BackupModel;
    system: SystemModel;
    /** Restarts the process (docs/restart.md). Tests replace it. */
    restart?: (mode: RestartMode) => void;
    /** Whether the server would start again: the error it would fail with, or null. Tests replace it. */
    checkStart?: () => string | null;
}

/** The admin Maintenance page's data: the backups, the server, and the storage. Read on request; nothing is kept. */
export class MaintenanceModel {
    private readonly logger: Logger;
    private readonly config: Config;
    private readonly backup: BackupModel;
    private readonly system: SystemModel;
    private readonly restartProcess: (mode: RestartMode) => void;
    private readonly checkStart: () => string | null;
    /** The restart about to begin, between the answer and the restart itself. */
    private restartTimer: NodeJS.Timeout | null = null;

    constructor(ctx: MaintenanceContext) {
        this.logger = ctx.logger;
        this.config = ctx.config;
        this.backup = ctx.backup;
        this.system = ctx.system;
        const options = { lockFile: path.join(ctx.config.dataDir, 'server.lock'), logFile: path.join(ctx.config.dataDir, 'logs', 'restart.log') };
        this.restartProcess = ctx.restart ?? ((mode) => restartProcess(mode, options));
        this.checkStart = ctx.checkStart ?? (() => checkStart());
    }

    public start(): void {
        this.logger.debug('Maintenance model started.');
    }

    public stop(): void {
        if (this.restartTimer) clearTimeout(this.restartTimer);
        this.restartTimer = null;
    }

    /**
     * "Restart server" (docs/restart.md). First checks that the server would start again, with .env and the config file
     * as they are now: if not, nothing happens (`422 api.maintenance.wouldNotStart`, with the error). Then, a moment after
     * answering, restarts the process in the mode the `restart` setting picks. A second call while one is under way is
     * `409 api.maintenance.restarting`.
     */
    public restart(): RestartStarted {
        if (this.restartTimer) throw new AppError(StatusCode.Conflict, 'api.maintenance.restarting');
        const problem = this.checkStart();
        if (problem !== null) {
            this.logger.warn({ error: problem }, 'Not restarting: the server would not start with the config file as it is.');
            throw new AppError(StatusCode.UnprocessableEntity, 'api.maintenance.wouldNotStart', { params: { error: problem } });
        }
        const mode = restartMode(this.config.restart);
        const runner = detectRunner();
        this.logger.warn({ mode, runner }, 'Restarting the server (Admin → Maintenance).');
        this.restartTimer = setTimeout(() => {
            try {
                this.restartProcess(mode);
            } catch (error) {
                this.restartTimer = null;
                this.logger.error({ err: error }, 'The restart failed; the server keeps running.');
            }
        }, RESTART_DELAY_MS);
        return { mode, runner, startedAt: this.system.info().startedAt };
    }

    /** The page's data. Sizes are counted now, within a time budget each. */
    public async get(): Promise<MaintenanceView> {
        const { config } = this;
        const logFolder = config.log.file ? path.dirname(config.log.file) : null;
        const [dataDir, database, logs, backups, npm] = await Promise.all([
            sizeOf(config.dataDir),
            fileSize(config.dbFile),
            logFolder ? sizeOf(logFolder) : Promise.resolve(null),
            sizeOf(config.backup.dir),
            npmVersion()
        ]);
        const { startedAt, uptimeSeconds } = this.system.info();
        return {
            backup: this.backup.view(),
            server: {
                version,
                repoVersion: build.repoVersion,
                commit: build.commit,
                builtAt: build.builtAt,
                startedAt,
                uptimeSeconds,
                node: process.versions.node,
                npm,
                env: config.env,
                domain: config.domain,
                address: hostAddress(),
                port: config.port,
                logLevel: config.log.level,
                restart: { mode: restartMode(config.restart), runner: detectRunner() }
            },
            storage: { disk: diskOf(config.dataDir), dataDir, database, logs, backups }
        };
    }
}

/** Totals a folder's files, stopping at the time budget. Async, so the server keeps answering while it counts. */
export async function sizeOf(folder: string, budgetMs = SIZE_BUDGET_MS): Promise<Size> {
    const deadline = Date.now() + budgetMs;
    let bytes = 0;
    let complete = true;
    const walk = async (current: string): Promise<void> => {
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(current, { withFileTypes: true });
        } catch {
            // Missing, or not readable: counts as nothing.
            return;
        }
        for (const entry of entries) {
            if (Date.now() > deadline) {
                complete = false;
                return;
            }
            const file = path.join(current, entry.name);
            if (entry.isDirectory()) await walk(file);
            else if (entry.isFile()) {
                try {
                    bytes += (await fs.promises.stat(file)).size;
                } catch {
                    // Removed while counting: not counted.
                }
            }
        }
    };
    await walk(folder);
    return { bytes, complete };
}

/** A single file's size; a missing one is 0. */
async function fileSize(file: string): Promise<Size> {
    try {
        return { bytes: (await fs.promises.stat(file)).size, complete: true };
    } catch {
        return { bytes: 0, complete: true };
    }
}

/** The free and total bytes of the disk a folder is on, or null when the host doesn't report it. */
function diskOf(folder: string): { free: number; total: number } | null {
    try {
        return diskSpace(folder);
    } catch {
        return null;
    }
}

/** npm's version, asked once of the npm beside the running node (null when it can't be run). */
let npm: Promise<string | null> | undefined;
function npmVersion(): Promise<string | null> {
    npm ??= new Promise((resolve) => {
        const bin = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
        execFile(bin, ['--version'], { timeout: 5000, shell: process.platform === 'win32' }, (error, stdout) => resolve(error ? null : stdout.trim() || null));
    });
    return npm;
}
