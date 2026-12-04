// The relaunch helper (docs/restart.md): started by the server, detached, when "Restart server" is used and nothing else
// would start the server again (plain `node`). It waits for the old server to exit, waits a moment, starts the same
// command again (detached, so it doesn't depend on this helper), waits until the new server holds the data folder lock,
// then exits. Its one argument is a RelaunchPlan as JSON. Its output goes to <dataDir>/system/logs/restart.log.

import fs from 'node:fs';
import { spawn } from 'node:child_process';

import type { RelaunchPlan } from '../utility/restart.ts';

/** How long the old server gets to exit (its own shutdown gives up after 15 seconds). */
const EXIT_WAIT_MS = 30_000;
/** How long the new server gets to take the lock. */
const START_WAIT_MS = 60_000;
const POLL_MS = 200;

function log(message: string): void {
    console.log(`${new Date().toISOString()} relaunch[${process.pid}]: ${message}`);
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The process ID in the lock file, or null. */
function lockOwner(file: string): number | null {
    try {
        const pid = Number(fs.readFileSync(file, 'utf8').split('\n')[0]);
        return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
        return null;
    }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<number> {
    const plan = JSON.parse(process.argv[2] ?? 'null') as RelaunchPlan | null;
    if (!plan || !Array.isArray(plan.command) || plan.command.length === 0) {
        log('No plan given; nothing to do.');
        return 1;
    }

    log(`Waiting for the server (PID ${plan.pid}) to exit.`);
    const until = Date.now() + EXIT_WAIT_MS;
    while (isAlive(plan.pid) && Date.now() < until) await sleep(POLL_MS);
    // Still running: start anyway. The new server stops it when it takes the lock (InstanceLock).
    if (isAlive(plan.pid)) log(`The server is still running after ${EXIT_WAIT_MS / 1000}s; starting the new one anyway.`);
    await sleep(plan.delayMs);

    const [command, ...args] = plan.command;
    log(`Starting: ${plan.command.join(' ')}`);
    const child = spawn(command!, args, { cwd: plan.cwd, env: process.env, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
    let exited: number | null = null;
    child.on('exit', (code, signal) => (exited = code ?? (signal ? 128 : 1)));
    child.on('error', (error) => {
        log(`Could not start the server: ${error.message}`);
        exited = 1;
    });

    const deadline = Date.now() + START_WAIT_MS;
    while (Date.now() < deadline) {
        if (exited !== null) {
            log(`The new server exited (code ${exited}) before it started. See its output above.`);
            return 1;
        }
        if (child.pid && lockOwner(plan.lockFile) === child.pid) {
            log(`The new server (PID ${child.pid}) has started.`);
            child.unref();
            return 0;
        }
        await sleep(POLL_MS);
    }
    log(`The new server (PID ${child.pid}) hasn't taken the lock after ${START_WAIT_MS / 1000}s; leaving it running.`);
    child.unref();
    return 1;
}

main().then(
    (code) => process.exit(code),
    (error: unknown) => {
        log(`Failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
);
