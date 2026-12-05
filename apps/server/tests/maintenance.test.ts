import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildConfig } from '../src/config.ts';
import { sizeOf } from '../src/models/maintenance.ts';
import { MemoryUsageViewSchema, type BackupRun, type MaintenanceView } from '../src/types/index.ts';
import { startTestServer, type TestServer } from './helpers.ts';

// The Maintenance page's routes (docs/backup.md, Maintenance page) on a real server.

let t: TestServer;

afterEach(async () => {
    await t?.close();
});

/** Starts the server and returns an access token for the user. */
async function setup(settings: Record<string, unknown> = {}): Promise<string> {
    t = await startTestServer(settings);
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const refresh = await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } });
    return ((await refresh.json()) as { jwt: string }).jwt;
}

describe('GET /system/maintenance', () => {
    it('needs the access token', async () => {
        await setup();
        expect((await fetch(`${t.url}/system/maintenance`)).status).toBe(401);
        expect((await fetch(`${t.url}/system/maintenance/backup`, { method: 'POST' })).status).toBe(401);
    });

    it('returns the backups, the server and the storage', async () => {
        const jwt = await setup({ log: { output: ['file'] } });
        const response = await fetch(`${t.url}/system/maintenance`, { headers: { authorization: `Bearer ${jwt}` } });
        expect(response.status).toBe(200);
        const view = (await response.json()) as MaintenanceView;
        expect(view.backup).toMatchObject({
            enabled: true,
            running: false,
            lastRun: null,
            dir: path.join(t.dir, 'system', 'backups'),
            keep: { daily: 14, weekly: 8, monthly: 12 },
            copies: { count: 0 }
        });
        expect(view.server).toMatchObject({ env: 'test', domain: 'localhost', node: process.versions.node, logLevel: 'info' });
        expect(typeof view.server.version).toBe('string');
        expect(view.storage.database.bytes).toBe(fs.statSync(path.join(t.dir, 'system', 'data', 'db.ledger')).size);
        expect(view.storage.dataDir).toMatchObject({ complete: true });
        expect(view.storage.logs).not.toBeNull();
    });

    it('logs are null without a log file', async () => {
        const jwt = await setup();
        const view = (await (await fetch(`${t.url}/system/maintenance`, { headers: { authorization: `Bearer ${jwt}` } })).json()) as MaintenanceView;
        expect(view.storage.logs).toBeNull();
    });
});

describe('GET /system/maintenance/memory', () => {
    it('needs the access token', async () => {
        await setup();
        expect((await fetch(`${t.url}/system/maintenance/memory`)).status).toBe(401);
    });

    it('returns the machine, the server, its processes and the database', async () => {
        const jwt = await setup();
        // A child of the server's process (the test runs it in this one), as an MCP server or a script would be.
        const child = spawn('sleep', ['30'], { stdio: 'ignore' });
        try {
            await new Promise((resolve) => child.once('spawn', resolve));
            const response = await fetch(`${t.url}/system/maintenance/memory`, { headers: { authorization: `Bearer ${jwt}` } });
            expect(response.status).toBe(200);
            const view = MemoryUsageViewSchema.parse(await response.json());
            expect(view.machine.totalBytes).toBe(os.totalmem());
            expect(view.machine.usedBytes).toBe(view.machine.totalBytes - view.machine.availableBytes);
            expect(view.server.pid).toBe(process.pid);
            expect(view.server.heapUsedBytes).toBeGreaterThan(0);
            expect(view.server.heapUsedBytes).toBeLessThanOrEqual(view.server.heapTotalBytes);
            expect(view.database.fileBytes).toBe(fs.statSync(path.join(t.dir, 'system', 'data', 'db.ledger')).size);
            // The user is in the database, held in memory.
            expect(view.database.collections.find((item) => item.name === 'auth.user')).toMatchObject({ load: 'start', held: 1 });
            expect(view.database.indexBytes).toBeGreaterThan(0);
            // The server sampled once at start, for the chart.
            expect(view.history.length).toBeGreaterThanOrEqual(1);
            expect(view.sampleSeconds).toBe(60);
            if (process.platform === 'linux') {
                expect(view.machine.availableExact).toBe(true);
                expect(view.processes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'other', name: 'sleep', count: 1 })]));
                const others = view.processes!.reduce((sum, item) => sum + item.rssBytes, 0);
                expect(view.jarvisBytes).toBe(view.server.rssBytes + others);
            } else expect(view.processes).toBeNull();
        } finally {
            child.kill();
        }
    });
});

