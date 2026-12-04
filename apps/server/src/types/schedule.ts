import z from 'zod';

import { IdSchema, IsoDate } from './common.ts';
import { REPEAT_TIMES_MAX, REPEAT_TIMES_MIN, SNOOZE_MAX } from './notification.ts';

// Timers, alarms, reminders and tasks (docs/schedules.md): something Jarvis does at a time, once or repeatedly. Kept in
// the database. When says what was said ("10m", "7pm", "weekdays"); @jarvis/shared's when.ts works out the times.

export const SCHEDULE_TITLE_MAX = 80;
export const SCHEDULE_MESSAGE_MAX = 500;
export const SCHEDULE_INSTRUCTIONS_MAX = 2000;
/** The most schedules kept. */
export const MAX_SCHEDULES = 200;

/** Something the model asked for that can't be done, in words it can pass on ("7pm has already passed"). */
export class ScheduleError extends Error {}

export const ScheduleKindSchema = z.enum(['timer', 'alarm', 'reminder', 'task', 'script']);

/** When a script schedule tells you (docs/scripts.md, On a schedule). */
export const ScheduleNotifyOnSchema = z.enum(['failure', 'output', 'always', 'never']);
export type ScheduleNotifyOn = z.infer<typeof ScheduleNotifyOnSchema>;
export type ScheduleKind = z.infer<typeof ScheduleKindSchema>;

export const WeekdaySchema = z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);

/** How it repeats (@jarvis/shared's when.ts, Repeat). */
export const RepeatSchema = z.object({
    every: z.enum(['minute', 'hour', 'day', 'week', 'month', 'year']),
    interval: z.int().min(1).max(1000).optional(),
    days: z.array(WeekdaySchema).max(7).optional(),
    until: IsoDate.optional()
});

export const ScheduleSchema = z.object({
    _id: IdSchema,
    createdAt: IsoDate,
    updatedAt: IsoDate,
    kind: ScheduleKindSchema,
    title: z.string().max(SCHEDULE_TITLE_MAX),
    /** A reminder's message; a timer's or an alarm's optional line under its title. */
    message: z.string().max(SCHEDULE_MESSAGE_MAX),
    /** A task's instructions. */
    instructions: z.string().max(SCHEDULE_INSTRUCTIONS_MAX),
    start: IsoDate,
    repeat: RepeatSchema.nullable(),
    /** The next time it goes off; null: done, or a paused timer. */
    next: IsoDate.nullable(),
    /** Paused when false (a repeat, an alarm). */
    enabled: z.boolean(),
    /** A timer's length (ms), and what was left when it was paused. */
    duration: z.int().positive().nullable(),
    pausedLeft: z.int().min(0).nullable(),
    /** A reminder's or task's notification: once, or until ✓ Got it (how often, how many times). */
    notify: z.object({ untilAcknowledged: z.boolean(), every: z.int().positive().optional(), times: z.int().positive().optional() }),
    /** How long Snooze puts it off (ms). */
    snooze: z.int().min(60_000).max(SNOOZE_MAX),
    /** A task's: the agent it runs as (null: the default), whether it may change things, its conversation. */
    agent: IdSchema.nullable(),
    allowChanges: z.boolean(),
    conversationId: IdSchema.nullable(),
    /** A script schedule's: the script's name, its arguments, when to tell you, and its failures in a row (five pause it). */
    script: z.string().max(64).default(''),
    args: z.array(z.string().max(1000)).max(20).default([]),
    notifyOn: ScheduleNotifyOnSchema.default('failure'),
    failures: z.int().nonnegative().default(0),
    /** Where it was made. */
    source: z.object({ kind: z.enum(['conversation', 'screen']), id: IdSchema.optional() }),
    /** The last time it went off. */
    last: z
        .object({
            at: IsoDate,
            result: z.enum(['sent', 'late', 'skipped', 'failed', 'quiet']),
            note: z.string().max(500).optional(),
            notificationId: IdSchema.optional(),
            /** A script schedule's run (docs/scripts.md). */
            runId: IdSchema.optional()
        })
        .nullable()
});
export type Schedule = z.infer<typeof ScheduleSchema>;

/** What the model says when it sets one (`schedule__set`): what was said, not worked-out dates. */
export const ScheduleSetSchema = z.object({
    kind: ScheduleKindSchema,
    /** Its name; a script schedule's defaults to the script's. */
    title: z.string().trim().max(SCHEDULE_TITLE_MAX).optional(),
    message: z.string().trim().max(SCHEDULE_MESSAGE_MAX).optional(),
    instructions: z.string().trim().max(SCHEDULE_INSTRUCTIONS_MAX).optional(),
    in: z.string().trim().max(40).optional(),
    time: z.string().trim().max(20).optional(),
    date: z.string().trim().max(20).optional(),
    repeat: z.string().trim().max(40).optional(),
    days: z.union([z.array(z.string().trim().max(12)).max(7), z.string().trim().max(60)]).optional(),
    every: z.string().trim().max(40).optional(),
    until: z.string().trim().max(20).optional(),
    untilAcknowledged: z.boolean().optional(),
    notifyEvery: z.string().trim().max(20).optional(),
    notifyTimes: z.int().min(REPEAT_TIMES_MIN).max(REPEAT_TIMES_MAX).optional(),
    snooze: z.string().trim().max(20).optional(),
    allowChanges: z.boolean().optional(),
    /** A script schedule's: the saved script, its arguments, when to tell you (default: only when it fails). */
    script: z.string().trim().max(64).optional(),
    args: z.array(z.string().max(1000)).max(20).optional(),
    notifyOn: ScheduleNotifyOnSchema.optional()
});
export type ScheduleSet = z.infer<typeof ScheduleSetSchema>;

/** A change (`schedule__change`): any of `set`'s fields but the kind, on or off, and a timer's pause, resume and more time. */
export const ScheduleChangeSchema = ScheduleSetSchema.omit({ kind: true, script: true })
    .partial()
    .extend({
        enabled: z.boolean().optional(),
        pause: z.boolean().optional(),
        resume: z.boolean().optional(),
        add: z.string().trim().max(20).optional()
    });
export type ScheduleChange = z.infer<typeof ScheduleChangeSchema>;

/** PUT /assistant/schedule/:id: what the screen changes. `add` is ms. */
export const ScheduleUpdateSchema = z.object({
    enabled: z.boolean().optional(),
    pause: z.boolean().optional(),
    resume: z.boolean().optional(),
    add: z.int().min(1000).max(86_400_000).optional()
});
export type ScheduleUpdate = z.infer<typeof ScheduleUpdateSchema>;

/** A schedule as the screen shows it: with its repeat and next time in words, and whether it is ringing now. */
export interface ScheduleView extends Schedule {
    /** "every weekday at 06:45"; null when it doesn't repeat. */
    repeatText: string | null;
    /** Its notification ringing or waiting now, if any. */
    ringing: { notificationId: number; status: 'waiting' | 'snoozed' } | null;
}

export interface ScheduleListView {
    schedules: ScheduleView[];
}
