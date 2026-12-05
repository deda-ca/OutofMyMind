import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/utility/index.ts';
import { checkStart, detectRunner, restartMode, type RelaunchPlan, type RestartMode } from '../src/utility/restart.ts';
import { MaintenanceModel } from '../src/models/maintenance.ts';
import type { RestartStarted } from '../src/types/index.ts';
import { startTestServer, type TestServer } from './helpers.ts';

// Restart server (docs/restart.md): the mode, the start check, the model, the route, and the relaunch helper.

const temps: string[] = [];
function temp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-restart-'));
    temps.push(dir);
    return dir;
}

let t: TestServer | undefined;

afterEach(async () => {
    vi.useRealTimers();
    await t?.close();
    t = undefined;
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('restartMode', () => {
    it('follows what runs the server under auto', () => {
        expect(detectRunner({})).toBeNull();
        expect(restartMode('auto', {})).toBe('relaunch');
        expect(restartMode('auto', { WATCH_REPORT_DEPENDENCIES: '1' })).toBe('watch');
        expect(detectRunner({ pm_id: '0' })).toBe('pm2');
        expect(restartMode('auto', { pm_id: '0' })).toBe('exit');
        // A desktop session's terminal has systemd's variables too: not taken as systemd.
        expect(restartMode('auto', { INVOCATION_ID: 'abc', SYSTEMD_EXEC_PID: '1' })).toBe('relaunch');
        expect(restartMode('auto', { LSNODE_ROOT: '/home/app' })).toBe('exit');
    });

    it('uses the setting when it is not auto', () => {
        expect(restartMode('exit', {})).toBe('exit');
        expect(restartMode('relaunch', { pm_id: '0' })).toBe('relaunch');
    });
});

describe('checkStart', () => {
    /** A data folder with .env and config.jsonc, as a host has them. */
    function dataFolder(env: string, config: object): string {
        const dir = temp();
        fs.writeFileSync(path.join(dir, '.env'), `JARVIS_CONFIG_FILE=./config.jsonc\n${env}`);
        fs.writeFileSync(path.join(dir, 'config.jsonc'), JSON.stringify({ env: 'test', log: { output: [] }, ...config }));
        return path.join(dir, '.env');
    }

    it('passes when the server would start, reading .env afresh', () => {
        const envFile = dataFolder('JARVIS_TEST_PORT=7001\n', { port: '${JARVIS_TEST_PORT}' });
        expect(checkStart({ DOTENV_CONFIG_PATH: envFile })).toBeNull();
    });

    it('returns the error the server would stop with', () => {
        // The variable is in the start environment's copy only if .env has it: an old value doesn't hide a missing one.
        const envFile = dataFolder('', { port: '${JARVIS_TEST_PORT}' });
        expect(checkStart({ DOTENV_CONFIG_PATH: envFile })).toMatch(/JARVIS_TEST_PORT/);
        expect(checkStart({ DOTENV_CONFIG_PATH: dataFolder('', { port: 0 }) })).toMatch(/Invalid configuration/);
        expect(checkStart({ DOTENV_CONFIG_PATH: path.join(temp(), '.env'), JARVIS_CONFIG_FILE: '/nowhere/config.jsonc' })).toMatch(/not found/);
    });
});

/** A maintenance model whose restart and start check are stubs, on a test server's configuration. */
function maintenance(server: TestServer['server'], options: { problem?: string | null } = {}) {
    const restarts: RestartMode[] = [];
    const model = new MaintenanceModel({
        logger: createLogger({ console: false }),
        config: server.config,
        backup: server.model.backup,
        system: server.model.system,
        restart: (mode) => void restarts.push(mode),
        checkStart: () => options.problem ?? null,
        engines: () => [],
        database: server.db
    });
    return { model, restarts };
}

describe('MaintenanceModel.restart', () => {
    it('answers first, then restarts once', async () => {
        t = await startTestServer({ restart: 'exit' });
        const { model, restarts } = maintenance(t.server);
        vi.useFakeTimers();
        const started = model.restart();
        expect(started).toEqual({ mode: 'exit', runner: detectRunner(), startedAt: t.server.model.system.info().startedAt });
        expect(restarts).toEqual([]);
        expect(() => model.restart()).toThrow(expect.objectContaining({ key: 'api.maintenance.restarting' }));
        vi.advanceTimersByTime(500);
        expect(restarts).toEqual(['exit']);
    });

    it('does nothing when the server would not start', async () => {
        t = await startTestServer();
        const { model, restarts } = maintenance(t.server, { problem: 'Invalid configuration: port' });
        vi.useFakeTimers();
        expect(() => model.restart()).toThrow(expect.objectContaining({ statusCode: 422, key: 'api.maintenance.wouldNotStart', params: { error: 'Invalid configuration: port' } }));
        vi.advanceTimersByTime(1000);
        expect(restarts).toEqual([]);
    });

    it('stop() cancels a restart that has not begun', async () => {
        t = await startTestServer({ restart: 'relaunch' });
        const { model, restarts } = maintenance(t.server);
        vi.useFakeTimers();
        model.restart();
        model.stop();
        vi.advanceTimersByTime(1000);
        expect(restarts).toEqual([]);
    });
});

describe('POST /system/maintenance/restart', () => {
    it('needs the access token, and restarts', async () => {
        t = await startTestServer({ restart: 'relaunch' });
        expect((await fetch(`${t.url}/system/maintenance/restart`, { method: 'POST' })).status).toBe(401);

        const { model, restarts } = maintenance(t.server);
        t.server.model.maintenance = model;
        const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
        const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
        const { jwt } = (await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string };

        const response = await fetch(`${t.url}/system/maintenance/restart`, { method: 'POST', headers: { authorization: `Bearer ${jwt}` } });
        expect(response.status).toBe(200);
        expect(((await response.json()) as RestartStarted).mode).toBe('relaunch');
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(restarts).toEqual(['relaunch']);
        model.stop();
    });

    it('/health reports when the server started', async () => {
        t = await startTestServer();
        const health = (await (await fetch(`${t.url}/health`)).json()) as { startedAt: string };
        expect(health.startedAt).toBe(t.server.model.system.info().startedAt);
    });
});

describe('the relaunch helper', () => {
    const helper = path.join(import.meta.dirname, '../src/cli/relaunch.ts');

    /**
     * Runs the helper with a plan, its output to a file as the server does (a pipe would stay open in the new server);
     * resolves with its exit code and output.
     */
    function relaunch(plan: RelaunchPlan): Promise<{ code: number; output: string }> {
        const logFile = path.join(plan.cwd, 'restart.log');
        const out = fs.openSync(logFile, 'w');
        return new Promise((resolve) => {
            const child = spawn(process.execPath, [helper, JSON.stringify(plan)], { stdio: ['ignore', out, out] });
            fs.closeSync(out);
            child.on('exit', (code) => resolve({ code: code ?? 1, output: fs.readFileSync(logFile, 'utf8') }));
        });
    }

    it('waits for the old server to exit, then starts the command and waits for it to take the lock', async () => {
        const dir = temp();
        const lockFile = path.join(dir, 'server.lock');
        const marker = path.join(dir, 'old-exited');
        // The old server: exits after a moment, leaving a mark.
        const old = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, ''), 300)`]);
        // The new server: takes the lock (its PID first, as InstanceLock writes it), then waits to be stopped.
        const server = path.join(dir, 'server.mjs');
        fs.writeFileSync(
            server,
            `import fs from 'node:fs';\nif (!fs.existsSync(${JSON.stringify(marker)})) process.exit(3);\nfs.writeFileSync(process.argv[2], process.pid + '\\n');\nsetTimeout(() => {}, 30000);\n`
        );

        const { code, output } = await relaunch({ pid: old.pid!, command: [process.execPath, server, lockFile], cwd: dir, lockFile, delayMs: 0 });
        expect(output).toMatch(/has started/);
        expect(code).toBe(0);
        const pid = Number(fs.readFileSync(lockFile, 'utf8').trim());
        // Running on its own, after the helper has gone.
        expect(() => process.kill(pid, 0)).not.toThrow();
        process.kill(pid, 'SIGKILL');
    });

    it('fails when the new server exits before it starts', async () => {
        const dir = temp();
        const { code, output } = await relaunch({ pid: 999_999_999, command: [process.execPath, '-e', 'process.exit(2)'], cwd: dir, lockFile: path.join(dir, 'server.lock'), delayMs: 0 });
        expect(code).toBe(1);
        expect(output).toMatch(/exited \(code 2\)/);
    });
});
