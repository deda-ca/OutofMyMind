import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

import type { Config } from '../config.ts';
import { build, version, type Logger } from '../utility/index.ts';
import { diskSpace, hostAddress } from '../utility/backup.ts';
import type { MaintenanceView, Size } from '../types/index.ts';
import type { BackupModel } from './backup.ts';
import type { SystemModel } from './system.ts';

/** How long one folder's size may take before it's shown as "at least". */
const SIZE_BUDGET_MS = 1500;

/** What the maintenance model receives. */
export interface MaintenanceContext {
    logger: Logger;
    config: Config;
    backup: BackupModel;
    system: SystemModel;
}

/** The admin Maintenance page's data: the backups, the server, and the storage. Read on request; nothing is kept. */
export class MaintenanceModel {
    private readonly logger: Logger;
    private readonly config: Config;
    private readonly backup: BackupModel;
    private readonly system: SystemModel;

    constructor(ctx: MaintenanceContext) {
        this.logger = ctx.logger;
        this.config = ctx.config;
        this.backup = ctx.backup;
        this.system = ctx.system;
    }

    public start(): void {
        this.logger.debug('Maintenance model started.');
    }

    public stop(): void {}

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
                logLevel: config.log.level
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
