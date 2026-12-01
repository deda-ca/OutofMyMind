import fs from 'node:fs';
import os from 'node:os';

import type { SystemStats } from '../types/index.ts';

// The machine's CPU, memory and disk, from Node's own calls and the kernel's files: no process is started, so reading it
// every second costs next to nothing.

/** One core's tick counts, as `os.cpus()` gives them. */
export interface CpuTimes {
    user: number;
    nice: number;
    sys: number;
    idle: number;
    irq: number;
}

/** One core's usage, 0 to 100, between two samples of its ticks. */
export function cpuCorePercent(previous: CpuTimes, current: CpuTimes): number {
    const total = (times: CpuTimes) => times.user + times.nice + times.sys + times.idle + times.irq;
    const totalDelta = total(current) - total(previous);
    if (totalDelta <= 0) return 0;
    const percent = (1 - (current.idle - previous.idle) / totalDelta) * 100;
    return Math.max(0, Math.min(100, Math.round(percent)));
}

/**
 * True for a whole disk, false for a partition or a loop, RAM or device-mapper device: adding a disk and its partitions
 * would count every byte twice.
 */
export function isWholeDisk(name: string): boolean {
    // nvme0n1 (its partitions are nvme0n1p1), sda / vda / hda / xvda, mmcblk0.
    return /^nvme\d+n\d+$/.test(name) || /^(sd|vd|hd|xvd)[a-z]+$/.test(name) || /^mmcblk\d+$/.test(name);
}

/** The sectors read and written, summed over the whole disks in the text of `/proc/diskstats`. */
export function parseDiskStats(content: string): { readSectors: number; writeSectors: number } {
    let readSectors = 0;
    let writeSectors = 0;
    for (const line of content.split('\n')) {
        // major minor name reads merged sectorsRead ms writes merged sectorsWritten …
        const fields = line.trim().split(/\s+/);
        if (fields.length < 10 || !isWholeDisk(fields[2]!)) continue;
        readSectors += Number.parseInt(fields[5]!, 10) || 0;
        writeSectors += Number.parseInt(fields[9]!, 10) || 0;
    }
    return { readSectors, writeSectors };
}

interface DiskSample {
    readSectors: number;
    writeSectors: number;
    at: number;
}

/** Reads the machine's figures. It remembers the last sample: a CPU or disk rate is the change since then. */
export class SystemSampler {
    private cpus: CpuTimes[] | null = null;
    private disk: DiskSample | null = null;
    private readonly diskPath: string;

    /** @param diskPath A folder on the disk to report (the data folder). */
    constructor(diskPath: string) {
        this.diskPath = diskPath;
    }

    public async sample(): Promise<SystemStats> {
        const times: CpuTimes[] = os.cpus().map(({ times }) => ({ user: times.user, nice: times.nice, sys: times.sys, idle: times.idle, irq: times.irq }));
        // The first sample has nothing to compare with: every core reads 0.
        const previous = this.cpus;
        const perCore = times.map((core, i) => (previous?.length === times.length ? cpuCorePercent(previous[i]!, core) : 0));
        this.cpus = times;

        const totalBytes = os.totalmem();
        const { usedBytes, totalBytes: diskTotal } = this.diskUsage();
        const { readMBs, writeMBs } = await this.diskThroughput();
        return {
            cpu: {
                overallPercent: perCore.length > 0 ? Math.round(perCore.reduce((sum, percent) => sum + percent, 0) / perCore.length) : 0,
                coreCount: perCore.length,
                activeCores: perCore.filter((percent) => percent > 5).length,
                perCore
            },
            ram: { usedBytes: totalBytes - os.freemem(), totalBytes },
            disk: { usedBytes, totalBytes: diskTotal, readMBs, writeMBs }
        };
    }

    private diskUsage(): { usedBytes: number; totalBytes: number } {
        try {
            const stat = fs.statfsSync(this.diskPath);
            const total = Number(stat.blocks) * Number(stat.bsize);
            return { usedBytes: total - Number(stat.bavail) * Number(stat.bsize), totalBytes: total };
        } catch {
            return { usedBytes: 0, totalBytes: 0 };
        }
    }

    /** MB/s since the last sample, from `/proc/diskstats` (Linux only; null elsewhere and on the first sample). */
    private async diskThroughput(): Promise<{ readMBs: number | null; writeMBs: number | null }> {
        let sample: DiskSample | null = null;
        if (process.platform === 'linux') {
            try {
                sample = { ...parseDiskStats(await fs.promises.readFile('/proc/diskstats', 'utf8')), at: Date.now() };
            } catch {
                // Not readable: no figures.
            }
        }
        const previous = this.disk;
        this.disk = sample ?? previous;
        if (!sample || !previous) return { readMBs: null, writeMBs: null };
        const seconds = (sample.at - previous.at) / 1000;
        if (seconds <= 0) return { readMBs: null, writeMBs: null };
        const rate = (sectors: number) => Math.max(0, (sectors * 512) / seconds / 1024 ** 2);
        return { readMBs: rate(sample.readSectors - previous.readSectors), writeMBs: rate(sample.writeSectors - previous.writeSectors) };
    }
}
