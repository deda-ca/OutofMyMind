import { describe, expect, test } from 'vitest';
import { formatMb, formatPcie, formatRate, loadTheme, percentOf } from '../src/pages/system/common/monitor.ts';

test('formatMb', () => {
    expect(formatMb(812)).toBe('812 MB');
    expect(formatMb(1024)).toBe('1.0 GB');
    expect(formatMb(16303)).toBe('15.9 GB');
    expect(formatMb(-1)).toBe('—');
    expect(formatMb(Number.NaN)).toBe('—');
});

test('formatRate', () => {
    expect(formatRate(null)).toBe('—');
    expect(formatRate(0)).toBe('0.0 MB/s');
    expect(formatRate(3.46)).toBe('3.5 MB/s');
    expect(formatRate(120.4)).toBe('120 MB/s');
    expect(formatRate(2048)).toBe('2.0 GB/s');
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
