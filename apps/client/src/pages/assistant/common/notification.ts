import type { Notification, NotificationSource, NotificationStatus } from '@jarvis/api';
import type { TranslationKey } from '../../../i18n/index.ts';

// What the Notifications screen shows (docs/notifications.md): a status's words and look, how often one repeats, how far
// along it is. No Vue here, so it can be tested on its own.

/** Each status's words. */
export const STATUS_LABEL: Record<NotificationStatus, TranslationKey> = {
    sending: 'assistant.notification.statusSending',
    delivered: 'assistant.notification.statusDelivered',
    failed: 'assistant.notification.statusFailed',
    waiting: 'assistant.notification.statusWaiting',
    snoozed: 'assistant.notification.statusSnoozed',
    acknowledged: 'assistant.notification.statusAcknowledged',
    expired: 'assistant.notification.statusExpired',
    cancelled: 'assistant.notification.statusCancelled'
};

/** Where it came from, in words. */
export const SOURCE_LABEL: Record<NotificationSource['kind'], TranslationKey> = {
    conversation: 'assistant.notification.fromConversation',
    schedule: 'assistant.notification.fromSchedule',
    script: 'assistant.notification.fromScript',
    test: 'assistant.notification.fromTest',
    system: 'assistant.notification.fromSystem'
};

/** Each status's icon and colour theme. */
export const STATUS_LOOK: Record<NotificationStatus, { icon: string; theme: string }> = {
    sending: { icon: 'fa-solid fa-paper-plane', theme: 'theme-secondary' },
    delivered: { icon: 'fa-solid fa-check', theme: 'theme-success' },
    failed: { icon: 'fa-solid fa-triangle-exclamation', theme: 'theme-danger' },
    waiting: { icon: 'fa-solid fa-hourglass-half', theme: 'theme-warning' },
    snoozed: { icon: 'fa-solid fa-moon', theme: 'theme-info' },
    acknowledged: { icon: 'fa-solid fa-check-double', theme: 'theme-success' },
    expired: { icon: 'fa-solid fa-bell-slash', theme: 'theme-danger' },
    cancelled: { icon: 'fa-solid fa-ban', theme: 'theme-secondary' }
};

/** An interval in words: "5 min", "1 h", "1 h 30 min", "1 day". */
export function intervalText(ms: number): string {
    if (ms % 86_400_000 === 0) return `${ms / 86_400_000} day${ms === 86_400_000 ? '' : 's'}`;
    const minutes = Math.round(ms / 60_000);
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return `${minutes} min`;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** How many times it has been sent in this round (since the last snooze), however many channels (its first channel's sends). */
export function sendCount(notification: Notification): number {
    const first = notification.sends[0]?.channel;
    return notification.sends.slice(notification.round).filter((send) => send.channel === first).length;
}

/** Whether it can still be acknowledged, snoozed or stopped. */
export function isOpen(notification: Notification): boolean {
    return notification.status === 'waiting' || notification.status === 'sending' || notification.status === 'snoozed';
}

/** Whether it offers Snooze now: it rings or offers one, and isn't snoozed already. */
export function canSnooze(notification: Notification): boolean {
    return (notification.ring || notification.snooze !== null) && (notification.status === 'waiting' || notification.status === 'sending');
}

/** A date and time, short, in this browser's time zone. */
export function whenText(iso: string, now: Date = new Date()): string {
    const date = new Date(iso);
    const sameDay = date.toDateString() === now.toDateString();
    return new Intl.DateTimeFormat(undefined, sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
}