describe('POST /system/maintenance/backup', () => {
    it('backs up the data folder, and the page shows it', async () => {
        const jwt = await setup();
        const response = await fetch(`${t.url}/system/maintenance/backup`, { method: 'POST', headers: { authorization: `Bearer ${jwt}` } });
        expect(response.status).toBe(200);
        const run = (await response.json()) as BackupRun;
        expect(run.archive).toMatch(/^data-.*\.zip$/);
        const zip = path.join(t.dir, 'system', 'backups', run.archive);
        const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n');
        expect(names).toEqual(expect.arrayContaining(['manifest.json', 'system/data/db.ledger', 'system/secrets/.key-encryption.key']));
        // The generated password is left out.
        expect(names).not.toContain('system/secrets/.admin-password');

        const view = (await (await fetch(`${t.url}/system/maintenance`, { headers: { authorization: `Bearer ${jwt}` } })).json()) as MaintenanceView;
        expect(view.backup).toMatchObject({ lastRun: { ok: true, archive: run.archive }, copies: { count: 1 } });
    });

    it('a second click while one runs is 409', async () => {
        const jwt = await setup();
        const call = () => fetch(`${t.url}/system/maintenance/backup`, { method: 'POST', headers: { authorization: `Bearer ${jwt}` } });
        // Hold the model's run open, as a slow zip would.
        const model = t.server.model.backup as unknown as { current: Promise<unknown> | null };
        let release!: () => void;
        model.current = new Promise<void>((resolve) => (release = resolve));
        const response = await call();
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ key: 'api.backup.running' });
        release();
        model.current = null;
    });
});

describe('config', () => {
    it('backup defaults, and paths from the data folder', () => {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-config-'));
        try {
            const config = buildConfig({ log: { output: [] }, dataDir: './data' }, { baseDir: base });
            expect(config.backup).toEqual({
                enabled: true,
                interval: 86_400_000,
                time: '03:30',
                dir: path.join(base, 'data', 'system', 'backups'),
                configDir: path.join(base, 'data', 'system', 'backups', 'config'),
                keep: { daily: 14, weekly: 8, monthly: 12 },
                // The plugins' own: the browser's Chromium and profile, not its sign-ins (docs/browser.md, Backups).
                exclude: [
                    'system/logs',
                    'system/backups',
                    'system/server.lock',
                    'system/secrets/.admin-password',
                    'system/data/db.ledger.lock',
                    'system/data/db.ledger.compact',
                    'system/plugins/browser/data/chromium',
                    'system/plugins/browser/data/profile',
                    'system/plugins/browser/data/cdp.json',
                    'system/scripts/runs',
                    'system/scripts/undo'
                ].map((item) => path.join(base, 'data', item))
            });
            // A backup folder set in the file is from the file's folder.
            const moved = buildConfig({ log: { output: [] }, dataDir: './data', backup: { dir: '/mnt/backups' } }, { baseDir: base }).backup;
            expect(moved.dir).toBe('/mnt/backups');
            // The config editor's copies follow it.
            expect(moved.configDir).toBe('/mnt/backups/config');
        } finally {
            fs.rmSync(base, { recursive: true, force: true });
        }
    });

    it('rejects a bad time and a keep count below 1', () => {
        expect(() => buildConfig({ backup: { time: '3:30' } })).toThrow(/backup\.time/);
        expect(() => buildConfig({ backup: { time: '24:00' } })).toThrow(/backup\.time/);
        expect(() => buildConfig({ backup: { keep: { daily: 0 } } })).toThrow(/backup\.keep\.daily/);
    });
});

it('sizeOf counts a folder, and stops at its budget', async () => {
    t = await startTestServer();
    expect(await sizeOf(path.join(t.dir, 'nothing-here'))).toEqual({ bytes: 0, complete: true });
    const counted = await sizeOf(t.dir);
    expect(counted.complete).toBe(true);
    expect(counted.bytes).toBeGreaterThan(0);
    expect((await sizeOf(t.dir, -1)).complete).toBe(false);
});
