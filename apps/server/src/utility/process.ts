import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

// Long-running programs Jarvis starts and that outlive it: the AI engines (docs/engines.md, Engines outlive Jarvis).
// Each is spawned detached, in its own session and process group, with its output going to a file rather than through
// Jarvis, so Jarvis can stop or crash without taking it along. It is stopped by signalling its whole group, so the
// children of a wrapper script or a Python server go with it.

/** What to run. */
export interface ProcessSpec {
    command: string;
    args: readonly string[];
    /** The working folder; none: Jarvis's. */
    cwd?: string;
    /** Added to Jarvis's environment. */
    env?: Readonly<Record<string, string>>;
}

/** A process started by `spawnDetached`. */
export interface DetachedProcess {
    pid: number;
    /** Its start time (see `processStartTime`); null where it can't be read. */
    startTime: string | null;
    /** The child, for its `exit` event while this Jarvis runs. */
    child: ChildProcess;
}

/** Keeps the previous log as `<name>.1.log` and starts a new one; returns its file descriptor, opened for appending. */
function openLogFile(logFile: string): number {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    if (fs.existsSync(logFile)) fs.renameSync(logFile, logFile.replace(/\.log$/, '') + '.1.log');
    return fs.openSync(logFile, 'a', 0o600);
}

/**
 * Starts `spec` detached, with stdin closed and stdout and stderr appended to `logFile` (the previous log kept as
 * `<name>.1.log`). Resolves once it has started; rejects when it can't (no such command), with the reason written to
 * the log too.
 */
export async function spawnDetached(spec: ProcessSpec, logFile: string, header: string): Promise<DetachedProcess> {
    const fd = openLogFile(logFile);
    try {
        fs.writeSync(fd, `${header}\n`);
        const child = spawn(spec.command, [...spec.args], {
            cwd: spec.cwd,
            env: { ...process.env, ...spec.env },
            detached: true,
            stdio: ['ignore', fd, fd]
        });
        await new Promise<void>((resolve, reject) => {
            child.once('spawn', resolve);
            child.once('error', reject);
        }).catch((error: Error) => {
            fs.writeSync(fd, `[jarvis] Could not start: ${error.message}\n`);
            throw error;
        });
        // Jarvis may exit while it runs.
        child.unref();
        const pid = child.pid!;
        return { pid, startTime: processStartTime(pid), child };
    } finally {
        // The child has its own copy.
        fs.closeSync(fd);
    }
}

/**
 * A process's start time, in clock ticks since boot (`/proc/<pid>/stat`, field 22): with the PID, it names one process,
 * even after the PID is reused. Null when it can't be read (not Linux, or no such process).
 */
export function processStartTime(pid: number): string | null {
    try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        // The command name (field 2) is in parentheses and may hold spaces; the fields after it are plain.
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        // fields[0] is field 3 (the state); field 22 is fields[19].
        if (fields[0] === 'Z' || fields[0] === 'X') return null;
        return fields[19] ?? null;
    } catch {
        return null;
    }
}

/** Whether a process (or, for a negative pid, a process group) exists. */
function exists(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // EPERM: it exists, but belongs to someone else.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/**
 * Whether the process is still the one recorded: alive, and with the same start time when one was recorded and can be
 * read. Without `/proc` (not Linux), the PID alone decides.
 */
export function isSameProcess(pid: number, startTime: string | null): boolean {
    const now = processStartTime(pid);
    if (now !== null) return startTime === null || now === startTime;
    if (fs.existsSync('/proc/self/stat')) return false; // Linux, and the process is gone (or a zombie).
    return exists(pid);
}

/** Whether anything in the process group led by `pid` is still running. */
export function groupAlive(pid: number): boolean {
    return exists(-pid);
}

/** Sends a signal to the process group led by `pid`; false when there is none left. */
export function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
    try {
        process.kill(-pid, signal);
        return true;
    } catch {
        return false;
    }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Stops the process group led by `pid`: SIGTERM, then SIGKILL if anything in it is still running after `graceMs`.
 * Resolves once the group is gone (or `graceMs` after the SIGKILL). `true` when SIGKILL was needed.
 */
export async function stopGroup(pid: number, graceMs = 10_000): Promise<boolean> {
    if (!signalGroup(pid, 'SIGTERM')) return false;
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline) {
        if (!groupAlive(pid)) return false;
        await sleep(100);
    }
    signalGroup(pid, 'SIGKILL');
    const killDeadline = Date.now() + 2000;
    while (Date.now() < killDeadline && groupAlive(pid)) await sleep(50);
    return true;
}

/** Whether something accepts TCP connections at a URL's host and port (within `timeoutMs`). */
export function portInUse(url: string, timeoutMs = 500): Promise<boolean> {
    const { hostname, port, protocol } = new URL(url);
    const host = hostname.replace(/^\[|\]$/g, '');
    return new Promise((resolve) => {
        const socket = net.connect({ host, port: Number(port || (protocol === 'https:' ? 443 : 80)) });
        const done = (result: boolean) => {
            socket.destroy();
            resolve(result);
        };
        socket.setTimeout(timeoutMs, () => done(false));
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
    });
}
