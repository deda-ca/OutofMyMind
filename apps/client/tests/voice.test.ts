import { describe, expect, it } from 'vitest';
import { VOICE_NAME, bytesToBase64, fileToBase64, megabytes } from '../src/pages/ai/common/voice.ts';

describe('voice form', () => {
    it('reads bytes as base64, also past one slice', async () => {
        expect(bytesToBase64(new Uint8Array([82, 73, 70, 70]))).toBe('UklGRg==');
        const big = new Uint8Array(100_000).map((_, index) => index % 251);
        expect(bytesToBase64(big)).toBe(Buffer.from(big).toString('base64'));
        expect(await fileToBase64(new Blob([new Uint8Array([1, 2, 3])]))).toBe('AQID');
    });

    it('takes the names the server takes', () => {
        expect(['jarvis', 'Zoe Bright', 'male-tz_calm', '9lives'].every((name) => VOICE_NAME.test(name))).toBe(true);
        expect(['', ' lead', '../up', 'a/b', 'x'.repeat(41), 'dot.wav'].some((name) => VOICE_NAME.test(name))).toBe(false);
        expect(megabytes(5 * 1024 * 1024)).toBe('5.0');
    });
});
