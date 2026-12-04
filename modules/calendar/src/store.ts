import z from 'zod';

import type { ModuleStore } from '@jarvis/module';

// What the Calendar keeps in Jarvis's database (`modules.value`, module `calendar`, docs/calendar.md, Data and undo): the
// reminders given, so each is given once, and the event as it was before each change Jarvis made, so a wrong move or
// delete can be put back. The calendars themselves stay on their servers.

/** The copies kept. */
export const HISTORY_MAX = 200;
/** How long a reminder given is remembered. */
const REMINDED_FOR_MS = 2 * 86_400_000;

const RemindedSchema = z.array(z.object({ key: z.string(), at: z.string() }));

/** An event as it was before Jarvis changed or deleted it. */
export const HistoryEntrySchema = z.object({
    /** When the change was made (ISO). */
    at: z.string(),
    action: z.enum(['update', 'delete']),
    calendar: z.string(),
    /** The event's id as the tool had it. */
    id: z.string(),
    /** Its address on the server. */
    url: z.string(),
    conversationId: z.number().optional(),
    /** The whole iCalendar object, as it was. */
    ics: z.string()
});

export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export class CalendarStore {
    private readonly store: ModuleStore;

    constructor(store: ModuleStore) {
        this.store = store;
    }

    /** Whether a reminder was given (its key: the event, the occurrence, the time it was due). */
    public async wasReminded(key: string): Promise<boolean> {
        return (await this.reminded()).some((item) => item.key === key);
    }

    /** Marks a reminder given; those older than 2 days are forgotten. */
    public async markReminded(key: string, now: Date): Promise<void> {
        const list = (await this.reminded()).filter((item) => now.getTime() - new Date(item.at).getTime() < REMINDED_FOR_MS && item.key !== key);
        list.push({ key, at: now.toISOString() });
        await this.store.set('reminded', list);
    }

    /** Keeps the event as it was before a change: the last 200. */
    public async keep(entry: HistoryEntry): Promise<void> {
        const list = [...(await this.history()), entry].slice(-HISTORY_MAX);
        await this.store.set('history', list);
    }

    /** The copies kept, oldest first. */
    public async history(): Promise<HistoryEntry[]> {
        const parsed = z.array(HistoryEntrySchema).safeParse((await this.store.get('history')) ?? []);
        return parsed.success ? parsed.data : [];
    }

    private async reminded(): Promise<z.infer<typeof RemindedSchema>> {
        const parsed = RemindedSchema.safeParse((await this.store.get('reminded')) ?? []);
        return parsed.success ? parsed.data : [];
    }
}
