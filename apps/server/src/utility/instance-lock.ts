import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import type { Logger } from './logger.ts';

/** What a lock file holds: the owner's process ID, a token for the instance within that process, and its start time. */
interface LockOwner {
    pid: number;
    token: string;
    /** The process's start time from /proc (clock ticks since boot); '' when not recorded (no /proc, or an older lock). */
    start: string;
}

/**
 * Who holds the lock, as far as this process can tell:
 * - `stale`: nobody. The process died, its PID now belongs to another process (the start time differs), or it runs
 *   under another user (EPERM): every server runs as the same user, and the file is readable by that user only.
 * - `self`: another instance in this process (tests start several servers). Never signalled.
 * - `server`: the very process that wrote the file (PID and start time match). Stopped after the grace period.
 * - `unknown`: a live process that can't be checked (no /proc, or a file without a start time). Waited for.
 */
type OwnerKind = 'stale' | 'self' | 'server' | 'unknown';

/** Whether a process with this ID is running as this user. EPERM (another user's process) counts as not running. */
function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** A process's start time (field 22 of /proc/<pid>/stat), or '' where /proc isn't available. */
function startTime(pid: number): string {
    try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        // The name (field 2) is in parentheses and may hold spaces: count the fields from after it.
        return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? '';
    } catch {
        return '';
    }
}

/**
 * Makes sure only one server runs on a data folder. The lock is a file holding the owner's process ID and start time.
 *
 * The newest server wins: a host such as LiteSpeed sends requests to the process it started last, and can lose track
 * of an older one that keeps running (see docs/incident-2026-11-20-orphaned-server.md). So a second process gives the
 * owner a grace period to let go (a restart overlaps the old process's shutdown), then sends it SIGTERM, and SIGKILL if
 * it's still running after `stopMs`. A file left by a process that died is taken over at once. Only the process that
 * wrote the file is ever signalled: the PID and start time must both match.
 */
export class InstanceLock {
    /** The lock file. */
    public readonly file: string;
    /** Tells this instance from another one in the same process (tests start several servers). */
    private readonly token = crypto.randomUUID();
    private readonly log?: Logger;
    private held = false;

    constructor(file: string, log?: Logger) {
        this.file = file;
        this.log = log;
    }

    /**
     * Takes the lock.
     * - Held by the server that wrote it: waits up to `graceMs`, sends SIGTERM, waits up to `stopMs`, sends SIGKILL,
     *   then takes it.
     * - Held by a process that can't be checked (or another instance in this process): waits up to `waitMs`, then throws.
     * Checks every `pollMs`.
     */
    public async acquire(options: { waitMs?: number; graceMs?: number; stopMs?: number; pollMs?: number } = {}): Promise<void> {
        const { waitMs = 20_000, graceMs = 5_000, stopMs = 15_000, pollMs = 500 } = options;
        if (this.held) return;
        const started = Date.now();
        let termAt = 0;
        let killed = false;
        for (;;) {
            const owner = this.tryTake();
            if (owner === null) return;
            const now = Date.now();
            if (owner.kind === 'server') {
                if (!termAt && now - started >= graceMs) {
                    this.log?.warn({ pid: owner.pid, file: this.file }, 'Another server holds the lock; stopping it (SIGTERM).');
                    this.signal(owner.pid, 'SIGTERM');
                    termAt = now;
                } else if (termAt && !killed && now - termAt >= stopMs) {
                    this.log?.warn({ pid: owner.pid, file: this.file }, `The other server is still running after ${stopMs}ms; killing it (SIGKILL).`);
                    this.signal(owner.pid, 'SIGKILL');
                    killed = true;
                }
            }
            // A server that's being stopped gets the time that takes; anything else gets `waitMs`.
            const limit = owner.kind === 'server' ? Math.max(waitMs, graceMs + stopMs + 5_000) : waitMs;
            if (now - started >= limit) {
                throw new Error(`Another server (PID ${owner.pid}) holds ${this.file}. Only one server may run on a data folder.`);
            }
            await new Promise((resolve) => setTimeout(resolve, pollMs));
        }
    }

    /** Releases the lock, if this instance holds it. Safe to call twice. */
    public release(): void {
        if (!this.held) return;
        this.held = false;
        const owner = this.read();
        if (owner?.pid === process.pid && owner.token === this.token) fs.rmSync(this.file, { force: true });
    }

    /** Sends a signal, ignoring a process that has just exited. */
    private signal(pid: number, signal: NodeJS.Signals): void {
        try {
            process.kill(pid, signal);
        } catch {
            // Exited in the meantime: the next try takes the file.
        }
    }

    /** Takes the lock if it's free or stale. Returns null when taken, or the owner and what kind it is. */
    private tryTake(): (LockOwner & { kind: OwnerKind }) | null {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        try {
            // 'wx' fails if the file exists, so two processes can't both create it.
            fs.writeFileSync(this.file, `${process.pid}\n${this.token}\n${startTime(process.pid)}\n`, { flag: 'wx', mode: 0o600 });
            this.held = true;
            return null;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        const owner = this.read();
        // Empty for a moment while its creator writes it: count it as held, unless it stays that way.
        if (owner === null && this.isRecent()) return { pid: 0, token: '', start: '', kind: 'unknown' };
        const kind = owner === null ? 'stale' : this.kindOf(owner);
        // A file that can't be read, or whose owner is gone: remove it and try again at once.
        if (kind === 'stale') {
            if (owner) this.log?.info({ pid: owner.pid, file: this.file }, 'Taking over a lock left by a process that is gone.');
            fs.rmSync(this.file, { force: true });
            return this.tryTake();
        }
        return { ...owner!, kind };
    }

    /** What kind of owner this is (see OwnerKind). */
    private kindOf(owner: LockOwner): OwnerKind {
        if (owner.pid === process.pid) return 'self';
        if (!isAlive(owner.pid)) return 'stale';
        const start = startTime(owner.pid);
        if (!owner.start || !start) return 'unknown';
        return owner.start === start ? 'server' : 'stale';
    }

    /** Whether the lock file was written in the last 5 seconds. */
    private isRecent(): boolean {
        try {
            return Date.now() - fs.statSync(this.file).mtimeMs < 5_000;
        } catch {
            return false;
        }
    }

    /** The lock file's owner, or null if it's missing or unreadable. */
    private read(): LockOwner | null {
        try {
            const [pid, token, start] = fs.readFileSync(this.file, 'utf8').split('\n');
            const parsed = Number(pid);
            return Number.isInteger(parsed) && parsed > 0 ? { pid: parsed, token: token ?? '', start: start ?? '' } : null;
        } catch {
            return null;
        }
    }
}
