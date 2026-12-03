import type { Schedule, ScheduleKind, ScheduleNotifyOn } from '@jarvis/api';
import type { TranslationKey } from '../../../i18n/index.ts';

// What the Schedules screen shows (docs/schedules.md): timers counting down, then alarms, then reminders and tasks. No
// Vue here, so it can be tested on its own.

/** Each kind's icon. */
export const KIND_ICON: Record<ScheduleKind, string> = {
    timer: 'fa-solid fa-stopwatch',
    alarm: 'fa-solid fa-clock',
    reminder: 'fa-solid fa-bell',
    task: 'fa-solid fa-robot',
    script: 'fa-solid fa-file-code'
};

/** Each kind's name. */
export const KIND_LABEL: Record<ScheduleKind, TranslationKey> = {
    timer: 'assistant.schedule.kindTimer',
    alarm: 'assistant.schedule.kindAlarm',
    reminder: 'assistant.schedule.kindReminder',
    task: 'assistant.schedule.kindTask',
    script: 'assistant.schedule.kindScript'
};

/** When a script schedule tells you, in words. */
export const NOTIFY_ON_LABEL: Record<ScheduleNotifyOn, TranslationKey> = {
    failure: 'assistant.schedule.notifyFailure',
    output: 'assistant.schedule.notifyOutput',
    always: 'assistant.schedule.notifyAlways',
    never: 'assistant.schedule.notifyNever'
};

/** The screen's three groups, in order, each as the list gives them (soonest first). */
export function groups(schedules: Schedule[]): { key: 'timers' | 'alarms' | 'others'; title: TranslationKey; items: Schedule[] }[] {
    return [
        { key: 'timers' as const, title: 'assistant.schedule.timers' as const, items: schedules.filter((item) => item.kind === 'timer') },
        { key: 'alarms' as const, title: 'assistant.schedule.alarms' as const, items: schedules.filter((item) => item.kind === 'alarm') },
        { key: 'others' as const, title: 'assistant.schedule.others' as const, items: schedules.filter((item) => item.kind === 'reminder' || item.kind === 'task' || item.kind === 'script') }
    ].filter((group) => group.items.length > 0);
}

/** A timer's time left (ms): counting down while it runs, fixed while paused, 0 once it has run out; null for the rest. */
export function timeLeft(schedule: Schedule, now: number = Date.now()): number | null {
    if (schedule.kind !== 'timer') return null;
    if (schedule.pausedLeft !== null) return schedule.pausedLeft;
    if (!schedule.next) return 0;
    return Math.max(0, new Date(schedule.next).getTime() - now);
}

/** "4:05", "1:02:30". */
export function clockText(ms: number): string {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** How far a running timer has got, 0 to 1, for its bar. */
export function progress(schedule: Schedule, now: number = Date.now()): number {
    const left = timeLeft(schedule, now);
    if (left === null || !schedule.duration) return 0;
    return Math.min(1, Math.max(0, 1 - left / schedule.duration));
}

/** Whether it is done: a one-off that went off (a finished timer included), kept a while to show. */
export function isDone(schedule: Schedule): boolean {
    return schedule.next === null && schedule.pausedLeft === null;
}

// ------------------------------------------------------------------ the timer board

/**
 * The timers the timer board shows (a tablet left open): running and paused ones, and one that has run out while it
 * rings or is snoozed. In the list's order: soonest first, paused after.
 */
export function boardTimers(schedules: Schedule[]): Schedule[] {
    return schedules.filter((item) => item.kind === 'timer' && (!isDone(item) || item.ringing !== null));
}

/** The shape a timer's card reads best in (width / height), for laying out the board. */
const CARD_RATIO = 1.6;

/**
 * How many columns lay `count` cards out biggest on a `width` × `height` board: the one whose cells hold the largest
 * card of that shape. One timer fills the screen; two sit side by side on a wide screen, one above the other on a tall one.
 */
export function boardColumns(count: number, width: number, height: number): number {
    let best = 1;
    let bestWidth = 0;
    for (let columns = 1; columns <= Math.max(1, count); columns++) {
        const rows = Math.ceil(count / columns);
        const cardWidth = Math.min(width / columns, (height / rows) * CARD_RATIO);
        // On a tie (within half a pixel), more columns: the same card, in taller cells.
        if (cardWidth > bestWidth - 0.5) {
            best = columns;
            bestWidth = cardWidth;
        }
    }
    return best;
}
