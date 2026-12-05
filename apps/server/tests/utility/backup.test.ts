import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    BackupNoSpaceError,
    DAY_MS,
    RETRY_MS,
    archiveName,
    dataFolderFiles,
    lastFailureAt,
    lastSuccessAt,
    listBackups,
    nextRunAt,
    planKeep,
    pruneBackups,
    readStatus,
    runBackup,
    tiersOf,
    writeStatus,
    type RunOptions
} from '../../src/utility/backup.ts';
import { Database } from '../../src/db/index.ts';
import { createLogger } from '../../src/utility/index.ts';

const KEEP = { daily: 14, weekly: 8, monthly: 12 };
const ORIGIN = { env: 'test', domain: 'localhost', address: '10.0.0.5', port: 6080 };

let tmp: string;
let dataDir: string;
let backupDir: string;

beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-backup-'));
    dataDir = path.join(tmp, 'data');
    backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(path.join(dataDir, 'tls'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'logs'));
    fs.writeFileSync(path.join(dataDir, 'config.jsonc'), '{}\n');
    fs.writeFileSync(path.join(dataDir, '.env'), 'SECRET=1\n');
    fs.writeFileSync(path.join(dataDir, '.key-encryption.key'), 'k'.repeat(44));
    fs.writeFileSync(path.join(dataDir, 'tls', 'server-key.pem'), 'key');
    fs.writeFileSync(path.join(dataDir, 'db.ledger'), '{"format":"ledger-db","version":2,"base":1764000000,"k":"00000000"}\n');
    fs.writeFileSync(path.join(dataDir, 'db.ledger.lock'), '1234\n');
    fs.writeFileSync(path.join(dataDir, 'logs', 'jarvis.log'), 'a log line\n');
    fs.writeFileSync(path.join(dataDir, 'server.lock'), '{}');
    fs.writeFileSync(path.join(dataDir, '.admin-password'), 'secret');
});

afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
});

const exclude = () => ['logs', 'backups', 'server.lock', '.admin-password', 'db.ledger.lock'].map((item) => path.join(dataDir, item));

function options(overrides: Partial<RunOptions> = {}): RunOptions {
    return { dataDir, dbFile: path.join(dataDir, 'db.ledger'), dir: backupDir, keep: KEEP, exclude: exclude(), origin: ORIGIN, freeBytes: () => Number.MAX_SAFE_INTEGER, ...overrides };
}

/** The names in a zip, read back with the system's unzip. */
function zipNames(file: string): string[] {
    return execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split('\n').sort();
}

/** One file of a zip. */
function zipFile(file: string, name: string): string {
    return execFileSync('unzip', ['-p', file, name], { encoding: 'utf8' });
}

/** Touches a zip named for `date` in the backup folder. */
function zipOn(date: string, suffix = ''): void {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, `data-${date}${suffix}.zip`), 'zip');
}

/** The dates from `from`, going back one day at a time, `count` of them. */
function daysBack(from: string, count: number): string[] {
    const start = Date.parse(`${from}T00:00:00Z`);
    return Array.from({ length: count }, (_, index) => new Date(start - index * DAY_MS).toISOString().slice(0, 10));
}

describe('tiers', () => {
    it('keeps the last days, counting from the newest copy', () => {
        const dates = daysBack('2026-11-30', 20);
        const { daily } = tiersOf(dates, { daily: 14, weekly: 1, monthly: 1 });
        expect(daily.size).toBe(14);
        expect(daily.has('2026-11-17')).toBe(true);
        expect(daily.has('2026-11-16')).toBe(false);
    });

    it('a day with no copy takes no place', () => {
        const { daily } = tiersOf(['2026-11-30', '2026-11-20'], { daily: 5, weekly: 1, monthly: 1 });
        expect([...daily]).toEqual(['2026-11-30']);
    });

    it('keeps the newest Sundays', () => {
        const dates = daysBack('2026-11-30', 60);
        const { weekly } = tiersOf(dates, { daily: 1, weekly: 3, monthly: 1 });
        // 2026-11-29 is a Sunday.
        expect([...weekly]).toEqual(['2026-11-29', '2026-11-22', '2026-11-15']);
    });

    it('keeps the newest copy of each month within the window', () => {
        const { monthly } = tiersOf(['2026-11-30', '2026-11-01', '2026-10-15', '2026-10-02', '2026-08-31', '2025-11-30'], { daily: 1, weekly: 1, monthly: 4 });
        expect([...monthly]).toEqual(['2026-11-30', '2026-10-15', '2026-08-31']);
    });

    it('planKeep is any tier', () => {
        const keep = planKeep(['2026-11-30', '2026-11-29', '2026-10-01', '2020-01-01'], { daily: 1, weekly: 1, monthly: 2 });
        expect([...keep].sort()).toEqual(['2026-10-01', '2026-11-29', '2026-11-30']);
    });
});

