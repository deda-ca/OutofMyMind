import z from 'zod';

import { describeIn, describeRepeat, describeTime } from '@jarvis/shared';

import { AppError } from '../utility/index.ts';
import { ScheduleChangeSchema, ScheduleError, ScheduleKindSchema, ScheduleSetSchema, type Id, type Schedule, type ScheduleChange, type ScheduleListView, type ScheduleSet } from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** What the Schedule tools need: the schedule model's methods (it throws `ScheduleError` with words for the model). */
export interface ScheduleBackend {
    create(input: ScheduleSet, source: Schedule['source']): Promise<Schedule>;
    change(id: Id, input: ScheduleChange): Promise<Schedule>;
    delete(id: Id): Promise<Schedule>;
    skipNext(id: Id): Promise<Schedule>;
    find(query: string): Promise<Schedule[]>;
    list(): Promise<ScheduleListView>;
    describe(schedule: Schedule): string;
}

/** The arguments `set` and `change` share: what was said, never a worked-out date. */
const when = {
    in: z.string().max(40).optional().describe('From now, as said: "10m", "1h30m", "90 seconds". A timer’s length.'),
    time: z.string().max(20).optional().describe('A time of day, as said: "5am", "18:00", "noon".'),
    date: z.string().max(20).optional().describe('"today", "tomorrow", a weekday ("friday"), or "YYYY-MM-DD". Default: the next time it comes round.'),
    repeat: z.string().max(40).optional().describe('"daily", "weekdays", "weekends", "weekly", "monthly", "yearly", "hourly", or day names ("mon, thu").'),
    days: z.array(z.string().max(12)).max(7).optional().describe('Weekly on these days: ["mon", "thu"].'),
    every: z.string().max(40).optional().describe('An interval instead: "2h", "30m", "3 days".'),
    until: z.string().max(20).optional().describe('The last day of a repeat: "friday", "YYYY-MM-DD".')
};
const notify = {
    message: z.string().max(500).optional().describe('A reminder’s text, as it should read; a line under a timer’s or alarm’s name.'),
    untilAcknowledged: z.boolean().optional().describe('A reminder or task: send it again until the user presses ✓ Got it ("make sure I see it").'),
    notifyEvery: z.string().max(20).optional().describe('How often it is sent again until ✓ Got it: "2m". Implies untilAcknowledged.'),
    notifyTimes: z.int().min(2).max(100).optional().describe('How many times in all. Implies untilAcknowledged.'),
    snooze: z.string().max(20).optional().describe('How long Snooze puts it off: "10m". Default: 5 minutes.')
};

/**
 * ⏰ Schedule (docs/schedules.md, The tools): named timers, alarms, reminders and tasks, made, listed, changed and cancelled
 * from a conversation. The model passes what was said; the tool works out the time and says it back.
 */
export class ScheduleProvider extends BuiltInProvider {
    readonly id = 'schedule';
    readonly name = 'Schedule';
    readonly icon = '⏰';
    readonly description = 'Timers, alarms, reminders and scheduled tasks, sent to your phone; timers and alarms ring until stopped.';
    readonly instructions =
        'For "set a timer" use kind timer (with in and a name); "wake me", "alarm": alarm (it rings until stopped); "remind me": reminder; something to look up or decide at the time: task (instructions for yourself, run then; your answer is sent to {{user}}); a saved script run at a time or every so often, with no model needed: script (script, args, notifyOn; it must have run once with Always, so nothing needs asking). Never work out a date: pass what {{user}} said (in, time, date, repeat), and confirm with the time the tool answers. Stopping or snoozing what rings is notify__acknowledge and notify__snooze.';
    private readonly backend: () => ScheduleBackend;

