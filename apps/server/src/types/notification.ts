import z from 'zod';

import { parseDuration } from '../utility/duration.ts';
import { IdSchema, IsoDate } from './common.ts';

// Notifications (docs/notifications.md): short messages to the owner, sent on a channel (Telegram), and repeated until
// the owner acknowledges them when asked to. Kept in db.json.

/** The longest title and text. */
export const NOTIFICATION_TITLE_MAX = 120;
export const NOTIFICATION_TEXT_MAX = 2000;
/** How often a notification may repeat: from every minute to once a day. */
export const REPEAT_EVERY_MIN = 60_000;
export const REPEAT_EVERY_MAX = 86_400_000;
/** How many sends a repeating notification may have in all, the first included. */
export const REPEAT_TIMES_MIN = 2;
export const REPEAT_TIMES_MAX = 100;

/** How long a snooze lasts when nothing says: 5 minutes. And the longest: a day. */
export const SNOOZE_DEFAULT = 300_000;
export const SNOOZE_MAX = 86_400_000;

export const NotificationStatusSchema = z.enum(['sending', 'delivered', 'failed', 'waiting', 'snoozed', 'acknowledged', 'expired', 'cancelled']);
export type NotificationStatus = z.infer<typeof NotificationStatusSchema>;

/** Where a notification came from: a conversation (the model's tool), a reminder (later), the test button, Jarvis itself. */
export const NotificationSourceSchema = z.object({
    kind: z.enum(['conversation', 'schedule', 'script', 'test', 'system']),
    id: IdSchema.optional(),
    /** A schedule's: the time this run was due, which names the run (a phone matches its alarm set ahead by it). */
    due: IsoDate.optional()
});
export type NotificationSource = z.infer<typeof NotificationSourceSchema>;

/** One send on one channel: the first, or a repeat. */
export const NotificationSendRecordSchema = z.object({
    at: IsoDate,
    channel: z.string().max(30),
    ok: z.boolean(),
    error: z.string().max(500).optional(),
    /** The channel's own ids for what it sent (Telegram's message ids), to change them on acknowledgement. */
    refs: z.array(z.string().max(40)).max(10).optional()
});
export type NotificationSendRecord = z.infer<typeof NotificationSendRecordSchema>;

export const NotificationRepeatSchema = z.object({
    every: z.int().min(REPEAT_EVERY_MIN).max(REPEAT_EVERY_MAX),
    times: z.int().min(REPEAT_TIMES_MIN).max(REPEAT_TIMES_MAX)
});
export type NotificationRepeat = z.infer<typeof NotificationRepeatSchema>;

export const NotificationSchema = z.object({
    _id: IdSchema,
    createdAt: IsoDate,
    title: z.string().max(NOTIFICATION_TITLE_MAX),
    text: z.string().max(NOTIFICATION_TEXT_MAX),
    /** Sent again until acknowledged: how often (ms), and how many sends in all. Null: sent once. */
    repeat: NotificationRepeatSchema.nullable(),
    /** It rings (a timer, an alarm): its button is ⏹ Stop rather than ✓ Got it, and a screen beeps for it. */
    ring: z.boolean().default(false),
    /** How long Snooze puts it off (ms); null: no Snooze button. */
    snooze: z.int().min(REPEAT_EVERY_MIN).max(SNOOZE_MAX).nullable().default(null),
    /** Where the sends of its current round start: a snooze starts a new round, counted from 1 again. */
    round: z.int().min(0).default(0),
    /** No Jarvis screen was open when it was sent: shown "while you were away" when one opens, until that is closed. */
    away: z.boolean().default(false),
    source: NotificationSourceSchema,
    status: NotificationStatusSchema,
    sends: z.array(NotificationSendRecordSchema),
    /** The next repeat, while waiting; the end of the snooze, while snoozed. */
    nextAt: IsoDate.nullable(),
    /** When it ended: acknowledged, cancelled or expired. */
    endedAt: IsoDate.nullable(),
    /** How it was acknowledged: `telegram`, `screen`, `conversation`. */
    acknowledgedVia: z.string().max(30).nullable()
});
export type Notification = z.infer<typeof NotificationSchema>;

/** A duration as the model or the API writes it ("5min", "2m", "1h"), in ms, within the repeat limits. */
const RepeatEvery = z
    .union([z.int(), z.string().trim()])
    .transform((value, context) => {
        if (typeof value === 'number') return value;
        try {
            return parseDuration(value);
        } catch {
            context.addIssue({ code: 'custom', message: 'Expected a duration, e.g. "5min", "30s" or "1h"' });
            return z.NEVER;
        }
    })
    .pipe(z.int().min(REPEAT_EVERY_MIN, 'At least every minute').max(REPEAT_EVERY_MAX, 'At most once a day'));

/** What a notification is sent with (the API and the tool). `every` or `times` alone imply `untilAcknowledged`. */
export const NotificationSendSchema = z.object({
    text: z.string().trim().min(1).max(NOTIFICATION_TEXT_MAX),
    title: z.string().trim().max(NOTIFICATION_TITLE_MAX).optional(),
    untilAcknowledged: z.boolean().optional(),
    every: RepeatEvery.optional(),
    times: z.int().min(REPEAT_TIMES_MIN).max(REPEAT_TIMES_MAX).optional(),
    /** It rings (timers and alarms): implies untilAcknowledged. */
    ring: z.boolean().optional(),
    /** Offers Snooze, for this long (a duration or ms). */
    snooze: RepeatEvery.optional()
});
export type NotificationSend = z.infer<typeof NotificationSendSchema>;

/** POST /assistant/notification/:id/snooze. */
export const NotificationSnoozeSchema = z.object({ minutes: z.int().min(1).max(1440).optional() });

/** A channel as the screen shows it. */
export interface NotificationChannelView {
    id: string;
    name: string;
    icon: string;
    /** ready: it sends; off: not set up or turned off; failed: it was set up, and failed (`error` says why). */
    status: 'ready' | 'off' | 'failed';
    error: string | null;
    /** What it sends to, in words ("@jarvis_bot → chat 123"); null when it isn't set up. */
    target: string | null;
    /** Telegram: the last chat that wrote to the bot and isn't the owner's, so its id can be copied into the config. */
    lastStranger: { chatId: string; name: string; at: Date } | null;
}

/** GET /assistant/notification. */
export interface NotificationListView {
    notifications: Notification[];
    waiting: number;
    channels: NotificationChannelView[];
}
