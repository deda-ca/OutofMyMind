import { describe, expect, it } from 'vitest';

import { groupProcesses, parseMeminfo, parseProcStat, parseProcStatus, type ProcStat } from '../../src/utility/memory-stats.ts';

const KB = 1024;

describe('parseMeminfo', () => {
    it('reads the total, MemAvailable and swap, in bytes', () => {
        const text = [
            'MemTotal:       127341696 kB',
            'MemFree:        43940068 kB',
            'MemAvailable:   99772032 kB',
            'Buffers:         1225816 kB',
            'Cached:         55100156 kB',
            'Active(anon):   22696708 kB',
            'SwapTotal:       8388604 kB',
            'SwapFree:        8000000 kB',
            'HugePages_Total:       0',
            ''
        ].join('\n');
        expect(parseMeminfo(text)).toEqual({
            totalBytes: 127341696 * KB,
            availableBytes: 99772032 * KB,
            availableExact: true,
            swap: { totalBytes: 8388604 * KB, usedBytes: (8388604 - 8000000) * KB }
        });
    });

    it('falls back to MemFree on an old kernel, and says so', () => {
        expect(parseMeminfo('MemTotal: 1000 kB\nMemFree: 200 kB\n')).toEqual({ totalBytes: 1000 * KB, availableBytes: 200 * KB, availableExact: false, swap: null });
    });

    it('is null without MemTotal', () => {
        expect(parseMeminfo('')).toBeNull();
        expect(parseMeminfo('nonsense\n')).toBeNull();
    });
});

describe('parseProcStat', () => {
    it('reads the pid, name, parent and process group', () => {
        expect(parseProcStat('881736 (cat) R 881734 881736 881734 0 -1 4194304 493 0 0 0')).toEqual({ pid: 881736, comm: 'cat', ppid: 881734, pgrp: 881736 });
    });

    it('takes a name with spaces and parentheses whole', () => {
        expect(parseProcStat('42 (llama (server) x) S 1 42 42 0 -1')).toEqual({ pid: 42, comm: 'llama (server) x', ppid: 1, pgrp: 42 });
    });

    it('is null for text it cannot read', () => {
        expect(parseProcStat('')).toBeNull();
        expect(parseProcStat('12 (x)')).toBeNull();
    });
});

describe('parseProcStatus', () => {
    it('reads VmRSS and RssFile, in bytes', () => {
        const text = 'Name:\tllama-server\nVmPeak:\t 9000 kB\nVmRSS:\t    7604 kB\nRssAnon:\t    1860 kB\nRssFile:\t    5744 kB\nRssShmem:\t       0 kB\n';
        expect(parseProcStatus(text)).toEqual({ rssBytes: 7604 * KB, fileBytes: 5744 * KB });
    });

    it('is zero for a kernel thread, which has no VmRSS', () => {
        expect(parseProcStatus('Name:\tkthreadd\nState:\tS (sleeping)\n')).toEqual({ rssBytes: 0, fileBytes: 0 });
    });
});

describe('groupProcesses', () => {
    const proc = (pid: number, comm: string, ppid: number, pgrp = pid): ProcStat => ({ pid, comm, ppid, pgrp });
    const SELF = 100;
    const all = [
        proc(1, 'systemd', 0),
        proc(100, 'node', 1),
        // An engine this server started: detached, the leader of its own group, a wrapper with a child.
        proc(200, 'sh', 100, 200),
        proc(201, 'llama-server', 200, 200),
        // An engine an earlier Jarvis started: its parent is init now.
        proc(300, 'basalt', 1, 300),
        proc(301, 'python3', 300, 300),
        // Jarvis's other children: two MCP servers, and a browser with a child of its own.
        proc(400, 'node', 100, 100),
        proc(401, 'node', 100, 100),
        proc(500, 'chrome', 100, 100),
        proc(501, 'chrome', 500, 100),
        // Not Jarvis's.
        proc(600, 'firefox', 1)
    ];

    it('gives each engine its whole group, and the other children by name', () => {
        const groups = groupProcesses(all, SELF, [
            { id: 'llama', name: 'llama.cpp', pid: 200 },
            { id: 'basalt', name: 'Basalt', pid: 300 }
        ]);
        expect(groups).toEqual([
            { kind: 'engine', id: 'llama', name: 'llama.cpp', pids: [200, 201] },
            { kind: 'engine', id: 'basalt', name: 'Basalt', pids: [300, 301] },
            { kind: 'other', id: null, name: 'chrome', pids: [500, 501] },
            { kind: 'other', id: null, name: 'node', pids: [400, 401] }
        ]);
    });

    it('leaves out an engine whose process is gone, and the server itself', () => {
        const groups = groupProcesses(all, SELF, [{ id: 'gone', name: 'Gone', pid: 999 }]);
        expect(groups.map((group) => group.name)).toEqual(['chrome', 'llama-server', 'node', 'sh']);
        expect(groups.flatMap((group) => group.pids)).not.toContain(SELF);
    });
});
