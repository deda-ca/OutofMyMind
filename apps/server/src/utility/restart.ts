import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { DEFAULT_CONFIG_FILE, loadConfigFile, loadEnvFile } from '../config.ts';

// Restarting the server from Admin → Maintenance (docs/restart.md). The server can't start itself again once it has
// exited, so how it comes back depends on what started it:
// - `watch`: `node --watch` (npm run dev). Touching the entry file makes the watcher stop this process and start it again.
// - `exit`: a process manager (pm2, LiteSpeed, or systemd when the `restart` setting says so) starts it again once it exits.
// - `relaunch`: plain `node`. A detached helper (cli/relaunch.ts) waits for this process to exit, then starts it again.

/**
 * The environment as the process was started, before `loadEnvFile` added the .env file's variables to it. A restart
 * starts from it so the new process reads .env again: a variable already in the environment would keep its old value.
 * Taken when this module is first imported, which is before the server reads .env.
 */
export const START_ENV: Readonly<NodeJS.ProcessEnv> = Object.freeze({ ...process.env });

/** How a restart brings the server back. */
export type RestartMode = 'watch' | 'exit' | 'relaunch';

/** The `restart` setting. */
export type RestartSetting = 'auto' | 'relaunch' | 'exit';

/**
 * What runs the process, from the variables each sets: null when nothing recognised does. systemd isn't recognised: a
 * desktop session runs under systemd, so a server started from a terminal has its variables (INVOCATION_ID,
 * SYSTEMD_EXEC_PID) too, and would wrongly count on systemd to start it again. Under systemd, set `restart` to `exit`.
 */
export function detectRunner(env: NodeJS.ProcessEnv = process.env): 'node --watch' | 'pm2' | 'LiteSpeed' | 'Passenger' | null {
    // node --watch sets it on the process it runs, to learn its imports.
    if (env.WATCH_REPORT_DEPENDENCIES) return 'node --watch';
    // Set by pm2 on the processes it starts.
    if (env.pm_id !== undefined) return 'pm2';
    if (env.LSNODE_ROOT) return 'LiteSpeed';
    if (env.PASSENGER_APP_ENV) return 'Passenger';
    return null;
}

/** The restart mode for the `restart` setting: `auto` follows what runs the process (see `detectRunner`). */
export function restartMode(setting: RestartSetting, env: NodeJS.ProcessEnv = process.env): RestartMode {
    if (setting !== 'auto') return setting;
    const runner = detectRunner(env);
    if (runner === 'node --watch') return 'watch';
    return runner === null ? 'relaunch' : 'exit';
}

/**
 * Checks that the server would start again: reads .env afresh into a copy of the start environment, then reads and
 * builds the config file as start-up does. Returns the error a new server would fail with, or null.
 */
export function checkStart(startEnv: Readonly<NodeJS.ProcessEnv> = START_ENV): string | null {
    const env = { ...startEnv };
    try {
        loadEnvFile(undefined, env);
        loadConfigFile(env.JARVIS_CONFIG_FILE?.trim() || DEFAULT_CONFIG_FILE, env);
        return null;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

/** What the relaunch helper is told (as JSON, its one argument). */
export interface RelaunchPlan {
    /** The server process to wait for. */
    pid: number;
    /** The command that started it: node, its options, the entry file and its arguments. */
    command: string[];
    cwd: string;
    /** The data folder lock the new server takes: it has started once the lock names it. */
    lockFile: string;
    /** How long to wait after the old server exits before starting the new one. */
    delayMs: number;
}

/** The relaunch helper, beside this file's folder. */
const RELAUNCH_SCRIPT = path.join(import.meta.dirname, '../cli/relaunch.ts');

/**
 * Starts the relaunch helper (cli/relaunch.ts) for this process: detached in its own session, so it outlives this process
 * and a Ctrl+C in its terminal, with the start environment. Its output, and the new server's, go to `logFile`
 * (replaced at each restart).
 */
export function spawnRelauncher(options: { lockFile: string; logFile: string; delayMs?: number }): number | undefined {
    const plan: RelaunchPlan = {
        pid: process.pid,
        command: [process.execPath, ...process.execArgv, ...process.argv.slice(1)],
        cwd: process.cwd(),
        lockFile: options.lockFile,
        delayMs: options.delayMs ?? 1000
    };
    fs.mkdirSync(path.dirname(options.logFile), { recursive: true });
    const out = fs.openSync(options.logFile, 'w', 0o600);
    try {
        const child = spawn(process.execPath, [RELAUNCH_SCRIPT, JSON.stringify(plan)], { cwd: plan.cwd, env: { ...START_ENV }, detached: true, stdio: ['ignore', out, out] });
        child.unref();
        return child.pid;
    } finally {
        fs.closeSync(out);
    }
}

/**
 * Restarts this process in `mode`. `watch` touches the entry file and the watcher does the rest; `exit` and `relaunch`
 * send this process SIGTERM, so it shuts down as it does when a process manager stops it (main.ts), and `relaunch`
 * starts the helper first.
 */
export function restartProcess(mode: RestartMode, options: { lockFile: string; logFile: string }): void {
    if (mode === 'watch') {
        const now = new Date();
        fs.utimesSync(process.argv[1]!, now, now);
        return;
    }
    if (mode === 'relaunch') spawnRelauncher(options);
    process.kill(process.pid, 'SIGTERM');
}
