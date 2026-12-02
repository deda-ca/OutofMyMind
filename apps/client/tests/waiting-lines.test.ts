import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCallView } from '@jarvis/api';
import { DEFAULT_WAIT, WaitingLines, nextInPool, type WaitKind, type WaitStage } from '../src/components/waiting-lines.ts';

// Waiting lines (docs/voices.md): what is said while a spoken reply hasn't started, on a fake clock.

let said: string[];
let sounding: boolean;
let open: boolean;

function make() {
    said = [];
    sounding = false;
    open = true;
    return new WaitingLines({
        times: () => DEFAULT_WAIT,
        line: (kind: WaitKind, stage: WaitStage, tool: string | null) => `${kind}:${stage}${tool ? `:${tool}` : ''}`,
        say: async (text, current) => {
            if (current()) said.push(text);
        },
        open: () => open,
        sounding: () => sounding,
        now: () => Date.now()
    });
}

const call = (id: string, status: 'running' | 'done', providerName = 'Schedule'): ToolCallView =>
    ({ id, round: 1, at: 0, provider: 'schedule', tool: 'list', args: '{}', result: '', isError: false, durationMs: 0, providerName, providerIcon: '📅', status }) as ToolCallView;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('waiting lines', () => {
    it('while the model thinks: 4 s, 8 s, 15 s, then every 20 s', async () => {
        const lines = make();
        lines.start();
        await vi.advanceTimersByTimeAsync(3999);
        expect(said).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(said).toEqual(['thinking:first']);
        await vi.advanceTimersByTimeAsync(4000);
        expect(said).toEqual(['thinking:first', 'thinking:second']);
        await vi.advanceTimersByTimeAsync(7000);
        expect(said.at(-1)).toBe('thinking:third');
        await vi.advanceTimersByTimeAsync(20_000);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(said.slice(3)).toEqual(['thinking:every', 'thinking:every']);
    });

    it('a tool has its own clock, from its start, and its lines name it; when it ends the model thinks again', async () => {
        const lines = make();
        lines.start();
        await vi.advanceTimersByTimeAsync(1000);
        lines.tools([call('a', 'running')]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(said).toEqual(['tool:first:Schedule']);
        await vi.advanceTimersByTimeAsync(4000);
        expect(said.at(-1)).toBe('tool:second:Schedule');
        lines.tools([call('a', 'done')]);
        await vi.advanceTimersByTimeAsync(4000);
        expect(said.at(-1)).toBe('thinking:first');
    });

    it('never within 4 s of the last line, nor over a sound; held past a stage, the later one is said', async () => {
        const lines = make();
        lines.start();
        lines.tools([call('a', 'running')]);
        await vi.advanceTimersByTimeAsync(2000);
        lines.tools([call('a', 'done'), call('b', 'running', 'Files')]);
        // Files' first line is due at 2 s, but the last line was just said: it waits for the gap.
        await vi.advanceTimersByTimeAsync(3999);
        expect(said).toEqual(['tool:first:Schedule']);
        await vi.advanceTimersByTimeAsync(1);
        expect(said).toEqual(['tool:first:Schedule', 'tool:first:Files']);
        sounding = true;
        await vi.advanceTimersByTimeAsync(8000);
        expect(said).toHaveLength(2);
        sounding = false;
        await vi.advanceTimersByTimeAsync(500);
        // 12 s into Files: its third stage, not the second it passed.
        expect(said.at(-1)).toBe('tool:third:Files');
    });

    it('stops once the reply is heard, until a tool starts; and when the reply ends or isn’t followed', async () => {
        const lines = make();
        lines.start();
        lines.answered();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(said).toEqual([]);
        lines.tools([call('a', 'running')]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(said).toEqual(['tool:first:Schedule']);
        lines.end();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(said).toHaveLength(1);

        const followed = make();
        followed.start();
        open = false;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(said).toEqual([]);
    });
});

describe('a pool', () => {
    it('goes round in a shuffled order, none again before the rest, and a new round doesn’t start with the last', () => {
        const kept = new Map<string, string>();
        const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
        const first = Array.from({ length: 10 }, () => nextInPool('test', 10, storage));
        expect([...first].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        const second = Array.from({ length: 10 }, () => nextInPool('test', 10, storage));
        expect([...second].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(second[0]).not.toBe(first[9]);
        // A pool that changed size starts a new order.
        expect(nextInPool('test', 3, storage)).toBeLessThan(3);
    });
});