describe('pruneBackups', () => {
    it('deletes the dates no tier keeps, every copy of a kept date stays, and other files are left alone', () => {
        zipOn('2026-11-30');
        zipOn('2026-11-30', '-120000');
        zipOn('2026-11-25');
        zipOn('2026-11-25', '-090000');
        fs.writeFileSync(path.join(backupDir, 'notes.txt'), 'mine');
        const deleted = pruneBackups(backupDir, { daily: 2, weekly: 1, monthly: 1 });
        expect(deleted.sort()).toEqual(['data-2026-11-25-090000.zip', 'data-2026-11-25.zip']);
        expect(fs.readdirSync(backupDir).sort()).toEqual(['data-2026-11-30-120000.zip', 'data-2026-11-30.zip', 'notes.txt']);
    });

    it('listBackups is newest first and ignores other names', () => {
        zipOn('2026-11-01');
        zipOn('2026-11-30');
        fs.writeFileSync(path.join(backupDir, 'data-latest.zip'), 'no');
        expect(listBackups(backupDir).map((file) => file.date)).toEqual(['2026-11-30', '2026-11-01']);
        expect(listBackups(path.join(tmp, 'none'))).toEqual([]);
    });
});

describe('nextRunAt', () => {
    const at = (hours: number, minutes = 0, day = 30) => new Date(2026, 10, day, hours, minutes);
    const daily = { time: '03:30', interval: DAY_MS, startedAt: at(1) };

    it('the first run is the next time of day', () => {
        expect(nextRunAt(at(1), { ...daily, lastRun: null })).toEqual(at(3, 30));
        expect(nextRunAt(at(4), { ...daily, lastRun: null })).toEqual(new Date(2026, 11, 1, 3, 30));
        expect(nextRunAt(at(3, 30), { ...daily, lastRun: null })).toEqual(at(3, 30));
    });

    it("after today's run, tomorrow", () => {
        expect(nextRunAt(at(10), { ...daily, lastRun: at(3, 30) })).toEqual(new Date(2026, 11, 1, 3, 30));
    });

    it('a run missed while the server was down is due now', () => {
        const now = at(10);
        expect(nextRunAt(now, { ...daily, lastRun: at(3, 30, 28) })).toEqual(now);
    });

    it('other intervals count from the last success, or the start', () => {
        const now = at(10);
        expect(nextRunAt(now, { time: '03:30', interval: 6 * 3600_000, lastRun: at(8), startedAt: at(1) })).toEqual(at(14));
        expect(nextRunAt(now, { time: '03:30', interval: 6 * 3600_000, lastRun: null, startedAt: at(9) })).toEqual(at(15));
        expect(nextRunAt(now, { time: '03:30', interval: 6 * 3600_000, lastRun: at(1), startedAt: at(1) })).toEqual(now);
    });

    it('after a failure, a due run waits an hour', () => {
        const now = at(10);
        const lastFailure = at(9, 30);
        expect(nextRunAt(now, { ...daily, lastRun: at(3, 30, 28), lastFailure })).toEqual(new Date(lastFailure.getTime() + RETRY_MS));
        // No success yet: due, after the wait.
        expect(nextRunAt(now, { ...daily, lastRun: null, lastFailure: at(8) })).toEqual(now);
    });
});

