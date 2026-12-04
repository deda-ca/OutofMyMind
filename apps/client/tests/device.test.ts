import { describe, expect, it } from 'vitest';
import { expired, qrImage, timeLeft } from '../src/pages/ai/common/device.ts';
import { bubbleFollows, pageFollows } from '../src/last-conversation.ts';

describe('AI → Devices', () => {
    it('counts a code’s time left down to 0:00', () => {
        const now = Date.parse('2026-12-04T10:00:00Z');
        expect(timeLeft('2026-12-04T10:10:00Z', now)).toBe('10:00');
        expect(timeLeft('2026-12-04T10:00:05.200Z', now)).toBe('0:06');
        expect(timeLeft('2026-12-04T09:59:00Z', now)).toBe('0:00');
        expect(expired('2026-12-04T10:00:00Z', now)).toBe(true);
        expect(expired('2026-12-04T10:00:01Z', now)).toBe(false);
    });

    it('draws a QR code here, as an SVG image', async () => {
        const image = await qrImage('jarvis://pair?host=jarvis.example.com&code=123456');
        expect(image.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
        expect(decodeURIComponent(image.slice(image.indexOf(',') + 1))).toContain('<svg');
    });
});

describe('following the last conversation opened', () => {
    it('moves Conversations only from the previous one, and never while typing or writing', () => {
        const idle = { showing: 1, sending: false, typing: false };
        expect(pageFollows(idle, 1, 2)).toBe(true);
        expect(pageFollows(idle, 1, null)).toBe(true);
        expect(pageFollows({ ...idle, showing: null }, null, 2)).toBe(true);
        // Reading another on purpose.
        expect(pageFollows({ ...idle, showing: 3 }, 1, 2)).toBe(false);
        expect(pageFollows({ ...idle, typing: true }, 1, 2)).toBe(false);
        expect(pageFollows({ ...idle, sending: true }, 1, 2)).toBe(false);
        // Already there, or nothing changed.
        expect(pageFollows({ ...idle, showing: 2 }, 1, 2)).toBe(false);
        expect(pageFollows(idle, 1, 1)).toBe(false);
    });

    it('moves the bubble unless a reply is being written', () => {
        expect(bubbleFollows({ showing: 3, sending: false }, 1, 2)).toBe(true);
        expect(bubbleFollows({ showing: 1, sending: false }, 1, null)).toBe(true);
        expect(bubbleFollows({ showing: 1, sending: true }, 1, 2)).toBe(false);
        expect(bubbleFollows({ showing: 2, sending: false }, 1, 2)).toBe(false);
    });
});
