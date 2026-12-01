import { describe, expect, it, vi } from 'vitest';
import type { Attachment } from '@jarvis/api';
import { createImageCache } from '../src/pages/assistant/common/attachment-images.ts';

const image = (id: number): Attachment => ({ _id: id, name: `${id}.png`, type: 'image/png', size: 4, kind: 'image', createdAt: '2026-11-30T12:00:00.000Z' });

describe('createImageCache', () => {
    it('fetches each image once, tries a failed one again, and frees them all', async () => {
        let made = 0;
        vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => `blob:${++made}`), revokeObjectURL: vi.fn() });
        let fail = true;
        const load = vi.fn(async (id: number) => {
            if (id === 2 && fail) throw new Error('offline');
            return new ArrayBuffer(4);
        });
        const images = createImageCache(load);
        expect(await images.url(image(1))).toBe('blob:1');
        expect(await images.url(image(1))).toBe('blob:1');
        expect(load).toHaveBeenCalledTimes(1);

        await expect(images.url(image(2))).rejects.toThrow('offline');
        fail = false;
        expect(await images.url(image(2))).toBe('blob:2');

        images.clear();
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
        expect(await images.url(image(1))).toBe('blob:3');
        vi.unstubAllGlobals();
    });
});