describe('status file', () => {
    it('round-trips, and a missing or damaged one is no status', () => {
        expect(readStatus(backupDir)).toEqual({ lastRun: null, lastSuccess: null });
        const status = { lastRun: { at: '2026-11-30T03:30:00.000Z', ok: false, durationMs: 4, error: 'boom' }, lastSuccess: '2026-11-29T03:30:00.000Z' };
        writeStatus(backupDir, status);
        expect(readStatus(backupDir)).toEqual(status);
        expect(lastSuccessAt(backupDir)).toEqual(new Date(status.lastSuccess));
        expect(lastFailureAt(backupDir)).toEqual(new Date(status.lastRun.at));
        fs.writeFileSync(path.join(backupDir, 'status.json'), '{ not json');
        expect(readStatus(backupDir)).toEqual({ lastRun: null, lastSuccess: null });
    });

    it('without one, the last success is the newest zip', () => {
        zipOn('2026-11-30');
        expect(lastSuccessAt(backupDir)).toEqual(fs.statSync(path.join(backupDir, 'data-2026-11-30.zip')).mtime);
    });
});

describe('dataFolderFiles', () => {
    it('leaves out the excluded paths, the backup folder, the database and an old manifest', () => {
        zipOn('2026-11-30');
        fs.writeFileSync(path.join(dataDir, 'manifest.json'), '{}');
        fs.mkdirSync(path.join(dataDir, 'logs-old'));
        fs.writeFileSync(path.join(dataDir, 'logs-old', 'x'), 'x');
        fs.symlinkSync(path.join(dataDir, '.env'), path.join(dataDir, 'env-link'));
        const names = dataFolderFiles({ dataDir, backupDir, exclude: exclude(), dbFile: path.join(dataDir, 'db.ledger') }).map((file) => file.name);
        // `logs` is not a prefix of `logs-old`; symlinks are left out.
        expect(names.sort()).toEqual(['.env', '.key-encryption.key', 'config.jsonc', 'logs-old/x', 'tls/server-key.pem']);
    });

    it('the backup folder is left out wherever it is', () => {
        const elsewhere = path.join(dataDir, 'archive', 'zips');
        fs.mkdirSync(elsewhere, { recursive: true });
        fs.writeFileSync(path.join(elsewhere, 'data-2026-11-30.zip'), 'zip');
        const names = dataFolderFiles({ dataDir, backupDir: elsewhere, exclude: [], dbFile: path.join(dataDir, 'db.ledger') }).map((file) => file.name);
        expect(names.some((name) => name.startsWith('archive/'))).toBe(false);
    });
});

