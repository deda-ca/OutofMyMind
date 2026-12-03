import type { ModuleLogger } from '@jarvis/module';

import type { Calendars } from './calendars.ts';
import type { CalendarStore } from './store.ts';
import type { CalendarEvent, CalendarInfo, CalendarObject, CalendarSettings, Occurrence } from './types.ts';
import { clock, describeWhen } from './when.ts';

// Reminders (docs/calendar.md, Reminders): the calendars in `remind` are asked every 5 minutes for the next 36 hours (a
// change-tag check first, the events only when it changed), and each event gets one notification before it starts: at
// its own alarm, else `reminderMinutes` before; an all-day event at 08:00 that day. Given once; one missed while Jarvis
// was off isn't given late (as v1: more than 10 minutes after it was due, 4 hours for an all-day one).

export const FETCH_EVERY_MS = 5 * 60_000;
const CHECK_EVERY_MS = 60_000;
const AHEAD_MS = 36 * 3_600_000;
const BEHIND_MS = 86_400_000;
/** Events fetched again after this even when the change tag is the same: the 36 hours move on. */
const STALE_MS = 6 * 3_600_000;
const LATE_MS = 10 * 60_000;
const LATE_ALL_DAY_MS = 4 * 3_600_000;

/** When to remind: the event's own alarm, else the default before it; an all-day event at 08:00 that day. */
export function remindAt(occurrence: Pick<Occurrence, 'start' | 'allDay' | 'alarmBefore'>, defaultMinutes: number): Date {
    if (occurrence.alarmBefore !== null) return new Date(occurrence.start.getTime() - occurrence.alarmBefore * 1000);
    if (occurrence.allDay) return new Date(occurrence.start.getFullYear(), occurrence.start.getMonth(), occurrence.start.getDate(), 8, 0);
    return new Date(occurrence.start.getTime() - defaultMinutes * 60_000);
}

export interface RemindersOptions {
    calendars: Calendars;
    settings: () => CalendarSettings;
    store: CalendarStore;
    notify: (text: string, title?: string) => Promise<void>;
    logger: ModuleLogger;
    now?: () => Date;
}

interface Fetched {
    calendar: CalendarInfo;
    ctag?: string;
    objects: CalendarObject[];
    fetchedAt: number;
}

export class Reminders {
    private readonly options: RemindersOptions;
    private readonly now: () => Date;
    private readonly fetched = new Map<string, Fetched>();
    private timers: NodeJS.Timeout[] = [];
    private readonly stopping = new AbortController();
    private checking: Promise<void> | null = null;

    constructor(options: RemindersOptions) {
        this.options = options;
        this.now = options.now ?? (() => new Date());
    }

    /** Fetches now and every 5 minutes; gives what is due every minute. */
    public start(): void {
        this.run();
        this.timers.push(
            setInterval(() => this.run(), FETCH_EVERY_MS),
            setInterval(() => void this.check().catch(() => undefined), CHECK_EVERY_MS)
        );
        for (const timer of this.timers) timer.unref();
    }

    /** Fetches now, then gives what is due (the Vault unlocked: its accounts' calendars can be read again). */
    public run(): void {
        if (this.stopping.signal.aborted) return;
        void this.fetch(this.stopping.signal)
            .then(() => this.check())
            .catch((error: unknown) => this.options.logger.warn({ reason: (error as Error).message }, 'Reminders failed.'));
    }

    public stop(): void {
        for (const timer of this.timers) clearInterval(timer);
        this.timers = [];
        this.stopping.abort();
    }

    /** Asks the calendars in `remind` for the next 36 hours: only those whose change tag moved, or that are stale. */
    public async fetch(signal: AbortSignal): Promise<void> {
        const { calendars } = await this.options.calendars.all(signal);
        const reminding = calendars.filter((calendar) => calendar.remind);
        for (const name of this.fetched.keys()) if (!reminding.some((calendar) => calendar.name === name)) this.fetched.delete(name);
        const now = this.now();
        await Promise.all(
            reminding.map(async (calendar) => {
                const backend = this.options.calendars.backendOf(calendar);
                const last = this.fetched.get(calendar.name);
                try {
                    const ctag = await backend.ctag(calendar.url, signal).catch(() => undefined);
                    if (last && ctag && last.ctag === ctag && last.calendar.url === calendar.url && Date.now() - last.fetchedAt < STALE_MS) return;
                    const objects = await backend.events(calendar.url, new Date(now.getTime() - BEHIND_MS), new Date(now.getTime() + AHEAD_MS), signal);
                    this.fetched.set(calendar.name, { calendar, ...(ctag ? { ctag } : {}), objects, fetchedAt: Date.now() });
                } catch (error) {
                    if (signal.aborted) return;
                    this.options.logger.debug({ calendar: calendar.name, reason: (error as Error).message }, 'Reminders: a calendar couldn’t be read.');
                }
            })
        );
    }

    /** Gives the reminders due now, each once. */
    public check(): Promise<void> {
        this.checking ??= this.give().finally(() => (this.checking = null));
        return this.checking;
    }

    /** The events coming up in the calendars fetched (tests, and the reminders). */
    public upcoming(): CalendarEvent[] {
        const now = this.now();
        return [...this.fetched.values()].flatMap((item) =>
            item.objects.flatMap((object) => this.options.calendars.eventsOf(item.calendar, object, new Date(now.getTime() - BEHIND_MS), new Date(now.getTime() + AHEAD_MS)))
        );
    }

    private async give(): Promise<void> {
        const now = this.now();
        const minutes = this.options.settings().reminderMinutes;
        for (const event of this.upcoming()) {
            const at = remindAt(event, minutes);
            // Due, and the event hasn't started (all-day: ended); one missed while Jarvis was off isn't given late.
            const until = event.allDay ? event.end : event.start;
            if (now < at || now >= until || now.getTime() - at.getTime() > (event.allDay ? LATE_ALL_DAY_MS : LATE_MS)) continue;
            const key = `${event.id}|${event.start.toISOString()}|${at.toISOString()}`;
            if (await this.options.store.wasReminded(key)) continue;
            await this.options.store.markReminded(key, now);
            const left = Math.round((event.start.getTime() - now.getTime()) / 60_000);
            const when = event.allDay
                ? describeWhen(event.start, event.end, true, now)
                : `at ${clock(event.start)}${left > 0 ? ` (in ${left < 60 ? `${left} min` : `${Math.round(left / 6) / 10} h`})` : ''}`;
            const text = `${when[0]!.toUpperCase()}${when.slice(1)}${event.location ? `, ${event.location}` : ''}. ${event.calendar}`;
            this.options.logger.info({ calendar: event.calendar, start: event.start.toISOString() }, 'Calendar reminder.');
            await this.options.notify(text, `📅 ${event.summary}`).catch((error: unknown) => this.options.logger.warn({ reason: (error as Error).message }, 'A reminder couldn’t be sent.'));
        }
    }
}
