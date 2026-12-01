import { describe, expect, it } from 'vitest';
import type { Notification } from '@jarvis/api';

import { canSnooze, intervalText, isOpen, sendCount } from '../src/pages/assistant/common/notification.ts';

// The Notifications screen's helpers (docs/notifications.md).

function notification(change: Partial<Notification> = {}): Notification {
    return {
        _id: 1,
        createdAt: '2026-12-01T10:00:00.000Z',
        title: '',
        text: 'Hi',
        repeat: { every: 300_000, times: 12 },
        ring: false,
        snooze: null,
        round: 0,
        away: false,
        source: { kind: 'system' },
        status: 'waiting',
        sends: [],
        nextAt: null,
        endedAt: null,
        acknowledgedVia: null,
        ...change
    };
}

describe('notification helpers', () => {
    it('writes an interval briefly', () => {
        expect(intervalText(60_000)).toBe('1 min');
        expect(intervalText(5 * 60_000)).toBe('5 min');
        expect(intervalText(3_600_000)).toBe('1 h');
        expect(intervalText(90 * 60_000)).toBe('1 h 30 min');
        expect(intervalText(86_400_000)).toBe('1 day');
    });

    it('counts sends once a round, failed ones included', () => {
        const at = '2026-12-01T10:00:00.000Z';
        expect(sendCount(notification())).toBe(0);
        expect(
            sendCount(
                notification({
                    sends: [
                        { at, channel: 'telegram', ok: true },
                        { at, channel: 'telegram', ok: false, error: 'offline' }
                    ]
                })
            )
        ).toBe(2);
    });

    it('can act on a notification only while it is waiting or sending', () => {
        expect(isOpen(notification())).toBe(true);
        expect(isOpen(notification({ status: 'sending' }))).toBe(true);
        for (const status of ['delivered', 'failed', 'acknowledged', 'expired', 'cancelled'] as const) expect(isOpen(notification({ status }))).toBe(false);
    });

    it('counts the sends of this round only, after a snooze', () => {
        const at = '2026-12-01T10:00:00.000Z';
        const sends = [1, 2, 3].map(() => ({ at, channel: 'telegram', ok: true }));
        expect(sendCount(notification({ sends, round: 2 }))).toBe(1);
    });

    it('offers Snooze on one that rings or has a snooze, until it is snoozed', () => {
        expect(canSnooze(notification())).toBe(false);
        expect(canSnooze(notification({ ring: true }))).toBe(true);
        expect(canSnooze(notification({ snooze: 300_000 }))).toBe(true);
        expect(canSnooze(notification({ ring: true, status: 'snoozed' }))).toBe(false);
        expect(isOpen(notification({ status: 'snoozed' }))).toBe(true);
    });
});
