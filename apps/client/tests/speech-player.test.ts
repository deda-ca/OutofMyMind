import { describe, expect, it } from 'vitest';
import { pcmChannels } from '../src/pages/assistant/common/speech-player.ts';

/** Base64 of 16-bit little-endian samples. */
function base64(samples: number[]): string {
    const bytes = new Uint8Array(new Int16Array(samples).buffer);
    return btoa(String.fromCharCode(...bytes));
}

describe('pcmChannels', () => {
    it('reads 16-bit PCM as samples from -1 to 1', () => {
        expect([...pcmChannels(base64([0, 16384, -32768, 32767]), 1)[0]!]).toEqual([0, 0.5, -1, 32767 / 32768]);
    });

    it('splits interleaved channels, and drops a half frame', () => {
        const [left, right] = pcmChannels(base64([1, -1, 2, -2, 3]), 2);
        expect([...left!].map((sample) => sample * 32768)).toEqual([1, 2]);
        expect([...right!].map((sample) => sample * 32768)).toEqual([-1, -2]);
    });
});
