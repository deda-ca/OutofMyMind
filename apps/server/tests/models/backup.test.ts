import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildConfig } from '../../src/config.ts';
import { BackupModel } from '../../src/models/backup.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';
import { listBackups, readStatus } from '../../src/utility/backup.ts';

let dir: string;
let models: BackupModel[] = [];

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-backup-model-'));
    fs.mkdirSync(path.join(dir, 'system', 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'system', 'data', 'db.ledger'), '{"format":"ledger-db","version":2,"base":1764000000,"k":"00000000"}\n');
    fs.writeFileSync(path.join(dir, 'config.jsonc'), '{}');
});

afterEach(async () => {
    for (const model of models.splice(0)) await model.stop();
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** A model on the temporary data folder, its clock the (fake) system time. */
function setup(backup: Record<string, unknown> = {}, extra: { freeBytes?: (dir: string) => number; snapshot?: (target: string) => Promise<void> } = {}) {
    const config = buildConfig({ env: 'test', log: { output: [] }, backup }, { baseDir: dir });
    const logger = createLogger({ console: false });
    const model = new BackupModel({
        config: config.backup,
        dataDir: config.dataDir,
        dbFile: config.dbFile,
        origin: { env: 'test', domain: 'localhost', address: null, port: 6080 },
        logger,
        freeBytes: extra.freeBytes ?? (() => Number.MAX_SAFE_INTEGER),
        ...(extra.snapshot ? { snapshot: extra.snapshot } : {})
    });
    models.push(model);
    return { model, config };
}

describe('runNow', () => {
    it('zips the database from its snapshot when it has one', async () => {
        const targets: string[] = [];
        const { model, config } = setup(
            {},
            {
                snapshot: async (target) => {
                    targets.push(target);
                    fs.writeFileSync(target, '{"format":"ledger-db","version":2,"base":1764000000,"k":"snapshot"}\n');
                }
            }
        );
        await model.runNow();
        expect(targets).toHaveLength(1);
        expect(path.dirname(targets[0]!)).toBe(config.backup.dir);
        expect(fs.existsSync(targets[0]!)).toBe(false);
    });

    it('backs up and reports names, not paths', async () => {
        const { model, config } = setup();
        const run = await model.runNow();
        expect(run.archive).toMatch(/^data-\d{4}-\d{2}-\d{2}-\d{6}\.zip$/);
        expect(run.bytes).toBeGreaterThan(0);
        expect(listBackups(config.backup.dir).map((file) => file.name)).toEqual([run.archive]);
        expect(model.view()).toMatchObject({ running: false, lastRun: { ok: true, archive: run.archive }, copies: { count: 1 } });
    });

    it('refuses a second run while one runs (409)', async () => {
        const { model } = setup();
        const first = model.runNow();
        await expect(model.runNow()).rejects.toMatchObject({ statusCode: 409, key: 'api.backup.running' });
        await first;
    });

    it('refuses without room (507), and records the failure', async () => {
        const { model, config } = setup({}, { freeBytes: () => 1 });
        const error = await model.runNow().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(AppError);
        expect(error).toMatchObject({ statusCode: 507, key: 'api.backup.noSpace' });
        expect(readStatus(config.backup.dir).lastRun).toMatchObject({ ok: false });
        expect(model.view().lastRun?.ok).toBe(false);
    });
});

describe('view', () => {
    it('with backups off, there is no next run', () => {
        const { model } = setup({ enabled: false });
        expect(model.view()).toMatchObject({ enabled: false, nextRun: null, lastRun: null, copies: { count: 0, oldest: null, newest: null } });
    });

    it('shows the folder and the keep counts from the config', () => {
        const { model } = setup({ dir: './zips', keep: { daily: 3, weekly: 2, monthly: 1 } });
        expect(model.view()).toMatchObject({ dir: path.join(dir, 'zips'), keep: { daily: 3, weekly: 2, monthly: 1 } });
    });
});

describe('schedule', () => {
    it('runs at the time of day, then the next day', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        vi.setSystemTime(new Date(2026, 10, 30, 3, 0));
        const { model, config } = setup({ time: '03:30' });
        model.start();
        expect(model.view().nextRun).toBe(new Date(2026, 10, 30, 3, 30).toISOString());

        await vi.advanceTimersByTimeAsync(29 * 60_000);
        expect(listBackups(config.backup.dir)).toEqual([]);
        await vi.advanceTimersByTimeAsync(2 * 60_000);
        expect(listBackups(config.backup.dir).map((file) => file.name)).toEqual([`data-${new Date(2026, 10, 30, 3, 30).toISOString().slice(0, 10)}.zip`]);
        expect(model.view().nextRun).toBe(new Date(2026, 11, 1, 3, 30).toISOString());
    });

    it('a run missed while the server was down runs at start-up', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
        const { model, config } = setup();
        // The last success was two days ago.
        fs.mkdirSync(config.backup.dir, { recursive: true });
        fs.writeFileSync(path.join(config.backup.dir, 'status.json'), JSON.stringify({ lastRun: null, lastSuccess: new Date(2026, 10, 28, 3, 30).toISOString() }));
        model.start();
        await vi.advanceTimersByTimeAsync(1000);
        expect(listBackups(config.backup.dir)).toHaveLength(1);
    });

    it('a failure is retried an hour later, not in a loop', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        vi.setSystemTime(new Date(2026, 10, 30, 3, 29));
        let free = 1;
        const { model, config } = setup({}, { freeBytes: () => free });
        model.start();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(readStatus(config.backup.dir).lastRun?.ok).toBe(false);
        const failedAt = readStatus(config.backup.dir).lastRun!.at;

        // Nothing more within the hour.
        await vi.advanceTimersByTimeAsync(59 * 60_000);
        expect(readStatus(config.backup.dir).lastRun!.at).toBe(failedAt);

        free = Number.MAX_SAFE_INTEGER;
        await vi.advanceTimersByTimeAsync(2 * 60_000);
        expect(readStatus(config.backup.dir).lastRun?.ok).toBe(true);
        expect(listBackups(config.backup.dir)).toHaveLength(1);
    });

    it('off schedules nothing', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        vi.setSystemTime(new Date(2026, 10, 30, 3, 0));
        const { model, config } = setup({ enabled: false });
        model.start();
        await vi.advanceTimersByTimeAsync(2 * 86_400_000);
        expect(listBackups(config.backup.dir)).toEqual([]);
    });
});