describe('runBackup', () => {
    it('zips the data folder with the database and a manifest, and records the run', async () => {
        const now = new Date('2026-11-30T08:30:00.000Z');
        const result = await runBackup(options({ now }));
        expect(path.basename(result.archive)).toBe('data-2026-11-30.zip');
        expect(zipNames(result.archive)).toEqual(['.env', '.key-encryption.key', 'config.jsonc', 'db.ledger', 'manifest.json', 'tls/server-key.pem']);
        expect(zipFile(result.archive, 'db.ledger')).toContain('"format":"ledger-db"');
        expect(JSON.parse(zipFile(result.archive, 'manifest.json'))).toMatchObject({ dbVersion: 2, createdAt: now.toISOString(), env: 'test', domain: 'localhost', address: '10.0.0.5', port: 6080 });
        // Only the zip and the status are left in the folder, the zip and the folder for the owner only.
        expect(fs.readdirSync(backupDir).sort()).toEqual(['data-2026-11-30.zip', 'status.json']);
        expect(fs.statSync(result.archive).mode & 0o777).toBe(0o600);
        expect(fs.statSync(backupDir).mode & 0o777).toBe(0o700);
        expect(readStatus(backupDir).lastRun).toMatchObject({ ok: true, archive: 'data-2026-11-30.zip', bytes: result.bytes });
    });

    it('a manual run has the time in its name', async () => {
        const result = await runBackup(options({ now: new Date('2026-11-30T08:30:05.000Z'), manual: true }));
        expect(path.basename(result.archive)).toBe(archiveName(new Date('2026-11-30T08:30:05.000Z'), true));
        expect(path.basename(result.archive)).toBe('data-2026-11-30-083005.zip');
    });

    it('prunes the old zips', async () => {
        zipOn('2020-01-01');
        const result = await runBackup(options({ now: new Date('2026-11-30T08:30:00.000Z') }));
        expect(result.deleted).toEqual(['data-2020-01-01.zip']);
    });

    it('refuses to start without room, and records the failure', async () => {
        await expect(runBackup(options({ freeBytes: () => 10 }))).rejects.toBeInstanceOf(BackupNoSpaceError);
        expect(listBackups(backupDir)).toEqual([]);
        expect(readStatus(backupDir).lastRun).toMatchObject({ ok: false });
        expect(readStatus(backupDir).lastRun?.error).toMatch(/Not enough free space/);
    });

    it('fails without a database, and the last success is kept', async () => {
        writeStatus(backupDir, { lastRun: null, lastSuccess: '2026-11-29T03:30:00.000Z' });
        fs.rmSync(path.join(dataDir, 'db.ledger'));
        await expect(runBackup(options())).rejects.toThrow();
        expect(readStatus(backupDir)).toMatchObject({ lastRun: { ok: false }, lastSuccess: '2026-11-29T03:30:00.000Z' });
    });

    it('with a snapshot, zips the database as one moment while it is written to, and keeps no copy', async () => {
        const dbFile = path.join(dataDir, 'db.ledger');
        fs.rmSync(dbFile);
        fs.rmSync(`${dbFile}.lock`);
        const db = new Database(dbFile, createLogger({ console: false }));
        await db.connect();
        try {
            await db.settings.setSection('memory', { budget: 1000 });
            // Writes before and after the snapshot is asked for: it is taken in the database's line of writes, so each is whole or not there.
            const writes = Array.from({ length: 20 }, (_, index) => db.settings.setSection('memory', { budget: 1001 + index }));
            const run = runBackup(options({ exclude: [], snapshot: (target) => db.snapshot(target) }));
            const [result] = await Promise.all([run, ...writes]);
            // The lock and a compaction's file are left out even when `exclude` doesn't name them.
            fs.writeFileSync(`${dbFile}.compact`, 'unfinished');
            expect(dataFolderFiles({ dataDir, backupDir, exclude: [], dbFile }).map((file) => file.name)).not.toContain('db.ledger.compact');
            expect(zipNames(result.archive)).not.toContain('db.ledger.lock');
            expect(fs.readdirSync(backupDir).filter((name) => !/^data-.*\.zip$|^status\.json$/.test(name))).toEqual([]);

            // The zipped file opens whole, with the changes it holds.
            const restored = path.join(tmp, 'restored');
            fs.mkdirSync(restored);
            execFileSync('unzip', ['-q', result.archive, 'db.ledger', '-d', restored]);
            const copy = new Database(path.join(restored, 'db.ledger'), createLogger({ console: false }));
            await copy.connect();
            try {
                const budget = ((await copy.settings.findAll()).sections.memory as { budget: number }).budget;
                expect(budget).toBeGreaterThanOrEqual(1000);
                expect(budget).toBeLessThanOrEqual(1020);
            } finally {
                await copy.disconnect();
            }
            expect(JSON.parse(zipFile(result.archive, 'manifest.json')).dbVersion).toBeTypeOf('number');
        } finally {
            await db.disconnect();
        }
    });

    it('a failed snapshot fails the run, and leaves nothing behind', async () => {
        await expect(
            runBackup(
                options({
                    snapshot: async (target) => {
                        fs.writeFileSync(target, 'half');
                        throw new Error('disk gone');
                    }
                })
            )
        ).rejects.toThrow('disk gone');
        expect(fs.readdirSync(backupDir)).toEqual(['status.json']);
        expect(readStatus(backupDir).lastRun).toMatchObject({ ok: false, error: 'disk gone' });
    });

    it('a failed zip leaves nothing behind', async () => {
        // A folder where the zip would go makes the rename fail.
        fs.mkdirSync(path.join(backupDir, 'data-2026-11-30.zip'), { recursive: true });
        fs.writeFileSync(path.join(backupDir, 'data-2026-11-30.zip', 'x'), 'x');
        await expect(runBackup(options({ now: new Date('2026-11-30T08:30:00.000Z') }))).rejects.toThrow();
        expect(fs.readdirSync(backupDir).filter((name) => name.endsWith('.partial'))).toEqual([]);
    });
});
