import { describe, expect, test } from 'vitest';
import { waitForRestart } from '../src/pages/system/common/restart.ts';

// Waiting for the server to come back after "Restart server" (docs/restart.md), on a fake clock.

/** A clock that moves only when the wait sleeps. */
function clock() {
    let time = 0;
    return { now: () => time, sleep: async (ms: number) => void (time += ms) };
}

describe('waitForRestart', () => {
    test('done once /health reports another start time, the server being down in between', async () => {
        const answers: (string | Error)[] = ['old', new Error('down'), new Error('down'), 'new'];
        let calls = 0;
        const health = async () => {
            const answer = answers[calls++]!;
            if (answer instanceof Error) throw answer;
            return { startedAt: answer };
        };
        expect(await waitForRestart(health, 'old', { ...clock(), pollMs: 1000 })).toBe(true);
        expect(calls).toBe(4);
    });

    test('an answer without a start time (told to someone not signed in) is not the restart', async () => {
        const answers: { startedAt?: string }[] = [{}, { startedAt: 'old' }, { startedAt: 'new' }];
        let calls = 0;
        const health = async () => answers[calls++]!;
        expect(await waitForRestart(health, 'old', { ...clock(), pollMs: 1000 })).toBe(true);
        expect(calls).toBe(3);
    });

    test('gives up after the timeout', async () => {
        let calls = 0;
        const health = async () => {
            calls++;
            return { startedAt: 'old' };
        };
        expect(await waitForRestart(health, 'old', { ...clock(), timeoutMs: 10_000, pollMs: 1000 })).toBe(false);
        expect(calls).toBe(10);
    });
});