    /** `backend` is a getter: the schedule model is made after the tools. */
    constructor(backend: () => ScheduleBackend) {
        super();
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'set',
                effect: 'write',
                description: 'Sets a timer, an alarm, a reminder, a task or a script schedule. Answers with when it goes off: tell the user that.',
                args: z.object({
                    kind: ScheduleKindSchema.describe(
                        'timer: a countdown that rings; alarm: rings at a time; reminder: a message at a time; task: instructions you run at the time; script: runs a saved script (scripts__list) at the time.'
                    ),
                    title: z.string().max(80).optional().describe('Its name: "Turn off the oven", "Wake up", "Pills", "Weather". A script schedule’s defaults to the script’s name.'),
                    script: z.string().max(64).optional().describe('A script schedule’s saved script, by name.'),
                    args: z.array(z.string().max(1000)).max(20).optional().describe('A script schedule’s arguments for the script.'),
                    notifyOn: z
                        .enum(['failure', 'output', 'always', 'never'])
                        .optional()
                        .describe('A script schedule: when to tell the user. failure (default): only when it fails; output: when it prints something; always; never.'),
                    instructions: z.string().max(2000).optional().describe('A task’s: what to do then, e.g. "Check the weather; tell the user if they need an umbrella."'),
                    allowChanges: z.boolean().optional().describe('A task may change or delete things when it runs (only if the user asked).'),
                    ...when,
                    ...notify
                }),
                run: async (args, context) => {
                    const input = parse(ScheduleSetSchema, args);
                    const schedule = await this.backend()
                        .create(input, { kind: 'conversation', ...(context.conversationId !== undefined ? { id: context.conversationId } : {}) })
                        .catch(failure);
                    return confirmation(schedule);
                }
            }),
            defineTool({
                name: 'list',
                effect: 'read',
                description: 'The timers, alarms, reminders and tasks, soonest first: id, kind, name, when (a timer: time left), repeat.',
                args: z.object({ kind: ScheduleKindSchema.optional().describe('Only this kind.') }),
                run: async ({ kind }) => {
                    const all = (await this.backend().list()).schedules.filter((item) => !kind || item.kind === kind);
                    if (all.length === 0) return kind ? `No ${kind}s.` : 'Nothing is scheduled.';
                    return all.map((item) => this.backend().describe(item)).join('\n');
                }
            }),
            defineTool({
                name: 'change',
                effect: 'write',
                description:
                    'Changes one, found by its id or name: its time (in/time/date/repeat…), name, message, notification; enabled false pauses it and true resumes; a timer’s pause, resume, add ("2m"). Answers with the new time.',
                args: z.object({
                    schedule: z.string().max(80).describe('Its id or name ("oven").'),
                    title: z.string().max(80).optional().describe('A new name.'),
                    instructions: z.string().max(2000).optional(),
                    args: z.array(z.string().max(1000)).max(20).optional().describe('A script schedule’s new arguments.'),
                    notifyOn: z.enum(['failure', 'output', 'always', 'never']).optional().describe('A script schedule: when to tell the user.'),
                    enabled: z.boolean().optional().describe('false pauses it, true resumes it.'),
                    pause: z.boolean().optional().describe('A timer: pause it.'),
                    resume: z.boolean().optional().describe('A timer: go on.'),
                    add: z.string().max(20).optional().describe('A timer: more time, "2m".'),
                    ...when,
                    ...notify
                }),
                run: async ({ schedule: query, ...rest }) => {
                    const found = await this.one(query);
                    const changed = await this.backend().change(found._id, parse(ScheduleChangeSchema, rest)).catch(failure);
                    return `Changed: ${this.backend().describe(changed)}.`;
                }
            }),
            defineTool({
                name: 'cancel',
                effect: 'destructive',
                description: 'Cancels one, found by its id or name ("the oven timer"); onlyNext skips just its next time (a repeat: "no alarm tomorrow").',
                args: z.object({ schedule: z.string().max(80).describe('Its id or name.'), onlyNext: z.boolean().optional() }),
                run: async ({ schedule: query, onlyNext }) => {
                    const found = await this.one(query);
                    if (onlyNext) return `Skipped its next time. Now: ${this.backend().describe(await this.backend().skipNext(found._id).catch(failure))}.`;
                    await this.backend().delete(found._id);
                    return `Cancelled the ${found.kind} "${found.title}".`;
                }
            })
        ];
    }

    /** The one schedule a query names; a failure the model can act on otherwise. */
    private async one(query: string): Promise<Schedule> {
        const found = await this.backend().find(query);
        if (found.length === 0) throw new ToolFailure(`Nothing scheduled matches "${query}": schedule__list shows what there is.`);
        if (found.length > 1) throw new ToolFailure(`Several match: ${found.map((item) => this.backend().describe(item)).join('; ')}. Ask the user which, or use the id.`);
        return found[0]!;
    }
}

/** Checks arguments with a schema, as a failure in words. */
function parse<T>(schema: z.ZodType<T>, args: unknown): T {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new ToolFailure(`Not done: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}.`);
    return parsed.data;
}

/** A `ScheduleError` (or not found) is the model's to pass on; anything else is a real failure. */
function failure(error: unknown): never {
    if (error instanceof AppError && error.key === 'api.schedule.notFound') throw new ToolFailure('That schedule no longer exists: see schedule__list.');
    if (error instanceof ScheduleError) throw new ToolFailure(`Not done: ${error.message}`);
    throw error;
}

/** What a script schedule sends, in words for the model. */
const NOTIFY_ON: Record<Schedule['notifyOn'], string> = {
    failure: 'the user is told only when it fails.',
    output: 'the user is told what it prints, and when it fails.',
    always: 'the user is told every time.',
    never: 'the user isn’t told, even when it fails (the Scripts screen shows it).'
};

/** What the model is told after `set`, to say back. */
function confirmation(schedule: Schedule): string {
    const now = new Date();
    const next = schedule.next!;
    const when =
        schedule.kind === 'timer'
            ? `for ${describeIn(schedule.duration ?? 0).replace(/^in /, '')}, ending ${describeTime(next, now)}`
            : `for ${describeTime(next, now)} (${describeIn(next.getTime() - now.getTime())})`;
    const repeat = schedule.repeat ? `, then ${describeRepeat({ ...schedule.repeat }, schedule.start)}` : '';
    const how =
        schedule.kind === 'timer' || schedule.kind === 'alarm'
            ? ' It rings on Telegram until the user presses Stop (or Snooze).'
            : schedule.kind === 'script'
              ? ` It runs ${schedule.script}${schedule.args.length ? ` with ${schedule.args.join(' ')}` : ''}; ${NOTIFY_ON[schedule.notifyOn]}`
              : schedule.notify.untilAcknowledged
                ? ' It is sent on Telegram until the user presses Got it.'
                : ' It is sent on Telegram.';
    return `Set: ${schedule.kind} "${schedule.title}" ${when}${repeat}.${how} Id ${schedule._id}. Confirm it to the user with that time, briefly.`;
}
