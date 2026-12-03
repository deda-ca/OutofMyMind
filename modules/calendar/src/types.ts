import z from 'zod';

// 📅 Calendar (docs/calendar.md): its settings, `modules.calendar` in the config file, and what the rest of the module
// passes around: calendars found on the accounts, and events read from them.

/** The CalDAV addresses a preset fills in. */
export const PRESETS = {
    google: 'https://apidata.googleusercontent.com/caldav/v2/',
    icloud: 'https://caldav.icloud.com/',
    fastmail: 'https://caldav.fastmail.com/dav/'
} as const;

export type Preset = keyof typeof PRESETS;

export const PRESET_IDS = Object.keys(PRESETS) as Preset[];

/** How an account signs in: a password (from .env), or a connected account (docs/accounts.md). */
export const CalendarAuthSchema = z.union([z.object({ password: z.string().min(1).max(500) }).strict(), z.object({ account: z.string().trim().min(1).max(100) }).strict()]);

export type CalendarAuth = z.infer<typeof CalendarAuthSchema>;

/** One account in `modules.calendar.accounts`. */
export const CalendarAccountSchema = z
    .object({
        id: z
            .string()
            .trim()
            .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'A slug: lower-case letters, digits and dashes'),
        preset: z.enum(PRESET_IDS as [Preset, ...Preset[]]).optional(),
        url: z.url().max(500).optional(),
        user: z.string().trim().max(200).optional(),
        auth: CalendarAuthSchema,
        calendars: z.array(z.string().trim().min(1).max(300)).max(50).default([]),
        remind: z.array(z.string().trim().min(1).max(300)).max(50).default([])
    })
    .strict()
    .refine((account) => Boolean(account.preset || account.url), 'Give a preset (google, icloud, fastmail) or a url')
    .refine((account) => !('password' in account.auth) || Boolean(account.user), 'A password needs its user');

export type CalendarAccount = z.infer<typeof CalendarAccountSchema>;

/** `modules.calendar` in the config file. Read on each use: a saved file applies to the next question. */
export const CalendarSettingsSchema = z
    .object({
        accounts: z
            .array(CalendarAccountSchema)
            .max(20)
            .default([])
            .refine((list) => new Set(list.map((account) => account.id)).size === list.length, 'An account id is listed twice')
            .meta({
                kind: 'json',
                description:
                    'Your calendar accounts. Each: "id" (a slug: calendars are named <id>/<calendar>), "preset" (google, icloud, fastmail) or "url" (any CalDAV server), ' +
                    '"auth": { "account": "<connected account>" } (System → Accounts, with Calendar on) or { "password": "${NAME}" } from .env with "user", ' +
                    '"calendars" (which to use, by name or id; empty: all) and "remind" (which give reminders; empty: none, "*": all).',
                example: [
                    { id: 'google', preset: 'google', auth: { account: 'me-gmail-com' }, calendars: [], remind: ['*'] },
                    { id: 'icloud', preset: 'icloud', user: 'me@icloud.com', auth: { password: '${JARVIS_CALENDAR_ICLOUD_PASSWORD}' } }
                ]
            }),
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
