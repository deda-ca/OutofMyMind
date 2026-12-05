import { describe, expect, test } from 'vitest';
import type { MemoryUsageCollection, MemoryUsageView } from '@jarvis/api';
import { collectionRows, databaseEstimate, heldTotals, historyMinutes, memoryLines, memoryRows, sparkline } from '../src/pages/system/common/memory-usage.ts';

const M = 1024 ** 2;

const collection = (name: string, records: number, held: number, heldBodyBytes: number, load: 'start' | 'demand' = 'start'): MemoryUsageCollection => ({ name, load, records, held, heldBodyBytes });

function view(overrides: Partial<MemoryUsageView> = {}): MemoryUsageView {
    return {
        machine: { totalBytes: 1000 * M, availableBytes: 600 * M, usedBytes: 400 * M, availableExact: true, swap: null },
        server: { pid: 1, rssBytes: 200 * M, heapUsedBytes: 80 * M, heapTotalBytes: 100 * M, externalBytes: 10 * M, arrayBuffersBytes: 4 * M },
        processes: [
            { kind: 'engine', id: 'llama', name: 'llama.cpp', count: 1, rssBytes: 300 * M, fileBytes: 250 * M },
            { kind: 'other', id: null, name: 'node', count: 2, rssBytes: 50 * M, fileBytes: 0 }
        ],
        jarvisBytes: 550 * M,
        database: { fileBytes: 5 * M, records: 10, versions: 20, changes: 15, changeBodies: 3, indexBytes: 1000, collections: [] },
        history: [],
        sampleSeconds: 60,
        ...overrides
    };
}

describe('memoryRows', () => {
    test('the server and each process, biggest first', () => {
        expect(memoryRows(view()).map((row) => [row.kind, row.name, row.rssBytes / M, row.fileBytes])).toEqual([
            ['engine', 'llama.cpp', 300, 250 * M],
            ['server', '', 200, null],
            ['other', 'node', 50, 0]
        ]);
    });

    test('only the server where processes are not known', () => {
        expect(memoryRows(view({ processes: null })).map((row) => row.kind)).toEqual(['server']);
    });
});

describe('the database', () => {
    const collections = [collection('app.todo', 5, 5, 1000), collection('app.message', 900, 0, 0, 'demand'), collection('app.empty', 0, 0, 0), collection('app.note', 2, 2, 3000)];

    test('heldTotals adds the held records and their size in the file', () => {
        expect(heldTotals(collections)).toEqual({ held: 7, bodyBytes: 4000 });
    });

    test('databaseEstimate is the index and the held records at 2 to 3 times their size', () => {
        expect(databaseEstimate({ ...view().database, indexBytes: 500, collections })).toEqual({ low: 500 + 8000, high: 500 + 12000 });
    });

    test('collectionRows leaves out the empty ones, the most held first', () => {
        expect(collectionRows(collections).map((item) => item.name)).toEqual(['app.note', 'app.todo', 'app.message']);
    });
});

describe('sparkline', () => {
    test('spreads the points evenly, 0 at the bottom and the max at the top', () => {
        expect(sparkline([0, 50, 100], 100, 200, 40)).toBe('0,40 100,20 200,0');
    });

    test('keeps a value past the max at the top', () => {
        expect(sparkline([150, 0], 100, 10, 10)).toBe('0,0 10,10');
    });

    test('is empty with fewer than two values or no max', () => {
        expect(sparkline([5], 100, 10, 10)).toBe('');
        expect(sparkline([1, 2], 0, 10, 10)).toBe('');
    });

    test('memoryLines puts both lines on the machine total, and historyMinutes is their span', () => {
        const history = [
            { at: '2026-12-05T10:00:00.000Z', machineUsedBytes: 500 * M, jarvisBytes: 100 * M },
            { at: '2026-12-05T10:30:00.000Z', machineUsedBytes: 1000 * M, jarvisBytes: 0 }
        ];
        expect(memoryLines(history, 1000 * M, 100, 10)).toEqual({ machine: '0,5 100,0', jarvis: '0,9 100,10' });
        expect(historyMinutes(history)).toBe(30);
        expect(historyMinutes(history.slice(0, 1))).toBe(0);
    });
});
