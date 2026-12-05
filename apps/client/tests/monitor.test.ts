import { describe, expect, test } from 'vitest';
import { figureWidth, formatPcie, formatUsage, formatUsageExact, loadTheme, monitorGauges, nextMonitorMode, percentOf, readMonitorMode } from '../src/pages/system/common/monitor.ts';

describe('formatUsage', () => {
    const G = 1024 ** 3;
    test('in G, with one decimal under 10', () => {
        expect(formatUsage(9.6 * G, 24 * G)).toBe('9.6/24G');
        expect(formatUsage(12.4 * G, 31.3 * G)).toBe('12/31G');
        expect(formatUsage(0, 8 * G)).toBe('0/8G');
    });
    test('in T from 1 TiB, the used in G while it is under 1 TiB', () => {
        expect(formatUsage(410 * G, 1.8 * 1024 * G)).toBe('410G/1.8T');
        expect(formatUsage(1.2 * 1024 * G, 3.6 * 1024 * G)).toBe('1.2/3.6T');
    });
    test('a dash without a total', () => {
        expect(formatUsage(5, 0)).toBe('–');
        expect(formatUsage(Number.NaN, 8 * G)).toBe('–');
    });
});

describe('formatUsageExact', () => {
    const G = 1024 ** 3;
    test('two decimals, each in its own unit', () => {
        expect(formatUsageExact(11.236 * G, 15.994 * G)).toBe('11.24G / 15.99G');
        expect(formatUsageExact(410.5 * G, 1.8 * 1024 * G)).toBe('410.50G / 1.80T');
    });
    test('a dash without a total', () => {
        expect(formatUsageExact(5, 0)).toBe('–');
    });
});

describe('figureWidth', () => {
    test('the longest figure, at least 3', () => {
        expect(figureWidth(['9.6/24G', '37%'])).toBe('7ch');
        expect(figureWidth(['5%'])).toBe('3ch');
    });
});

describe('percentOf', () => {
    test('rounds, and stays within 0 to 100', () => {
        expect(percentOf(1, 3)).toBe(33);
        expect(percentOf(5, 4)).toBe(100);
        expect(percentOf(-1, 4)).toBe(0);
    });
    test('is 0 without a total', () => {
        expect(percentOf(5, 0)).toBe(0);
        expect(percentOf(Number.NaN, 10)).toBe(0);
    });
});

test('loadTheme', () => {
    expect(loadTheme(0)).toBe('success');
    expect(loadTheme(49)).toBe('success');
    expect(loadTheme(50)).toBe('warning');
    expect(loadTheme(80)).toBe('warning');
    expect(loadTheme(81)).toBe('danger');
});

test('formatPcie', () => {
    expect(formatPcie(4, 16)).toBe('PCIe 4.0 x16');
    expect(formatPcie(null, 8)).toBe('PCIe x8');
    expect(formatPcie(3, null)).toBe('PCIe 3.0');
    expect(formatPcie(null, null)).toBeNull();
});

test('nextMonitorMode cycles full, mini, gauges, rings', () => {
    expect(nextMonitorMode('full')).toBe('mini');
    expect(nextMonitorMode('mini')).toBe('gauges');
    expect(nextMonitorMode('gauges')).toBe('rings');
    expect(nextMonitorMode('rings')).toBe('full');
});

test('readMonitorMode takes the old docked icon as the gauges', () => {
    const store = new Map<string, string>([['jarvis.monitor.mode', 'docked']]);
    const saved = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => store.get(key) ?? null, setItem: () => undefined }, configurable: true });
    try {
        expect(readMonitorMode()).toBe('gauges');
    } finally {
        Object.defineProperty(globalThis, 'localStorage', { value: saved, configurable: true });
    }
});

describe('monitorGauges', () => {
    const card = (vendor: 'nvidia' | 'amd', index: number, utilizationPct: number | null) => ({ id: `${vendor}:${index}`, vendor, index, name: `${vendor} ${index}`, utilizationPct });

    test('the cards then the CPU, NVIDIA as NV<n>, utilization rounded and kept within 0 to 100', () => {
        const gauges = monitorGauges([card('nvidia', 0, 12.6), card('nvidia', 1, null), card('amd', 0, 140)], 33.4, 'CPU');
        expect(gauges.map((gauge) => [gauge.label, gauge.percent])).toEqual([
            ['NV0', 13],
            ['NV1', null],
            ['AMD', 100],
            ['CPU', 33]
        ]);
    });

    test('several AMD cards are numbered', () => {
        expect(monitorGauges([card('amd', 0, 1), card('amd', 1, 2)], 0, 'CPU').map((gauge) => gauge.label)).toEqual(['AMD0', 'AMD1', 'CPU']);
    });

    test('no card: the CPU alone', () => {
        expect(monitorGauges([], 5, 'CPU')).toEqual([{ key: 'cpu', label: 'CPU', name: 'CPU', percent: 5 }]);
    });
});
