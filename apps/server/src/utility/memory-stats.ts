import fs from 'node:fs';
import os from 'node:os';

// Memory on the Maintenance page (docs/backup.md, Memory): the machine's, and Jarvis's own processes', from the kernel's
// files on Linux. No process is started; reading it costs a few small file reads per process.

/** The machine's memory, in bytes. */
export interface MachineMemory {
    totalBytes: number;
    /** What can be given to programs without swapping: `MemAvailable` on Linux (the page cache counted as free), else `os.freemem()`. */
    availableBytes: number;
    /** True when `availableBytes` is the kernel's `MemAvailable`; false when it is only the free memory, which counts the page cache as used. */
    availableExact: boolean;
    /** Swap, on Linux; null elsewhere. */
    swap: { totalBytes: number; usedBytes: number } | null;
}

/** A process, from `/proc/<pid>/stat`. */
export interface ProcStat {
    pid: number;
    /** The command's name, as the kernel keeps it (at most 15 characters). */
    comm: string;
    ppid: number;
    /** Its process group. */
    pgrp: number;
}

/** A process's resident memory, from `/proc/<pid>/status`. */
export interface ProcMemory {
    /** VmRSS: its pages in memory, shared ones included. */
    rssBytes: number;
    /** RssFile: the part that is files mapped into it (a model file loaded with mmap), which the kernel can drop and read again. */
    fileBytes: number;
}

/** An engine Jarvis runs: its process group is its own, led by `pid`. */
export interface EngineProcess {
    id: string;
    name: string;
    pid: number;
}

/** Jarvis's processes, grouped: an engine (its whole process group), or the other children by command name. */
export interface ProcessGroup {
    kind: 'engine' | 'other';
    /** The engine's id; null for the others. */
    id: string | null;
    name: string;
    pids: number[];
}

const KB = 1024;

/** The fields of `/proc/meminfo` this needs, in bytes; null when the text has no `MemTotal`. */
export function parseMeminfo(text: string): MachineMemory | null {
    const fields = new Map<string, number>();
    for (const line of text.split('\n')) {
        const match = /^(\w+):\s+(\d+)(?:\s+kB)?/.exec(line);
        if (match) fields.set(match[1]!, Number(match[2]) * KB);
    }
    const totalBytes = fields.get('MemTotal');
    if (totalBytes === undefined) return null;
    const available = fields.get('MemAvailable');
    const swapTotal = fields.get('SwapTotal');
    return {
        totalBytes,
        availableBytes: available ?? fields.get('MemFree') ?? 0,
        availableExact: available !== undefined,
        swap: swapTotal === undefined ? null : { totalBytes: swapTotal, usedBytes: Math.max(0, swapTotal - (fields.get('SwapFree') ?? swapTotal)) }
    };
}

/** `/proc/<pid>/stat`: the pid, command name, parent and process group; null when it can't be read. */
export function parseProcStat(text: string): ProcStat | null {
    // The name (field 2) is in parentheses and may hold spaces or parentheses: it ends at the last ')'.
    const open = text.indexOf('(');
    const close = text.lastIndexOf(')');
    if (open < 0 || close < open) return null;
    const pid = Number.parseInt(text.slice(0, open), 10);
    // After the name: state, ppid, pgrp, …
    const rest = text.slice(close + 2).split(' ');
    const ppid = Number.parseInt(rest[1] ?? '', 10);
    const pgrp = Number.parseInt(rest[2] ?? '', 10);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isInteger(pgrp)) return null;
    return { pid, comm: text.slice(open + 1, close), ppid, pgrp };
}

/** `/proc/<pid>/status`: VmRSS and RssFile, in bytes. A kernel thread or a zombie has none: 0. */
export function parseProcStatus(text: string): ProcMemory {
    const field = (name: string): number => {
        const match = new RegExp(`^${name}:\\s+(\\d+)\\s+kB`, 'm').exec(text);
        return match ? Number(match[1]) * KB : 0;
    };
    return { rssBytes: field('VmRSS'), fileBytes: field('RssFile') };
}

/**
 * Jarvis's processes among all of them: each engine's whole process group (it is started as the leader of its own, so a
 * wrapper script's children go with it) and what runs under it; then every other process under Jarvis's (`self`, left
 * out: it is reported on its own), by command name. An engine started by an earlier Jarvis is no longer under this one,
 * so engines are found by their group, not by their parent.
 */
export function groupProcesses(all: readonly ProcStat[], self: number, engines: readonly EngineProcess[]): ProcessGroup[] {
    const children = new Map<number, number[]>();
    for (const proc of all) {
        const list = children.get(proc.ppid);
        if (list) list.push(proc.pid);
        else children.set(proc.ppid, [proc.pid]);
    }
    const under = (roots: number[]): number[] => {
        const seen = new Set<number>();
        const stack = [...roots];
        while (stack.length) {
            const pid = stack.pop()!;
            if (seen.has(pid)) continue;
            seen.add(pid);
            stack.push(...(children.get(pid) ?? []));
        }
        return [...seen];
    };

    const taken = new Set<number>([self]);
    const groups: ProcessGroup[] = [];
    for (const engine of engines) {
        const members = all.filter((proc) => proc.pgrp === engine.pid).map((proc) => proc.pid);
        const pids = under(members).filter((pid) => !taken.has(pid));
        for (const pid of pids) taken.add(pid);
        if (pids.length) groups.push({ kind: 'engine', id: engine.id, name: engine.name, pids: pids.sort((a, b) => a - b) });
    }

    const names = new Map(all.map((proc) => [proc.pid, proc.comm]));
    const others = new Map<string, number[]>();
    for (const pid of under([self])) {
        if (taken.has(pid)) continue;
        const name = names.get(pid) ?? String(pid);
        others.set(name, [...(others.get(name) ?? []), pid]);
    }
    for (const [name, pids] of [...others].sort(([a], [b]) => a.localeCompare(b))) groups.push({ kind: 'other', id: null, name, pids: pids.sort((a, b) => a - b) });
    return groups;
}

/** Whether the kernel's process files are there to read (Linux). */
export function hasProc(): boolean {
    return process.platform === 'linux' && fs.existsSync('/proc/self/status');
}

/** The machine's memory: `/proc/meminfo` on Linux, Node's figures elsewhere. */
export async function readMachineMemory(): Promise<MachineMemory> {
    if (hasProc()) {
        try {
            const parsed = parseMeminfo(await fs.promises.readFile('/proc/meminfo', 'utf8'));
            if (parsed) return parsed;
        } catch {
            // Not readable: Node's figures.
        }
    }
    return { totalBytes: os.totalmem(), availableBytes: os.freemem(), availableExact: false, swap: null };
}

/** Every process's stat line (Linux). Those that end while being read are left out. */
export async function readProcesses(): Promise<ProcStat[]> {
    const names = (await fs.promises.readdir('/proc')).filter((name) => /^\d+$/.test(name));
    const read = await Promise.all(names.map((name) => fs.promises.readFile(`/proc/${name}/stat`, 'utf8').then(parseProcStat, () => null)));
    return read.filter((proc): proc is ProcStat => proc !== null);
}

/** A process's resident memory; zero when it has ended or can't be read. */
export async function readProcessMemory(pid: number): Promise<ProcMemory> {
    try {
        return parseProcStatus(await fs.promises.readFile(`/proc/${pid}/status`, 'utf8'));
    } catch {
        return { rssBytes: 0, fileBytes: 0 };
    }
}
