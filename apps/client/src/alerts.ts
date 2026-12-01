import { computed, reactive } from 'vue';
import type { Notification } from '@jarvis/api';

import { api } from './api/index.ts';
import { Beeper } from './beeper.ts';

// The Jarvis screen's side of notifications (docs/notifications.md, The Jarvis screen): this screen keeps the app-wide
// event stream open while someone is signed in; notifications pop up (AlertStack), a ringing one beeps until it is
// stopped or snoozed (here or anywhere else), and pages that show notifications or schedules reload when told.

/** The screen's alerts: the notifications to show now, newest last. */
export const alerts = reactive({ list: [] as Notification[], connected: false });

/** How many are waiting for ✓ Got it or ⏹ Stop: the menu's badge. */
export const waitingCount = computed(() => alerts.list.filter((item) => item.repeat !== null).length);

const beeper = new Beeper();
/** Whether the browser is keeping the sound off until the page is clicked. */
export const sound = beeper.state;

type Listener = () => void;
const listeners = { notification: new Set<Listener>(), schedule: new Set<Listener>() };

/** Calls `listener` when notifications (or schedules) change; returns how to stop. For pages that list them. */
export function onScreenEvent(type: 'notification' | 'schedule', listener: Listener): () => void {
    listeners[type].add(listener);
    return () => listeners[type].delete(listener);
}

/** Whether a notification is shown: being sent or waiting for ✓ Got it (a one-off, until it is closed here). */
function shown(notification: Notification): boolean {
    return notification.status === 'sending' || notification.status === 'waiting';
}

/**
 * A notification from the stream, applied to the alerts: shown or updated while it is being sent or waiting, removed
 * once it ended or was snoozed. `chime` says whether it is new, or a reminder sent again (a ringing one beeps instead).
 */
export function applyNotification(list: Notification[], notification: Notification): { list: Notification[]; chime: boolean } {
    const at = list.findIndex((item) => item._id === notification._id);
    if (!shown(notification)) return { list: at < 0 ? list : list.filter((item) => item._id !== notification._id), chime: false };
    if (at < 0) return { list: [...list, notification], chime: !notification.ring };
    const before = list[at]!;
    const next = [...list];
    next[at] = notification;
    return { list: next, chime: !notification.ring && notification.sends.length > before.sends.length };
}

/** Whether any alert is ringing: a timer or alarm still waiting for ⏹ Stop. */
export function isRinging(list: Notification[]): boolean {
    return list.some((item) => item.ring && shown(item));
}

function apply(notification: Notification): void {
    const { list, chime } = applyNotification(alerts.list, notification);
    alerts.list = list;
    if (chime) beeper.chime();
    beeper.ringing(isRinging(list));
    for (const listener of listeners.notification) listener();
}

/** Closes an alert on this screen only (a one-off reminder: nothing to acknowledge). */
export function closeAlert(id: number): void {
    alerts.list = alerts.list.filter((item) => item._id !== id);
    beeper.ringing(isRinging(alerts.list));
}

/** ⏹ Stop or ✓ Got it: acknowledged everywhere. The stream then tells every screen. */
export async function acknowledgeAlert(id: number): Promise<void> {
    closeAlert(id);
    await api.notification.acknowledge(id);
}

/** 💤 Snooze: it comes again after its snooze length, everywhere. */
export async function snoozeAlert(id: number): Promise<void> {
    closeAlert(id);
    await api.notification.snooze(id);
}

/** Lets the browser play sound: called from a click (browsers keep audio off until the page is used). */
export function enableSound(): void {
    beeper.unlock();
}

let abort: AbortController | null = null;

/** Opens the stream and keeps it open (reconnecting, after a growing wait on failures) until `stopAlerts`. */
export function startAlerts(): void {
    if (abort) return;
    const controller = new AbortController();
    abort = controller;
    beeper.listen();
    void (async () => {
        let wait = 1000;
        while (!controller.signal.aborted) {
            try {
                await api.system.events(
                    {
                        // What is still open follows: start from it, so nothing stale stays up.
                        ready: () => {
                            alerts.connected = true;
                            alerts.list = alerts.list.filter((item) => item.repeat === null);
                            wait = 1000;
                        },
                        notification: apply,
                        schedule: () => {
                            for (const listener of listeners.schedule) listener();
                        }
                    },
                    controller.signal
                );
            } catch {
                wait = Math.min(wait * 2, 30_000);
            }
            alerts.connected = false;
            if (controller.signal.aborted) break;
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
    })();
}

/** Closes the stream and silences everything: signing out. */
export function stopAlerts(): void {
    abort?.abort();
    abort = null;
    alerts.list = [];
    alerts.connected = false;
    beeper.ringing(false);
    beeper.unlisten();
}
