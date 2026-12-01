import { describe, expect, it } from 'vitest';

import { SystemSampler, cpuCorePercent, isWholeDisk, parseDiskStats } from '../../src/utility/system-stats.ts';

describe('cpuCorePercent', () => {
    const base = { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 };

    it('is the share of ticks that were not idle', () => {
        expect(cpuCorePercent(base, { ...base, user: 150, idle: 900 })).toBe(50);
        expect(cpuCorePercent(base, { ...base, idle: 950 })).toBe(0);
        expect(cpuCorePercent(base, { ...base, user: 200 })).toBe(100);
    });

    it('is 0 when no ticks passed or the counters went backwards', () => {
        expect(cpuCorePercent(base, base)).toBe(0);
        expect(cpuCorePercent(base, { ...base, idle: 0, user: 0 })).toBe(0);
    });
});

describe('isWholeDisk', () => {
    it('counts disks, not their partitions or pseudo devices', () => {
        for (const name of ['nvme0n1', 'nvme12n1', 'sda', 'sdaa', 'vda', 'xvda', 'mmcblk0']) expect(isWholeDisk(name), name).toBe(true);
        for (const name of ['nvme0n1p1', 'sda1', 'vda2', 'mmcblk0p1', 'loop0', 'ram0', 'dm-0', 'sr0']) expect(isWholeDisk(name), name).toBe(false);
    });
});

describe('parseDiskStats', () => {
    it('sums the sectors of whole disks only', () => {
        const content = [
            '   8       0 sda 100 0 2000 50 40 0 800 20 0 10 70',
            '   8       1 sda1 90 0 1900 40 30 0 700 10 0 10 50',
            ' 259       0 nvme0n1 10 0 300 5 20 0 400 8 0 3 13',
            ' 259       1 nvme0n1p1 9 0 290 4 19 0 390 7 0 3 11',
            '   7       0 loop0 1 0 8 0 0 0 0 0 0 0 0',
            'short line',
            ''
        ].join('\n');
        expect(parseDiskStats(content)).toEqual({ readSectors: 2300, writeSectors: 1200 });
    });
});

describe('SystemSampler', () => {
    it('reads the machine, with no rates on the first sample', async () => {
        const sampler = new SystemSampler(process.cwd());
        const first = await sampler.sample();
        expect(first.cpu.coreCount).toBeGreaterThan(0);
        expect(first.cpu.perCore).toHaveLength(first.cpu.coreCount);
        expect(first.cpu.perCore.every((percent) => percent === 0)).toBe(true);
        expect(first.ram.totalBytes).toBeGreaterThan(first.ram.usedBytes);
        expect(first.disk.totalBytes).toBeGreaterThan(0);
        expect(first.disk.readMBs).toBeNull();

        const second = await sampler.sample();
        for (const percent of second.cpu.perCore) expect(percent).toBeGreaterThanOrEqual(0);
        if (process.platform === 'linux') expect(second.disk.readMBs).not.toBeNull();
    });

    it('reports no disk for a folder that does not exist', async () => {
        const { disk } = await new SystemSampler('/no/such/folder').sample();
        expect(disk).toMatchObject({ usedBytes: 0, totalBytes: 0 });
    });
});
