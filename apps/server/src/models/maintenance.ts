import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { LedgerMemoryStats } from '@jarvis/ledger-db';

import type { Config } from '../config.ts';
import { AppError, StatusCode, build, version, type Logger } from '../utility/index.ts';
import { checkStart, detectRunner, restartMode, restartProcess, type RestartMode } from '../utility/restart.ts';
import { diskSpace, hostAddress } from '../utility/backup.ts';
import { groupProcesses, hasProc, readMachineMemory, readProcesses, readProcessMemory, type EngineProcess } from '../utility/memory-stats.ts';
import type { MaintenanceView, MemoryUsageSample, MemoryUsageView, RestartStarted, Size } from '../types/index.ts';
import type { BackupModel } from './backup.ts';
import type { SystemModel } from './system.ts';

/** How long one folder's size may take before it's shown as "at least". */
const SIZE_BUDGET_MS = 1500;

/** How long after answering "Restart server" the restart begins, so the answer reaches the browser first. */
const RESTART_DELAY_MS = 500;

/** How often the memory is sampled for its chart, and how many samples are kept (an hour), in this server's memory only. */
const MEMORY_SAMPLE_MS = 60_000;
const MEMORY_SAMPLES = 60;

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
    /** The engines running under Jarvis, with their process ids (Memory). */
    engines: () => EngineProcess[];
    /** What the database holds in memory, from its index (Memory). */
    database: { memoryStats(): LedgerMemoryStats };
}

/**
 * The admin Maintenance page's data: the backups, the server, the storage and the memory. Read on request; nothing is
 * kept but the memory's samples for its chart, in memory, for an hour.
 */
export class MaintenanceModel {
    private readonly logger: Logger;
    private readonly config: Config;
    private readonly backup: BackupModel;
    private readonly system: SystemModel;
    private readonly restartProcess: (mode: RestartMode) => void;
    private readonly checkStart: () => string | null;
    private readonly engines: () => EngineProcess[];
    private readonly database: { memoryStats(): LedgerMemoryStats };
    /** The restart about to begin, between the answer and the restart itself. */
    private restartTimer: NodeJS.Timeout | null = null;
    /** The memory's samples, oldest first (transient: never in the database). */
    private readonly samples: MemoryUsageSample[] = [];
    private sampleTimer: NodeJS.Timeout | null = null;

    constructor(ctx: MaintenanceContext) {
        this.logger = ctx.logger;
        this.config = ctx.config;
        this.backup = ctx.backup;
        this.system = ctx.system;
        const options = { lockFile: ctx.config.lockFile, logFile: ctx.config.restartLog };
        this.restartProcess = ctx.restart ?? ((mode) => restartProcess(mode, options));
        this.checkStart = ctx.checkStart ?? (() => checkStart());
        this.engines = ctx.engines;
        this.database = ctx.database;
    }

    public start(): void {
        const sample = () => void this.sample().catch((error: unknown) => this.logger.debug({ err: error }, 'The memory could not be sampled.'));
        sample();
        this.sampleTimer = setInterval(sample, MEMORY_SAMPLE_MS);
        this.sampleTimer.unref();
        this.logger.debug('Maintenance model started.');
    }

    public stop(): void {
        if (this.restartTimer) clearTimeout(this.restartTimer);
        this.restartTimer = null;
        if (this.sampleTimer) clearInterval(this.sampleTimer);
        this.sampleTimer = null;
    }

    /**
     * The memory (Maintenance → Memory): the machine's, the server's own, each engine's and Jarvis's other processes'
     * (Linux), and the database's share as an estimate from its index. Before the first sample, this reading is the first.
     */
    public async memory(): Promise<MemoryUsageView> {
        const { machine, processes, usage, jarvisBytes } = await this.readMemory();
        if (this.samples.length === 0) this.keep(machine.usedBytes, jarvisBytes);
        const { collections, ...counts } = this.database.memoryStats();
        return {
            machine,
            server: {
                pid: process.pid,
                rssBytes: usage.rss,
                heapUsedBytes: usage.heapUsed,
                heapTotalBytes: usage.heapTotal,
                externalBytes: usage.external,
                arrayBuffersBytes: usage.arrayBuffers
            },
            processes,
            jarvisBytes,
            database: { fileBytes: (await fileSize(this.config.dbFile)).bytes, ...counts, collections },
            history: this.samples.map((item) => ({ ...item })),
            sampleSeconds: MEMORY_SAMPLE_MS / 1000
        };
    }

    /** Takes one sample for the chart. */
    private async sample(): Promise<void> {
        const { machine, jarvisBytes } = await this.readMemory();
        this.keep(machine.usedBytes, jarvisBytes);
    }

    /** Keeps a sample; the oldest goes past an hour. */
    private keep(machineUsedBytes: number, jarvisBytes: number): void {
        this.samples.push({ at: new Date().toISOString(), machineUsedBytes, jarvisBytes });
        if (this.samples.length > MEMORY_SAMPLES) this.samples.splice(0, this.samples.length - MEMORY_SAMPLES);
    }

    /** The machine's memory, the processes', the server's, and Jarvis's whole: the server's RSS and its processes'. */
    private async readMemory(): Promise<{ machine: MemoryUsageView['machine']; processes: MemoryUsageView['processes']; usage: NodeJS.MemoryUsage; jarvisBytes: number }> {
        const [read, processes] = await Promise.all([readMachineMemory(), this.processMemory()]);
        const usage = process.memoryUsage();
        const jarvisBytes = usage.rss + (processes ?? []).reduce((sum, item) => sum + item.rssBytes, 0);
        return { machine: { ...read, usedBytes: Math.max(0, read.totalBytes - read.availableBytes) }, processes, usage, jarvisBytes };
    }

    /** The engines' and the other children's resident memory, biggest first; null without `/proc`. */
    private async processMemory(): Promise<MemoryUsageView['processes']> {
        if (!hasProc()) return null;
        const groups = groupProcesses(await readProcesses(), process.pid, this.engines());
        const out = await Promise.all(
            groups.map(async (group) => {
                const memory = await Promise.all(group.pids.map(readProcessMemory));
                const sum = (key: 'rssBytes' | 'fileBytes') => memory.reduce((total, item) => total + item[key], 0);
                return { kind: group.kind, id: group.id, name: group.name, count: group.pids.length, rssBytes: sum('rssBytes'), fileBytes: sum('fileBytes') };
            })
        );
        return out.sort((a, b) => (a.kind === b.kind ? b.rssBytes - a.rssBytes : a.kind === 'engine' ? -1 : 1));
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
