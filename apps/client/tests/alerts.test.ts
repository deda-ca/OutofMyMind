import { describe, expect, it } from 'vitest';
import type { Notification } from '@jarvis/api';

import { applyNotification, isRinging, spokenText } from '../src/alerts.ts';

// The Jarvis screen's alerts (docs/notifications.md, The Jarvis screen): what pops up, what goes, what chimes and rings.

function notification(change: Partial<Notification> = {}): Notification {
    return {
        _id: 1,
        createdAt: '2026-12-01T10:00:00.000Z',
        title: 'Oven',
        text: 'Time is up.',
        repeat: { every: 60_000, times: 15 },
        ring: true,
        snooze: 300_000,
        round: 0,
        away: false,
        source: { kind: 'schedule', id: 3 },
        status: 'sending',
        sends: [],
        nextAt: null,
        endedAt: null,
        acknowledgedVia: null,
        ...change
    };
}

describe('alerts', () => {
    it('shows a ringing one, which rings (no chime) until it is stopped or snoozed', () => {
        const shown = applyNotification([], notification());
        expect(shown).toEqual({ list: [notification()], chime: false, fresh: true });
        expect(isRinging(shown.list)).toBe(true);
        // Sent again: updated, still one.
        const again = applyNotification(shown.list, notification({ status: 'waiting', sends: [{ at: 'x', channel: 'screen', ok: true }] }));
        expect(again.list).toHaveLength(1);
        expect(again.chime).toBe(false);
        for (const status of ['acknowledged', 'snoozed', 'cancelled', 'expired'] as const) {
            const gone = applyNotification(again.list, notification({ status }));
            expect(gone.list).toEqual([]);
            expect(isRinging(gone.list)).toBe(false);
        }
    });

    it('chimes for a new reminder, and again when it is sent again', () => {
        const reminder = notification({ _id: 2, ring: false, repeat: null });
        const shown = applyNotification([], reminder);
        expect(shown.chime).toBe(true);
        expect(isRinging(shown.list)).toBe(false);
        const repeating = notification({ _id: 3, ring: false });
        const first = applyNotification([], repeating);
        const second = applyNotification(first.list, { ...repeating, status: 'waiting', sends: [{ at: 'x', channel: 'screen', ok: true }] });
        expect(second.chime).toBe(true);
        expect(applyNotification(second.list, { ...repeating, status: 'waiting', sends: [{ at: 'x', channel: 'screen', ok: true }] }).chime).toBe(false);
    });

    it('ignores one that ended and was never shown', () => {
        expect(applyNotification([], notification({ status: 'acknowledged' }))).toEqual({ list: [], chime: false, fresh: false });
    });

    it('reads the title, without its icon, then the text', () => {
        expect(spokenText(notification({ title: '⏲ Tea', text: '5 minutes are up.' }))).toBe('Tea. 5 minutes are up.');
        expect(spokenText(notification({ title: '', text: 'Call Sam' }))).toBe('Call Sam');
    });
});
