import z from 'zod';

// 📅 Calendar (docs/calendar.md): its settings, `modules.calendar` in the config file, and what the rest of the module
// passes around: calendars found on the accounts, and events read from them.

/** Google's CalDAV address: a calendar shared into a Google account, named by its id, is found under it. */
export const GOOGLE_CALDAV = 'https://apidata.googleusercontent.com/caldav/v2/';

/** An account as the module uses it: one of the Vault's (docs/vault.md), with Calendar's choices for it. */
export interface CalendarAccount {
    /** The Vault's account id: calendars are named `<id>/<calendar>`. */
    id: string;
    url: string;
    user?: string;
    signIn: 'password' | 'google';
    /** Which calendars to use, by name, id or address (empty: all). */
    calendars: string[];
    /** Which give reminders (empty: none, `*`: all). */
    remind: string[];
}

/** What Calendar keeps for each of the Vault's accounts (`choices` in its store, by the account's id): its calendars to use and which remind. */
export const CalendarChoicesSchema = z.record(z.string(), z.object({ calendars: z.array(z.string().max(300)).max(50), remind: z.array(z.string().max(300)).max(50) }));

export type CalendarChoices = z.infer<typeof CalendarChoicesSchema>;

/** `modules.calendar` in the config file. Read on each use: a saved file applies to the next question. */
export const CalendarSettingsSchema = z
    .object({
        default: z.string().trim().max(300).default('').meta({
            kind: 'text',
            description: 'Where new events go unless another calendar is named: <account>/<calendar>. Empty: the first calendar that can be written.',
            example: 'google/Me'
        }),
        reminderMinutes: z
            .int()
            .min(0)
            .max(1440)
            .default(15)
            .meta({ kind: 'int', description: 'Minutes before an event with no alarm of its own that its reminder comes (calendars in "remind" only). All-day events: 08:00 that day.' })
    })
    .strict();

export type CalendarSettings = z.infer<typeof CalendarSettingsSchema>;

/** A calendar found on an account. */
export interface CalendarInfo {
    /** The account's id. */
    account: string;
    /** `<account>/<calendar name>`: what the model and the settings call it. */
    name: string;
    /** Its name on the server (or its id, when it has none). */
    displayName: string;
    /** The last part of its address (Google: the calendar's id). */
    id: string;
    url: string;
    readOnly: boolean;
    /** Whether it gives reminders (`remind`). */
    remind: boolean;
    /** Its change tag when it was found. */
    ctag?: string;
}

/** An event object on the server: its address, its ETag, its iCalendar text. */
export interface CalendarObject {
    url: string;
    etag?: string;
    ics: string;
}

/** One occurrence of an event (an event that doesn't repeat has one). */
export interface Occurrence {
    /** The event's UID. */
    uid: string;
    /** For one occurrence of a repeating event: when it was due (its RECURRENCE-ID), as ISO. */
    recurrenceId: string | null;
    summary: string;
    location: string;
    description: string;
    start: Date;
    end: Date;
    allDay: boolean;
    recurring: boolean;
    /** Seconds before the start to remind (the event's own alarm), or null: the default. */
    alarmBefore: number | null;
    status: string;
    /** It has other people on it (an invitation). */
    attendees: boolean;
}

/** An occurrence with the calendar it is in and its id for the model. */
export interface CalendarEvent extends Occurrence {
    calendar: string;
    /** `<account>/<calendar>/<uid>`, with `@<recurrence id>` for one occurrence of a repeating event. */
    id: string;
}
