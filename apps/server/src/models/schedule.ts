import { WhenError, describeIn, describeRepeat, describeTime, nextAfter, parseSpokenDuration, parseWhen, type Repeat } from '@jarvis/shared';

import type { ChangeInfo } from '@jarvis/ledger-db';

import type { Database } from '../db/index.ts';
import { Schedules } from '../db/collections.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import {
    MAX_SCHEDULES,
    REPEAT_EVERY_MAX,
    REPEAT_EVERY_MIN,
    SNOOZE_MAX,
    ScheduleError,
    type Id,
    type Notification,
    type NotificationSend,
    type NotificationSource,
    type Schedule,
    type ScheduleChange,
    type ScheduleListView,
    type ScheduleSet,
    type ScheduleUpdate,
    type ScheduleView,
    type ScriptRun
} from '../types/index.ts';
import { endText } from './script.ts';

/** A repeat missed by more than this (Jarvis was off) waits for its next time. */
const GRACE_MS = 30 * 60_000;
/** A task's model gets this long; then the owner is told it couldn't run. */
const TASK_TIMEOUT_MS = 2 * 60_000;
/** A done one-off is kept this long (to show), then removed. */
const KEEP_DONE_MS = 24 * 3_600_000;
/** The clock never sleeps longer than this, so a clock change or a sleeping machine doesn't hold it up long. */
const MAX_SLEEP_MS = 60_000;
/** The timers and alarms a phone is sent ahead (docs/android.md): those due within this, and at most so many. */
export const UPCOMING_MS = 24 * 3_600_000;
export const UPCOMING_MAX = 50;

/** One run of a timer or alarm still to come: which schedule, the time it is due (which names the run), and when it rings. */
export interface UpcomingRun {
    schedule: Id;
    kind: 'timer' | 'alarm';
    /** As its notification will be titled: "⏰ Wake up". */
    title: string;
    due: Date;
    /** When it rings: `due`, or the end of its snooze. */
    at: Date;
}

/** A task's answer that says there is nothing to tell. */
const NOTHING = /^\W*(nothing|nothing to (tell|report|say)|no reply|none|n\/a)\W*$/i;

/** What the schedules need from the notifications. */
export interface ScheduleNotifier {
    send(input: NotificationSend, source: NotificationSource): Promise<Notification>;
    cancel(id: Id): Promise<boolean>;
    get(id: Id): Promise<Notification>;
}

/** What a task needs from the conversations: a fresh, unattended reply in its conversation (`ConversationModel.runTask`). */
export interface TaskRunner {
    runTask(
        task: { conversationId: Id | null; title: string; agent: Id | null; text: string; allowChanges: boolean },
        signal: AbortSignal
    ): Promise<{ conversationId: Id; message?: { text: string }; error?: AppError }>;
}

/** What a script schedule needs from the scripts (docs/scripts.md, On a schedule): `ScriptModel`. */
export interface ScriptRunner {
    /** Runs a saved script and resolves when it has ended; null: the Scripts provider is off (skipped). */
    runScheduled(name: string, args: string[], scheduleId: Id): Promise<ScriptRun | null>;
    /** Null when a schedule may run it; else why not, in words. */
    schedulable(name: string): Promise<string | null>;
    /** When its run going now started, if one is. */
    runningSince(name: string): Promise<Date | null>;
}

/** Failures in a row that pause a script schedule. */
const SCRIPT_FAILURES_MAX = 5;

/** What the schedule model receives. `now` is for tests. */
export interface ScheduleContext {
    logger: Logger;
    db: Database;
    notifier: ScheduleNotifier;
    tasks: TaskRunner | null;
    /** The scripts, for a script schedule: a getter, as they may be made after. */
    scripts?: () => ScriptRunner;
    /** How timers and alarms ring, and the default Snooze (ms). */
    settings: { ring: { every: number; times: number }; snooze: number };
    /** Called when the schedules change (set, changed, gone off, deleted): the open screens are told. */
    onChange?: () => void;
    now?: () => Date;
}

/**
 * Timers, alarms, reminders and tasks (docs/schedules.md). One clock wakes for the soonest one due; it goes off by its
 * kind: a timer or alarm rings (a notification repeated until ⏹ Stop), a reminder sends its message, a task runs its
 * instructions as a fresh reply and sends the answer. Missed while Jarvis was off: a one-off goes off late, a repeat
 * only if it was due in the last 30 minutes. Kept in the database.
 */
export class ScheduleModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly notifier: ScheduleNotifier;
    private readonly tasks: TaskRunner | null;
    private readonly scripts: (() => ScriptRunner) | null;
    /** The script schedules' runs going now (they don't hold up the clock). */
    private readonly scriptRuns = new Set<Promise<void>>();
    private settings: ScheduleContext['settings'];
    private readonly now: () => Date;
    private readonly onChange: () => void;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private stopped = true;
    /** The schedules going off now, so the clock doesn't fire one twice. */
    private readonly firing = new Set<Id>();
    /** Tasks run one at a time, in order. */
    private taskQueue: Promise<void> = Promise.resolve();
    /** The clock's run under way, if any. */
    private ticking: Promise<void> = Promise.resolve();
    private readonly abort = new AbortController();

    constructor(ctx: ScheduleContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.notifier = ctx.notifier;
        this.tasks = ctx.tasks;
        this.scripts = ctx.scripts ?? null;
        this.settings = ctx.settings;
        this.now = ctx.now ?? (() => new Date());
        this.onChange = ctx.onChange ?? (() => undefined);
        // An undo, a redo or a version put back changes schedules this model didn't (docs/undo.md, When an undo changes
        // what a model holds): one gone stops ringing, and the clock is set again for what is there now.
        this.db.change.follow([Schedules.name], (change) => this.followed(change));
    }

    /** A change to the schedules no model made: what it took away stops ringing, and the clock is set again. */
    private async followed(change: ChangeInfo): Promise<void> {
        for (const record of change.records) {
            if (record.collection !== Schedules.name) continue;
            const now = await this.db.assistant.schedule.findOne(record.id);
            if (now?.enabled) continue;
            const before = (record.v > 1 ? await this.db.change.version(Schedules.name, record.id, record.v - 1) : null) as Schedule | null | undefined;
            if (before) await this.stopRinging(before);
        }
        await this.tick();
    }

    /** The `schedule` settings changed (docs/settings.md): the next ring and snooze use them. */
    public applySettings(settings: ScheduleContext['settings']): void {
        this.settings = settings;
    }

    /** Starts the clock: anything missed while Jarvis was off goes off now (or is skipped, by the rules above). */
    public async start(): Promise<void> {
        this.stopped = false;
        await this.tick();
        this.logger.debug('Schedule model started.');
    }

    public async stop(): Promise<void> {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.abort.abort();
        await this.settled();
    }

    /** Resolves once what is going off now has gone off, tasks included (tests, and `stop`). */
    public async settled(): Promise<void> {
        await this.ticking;
        await this.taskQueue;
        await Promise.all([...this.scriptRuns]);
    }

    /** Every schedule, soonest first; paused and done last. */
    public async list(): Promise<ScheduleListView> {
        const all = await this.db.assistant.schedule.findAll();
        const views = await Promise.all(all.map((schedule) => this.view(schedule)));
        const rank = (schedule: Schedule) => (schedule.next && schedule.enabled ? schedule.next.getTime() : schedule.pausedLeft !== null ? Number.MAX_SAFE_INTEGER - 1 : Number.MAX_SAFE_INTEGER);
        return { schedules: views.sort((a, b) => rank(a) - rank(b) || a._id - b._id) };
    }

    public async get(id: Id): Promise<Schedule> {
        const schedule = await this.db.assistant.schedule.findOne(id);
        if (!schedule) throw new AppError(StatusCode.NotFound, 'api.schedule.notFound');
        return schedule;
    }

    /** Makes one from what the model passed. Throws `ScheduleError` with words for the model. */
    public async create(input: ScheduleSet, source: Schedule['source']): Promise<Schedule> {
        const all = await this.db.assistant.schedule.findAll();
        if (all.filter((item) => item.next !== null || item.pausedLeft !== null).length >= MAX_SCHEDULES) throw new ScheduleError(`There are already ${MAX_SCHEDULES} schedules: cancel some first.`);
        const now = this.now();
        if (input.kind === 'task' && !input.instructions) throw new ScheduleError('A task needs its instructions: what to do when it goes off.');
        if (input.kind === 'script') {
            if (!input.script) throw new ScheduleError('A script schedule needs its script: the saved script’s name (scripts__list).');
            if (!this.scripts) throw new ScheduleError('Scripts aren’t available.');
            const why = await this.scripts().schedulable(input.script);
            if (why) throw new ScheduleError(why);
        } else if (!input.title) throw new ScheduleError('It needs a name: title.');
        const when = this.when(input.kind, input, now);
        const schedule: Schedule = {
            _id: generateId(),
            createdAt: now,
            updatedAt: now,
            kind: input.kind,
            title: input.title || (input.script ?? ''),
            message: input.message ?? '',
            instructions: input.kind === 'task' ? (input.instructions ?? '') : '',
            ...when,
            enabled: true,
            pausedLeft: null,
            notify: this.notifyOf(input),
            snooze: input.snooze ? this.duration(input.snooze, 'snooze', SNOOZE_MAX) : this.settings.snooze,
            agent: null,
            allowChanges: input.kind === 'task' && input.allowChanges === true,
            conversationId: null,
            script: input.kind === 'script' ? input.script! : '',
            args: input.kind === 'script' ? (input.args ?? []) : [],
            notifyOn: input.kind === 'script' ? (input.notifyOn ?? 'failure') : 'failure',
            failures: 0,
            source,
            last: null
        };
        await this.db.assistant.schedule.insertOne(schedule);
        this.logger.info({ scheduleId: schedule._id, kind: schedule.kind, next: schedule.next, repeat: schedule.repeat }, 'Schedule set.');
        await this.tick();
        return schedule;
    }

    /** Changes one: its words, its time, its notification, on or off, a timer's pause, resume or more time. Throws `ScheduleError`. */
    public async change(id: Id, input: ScheduleChange): Promise<Schedule> {
        const schedule = await this.get(id);
        const now = this.now();
        const next: Schedule = { ...schedule, updatedAt: now };
        if (input.title !== undefined) next.title = input.title;
        if (input.message !== undefined) next.message = input.message;
        if (input.instructions !== undefined && schedule.kind === 'task') next.instructions = input.instructions;
        if (input.allowChanges !== undefined && schedule.kind === 'task') next.allowChanges = input.allowChanges;
        if (input.args !== undefined && schedule.kind === 'script') next.args = input.args;
        if (input.notifyOn !== undefined && schedule.kind === 'script') next.notifyOn = input.notifyOn;
        // Resumed: its failures in a row start again.
        if (input.enabled === true && schedule.kind === 'script') next.failures = 0;
        if (input.snooze !== undefined) next.snooze = this.duration(input.snooze, 'snooze', SNOOZE_MAX);
        if (input.untilAcknowledged !== undefined || input.notifyEvery !== undefined || input.notifyTimes !== undefined)
            next.notify = this.notifyOf({ ...schedule.notify, ...input, untilAcknowledged: input.untilAcknowledged ?? schedule.notify.untilAcknowledged });
        if (input.in || input.time || input.date || input.repeat || input.days || input.every || input.until) {
            Object.assign(next, this.when(schedule.kind, input, now), { pausedLeft: null, enabled: true });
        }
        Object.assign(next, this.timing(next, input, now));
        await this.db.assistant.schedule.replaceOne(next);
        this.logger.info({ scheduleId: id, change: Object.keys(input) }, 'Schedule changed.');
        await this.tick();
        return next;
    }

    /** The screen's changes: on or off, a timer's pause, resume or more time (`add`, ms). */
    public async update(id: Id, input: ScheduleUpdate): Promise<void> {
        const schedule = await this.get(id);
        if ((input.pause || input.resume || input.add) && schedule.kind !== 'timer') throw new AppError(StatusCode.BadRequest, 'api.schedule.notTimer');
        const next: Schedule = { ...schedule, updatedAt: this.now(), ...this.timing(schedule, { ...input, add: undefined }, this.now()) };
        if (input.add) Object.assign(next, this.addTime(next, input.add));
        await this.db.assistant.schedule.replaceOne(next);
        await this.tick();
    }

    /** Deletes one, and stops its notification if it is ringing. */
    public async delete(id: Id): Promise<Schedule> {
        const schedule = await this.get(id);
        await this.db.assistant.schedule.deleteOne(id);
        await this.stopRinging(schedule);
        this.logger.info({ scheduleId: id }, 'Schedule deleted.');
        await this.tick();
        return schedule;
    }

    /** A repeat skips its next time, and goes on after. Throws `ScheduleError` for one that doesn't repeat. */
    public async skipNext(id: Id): Promise<Schedule> {
        const schedule = await this.get(id);
        if (!schedule.repeat || !schedule.next) throw new ScheduleError(`"${schedule.title}" doesn't repeat: cancel it instead.`);
        const next = { ...schedule, next: nextAfter(schedule.start, toRepeat(schedule.repeat), schedule.next), updatedAt: this.now() };
        await this.db.assistant.schedule.replaceOne(next);
        await this.tick();
        return next;
    }

    /** Goes off now, as if it were due; its next time doesn't move. */
    public async runNow(id: Id): Promise<void> {
        const schedule = await this.get(id);
        await this.goOff(schedule, this.now(), false);
    }

    /** By id, or by title (exact, then partial), for the model ("cancel the oven timer"). */
    public async find(query: string): Promise<Schedule[]> {
        const all = await this.db.assistant.schedule.findAll();
        const text = query.trim().toLowerCase();
        if (!text) return [];
        const byId = all.filter((item) => String(item._id) === text);
        if (byId.length) return byId;
        const exact = all.filter((item) => item.title.toLowerCase() === text);
        if (exact.length) return exact;
        const words = text
            .replace(/\b(the|my|a|an|timer|alarm|reminder|task|schedule|one)\b/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        return all.filter((item) => item.title.toLowerCase().includes(text) || (words !== '' && item.title.toLowerCase().includes(words)));
    }

    /** One line about it, for the model: `alarm "Wake up" [id 12]: tomorrow at 05:00 (in 9 hours), every weekday at 05:00`. */
    public describe(schedule: Schedule): string {
        const now = this.now();
        let when: string;
        if (schedule.kind === 'timer' && schedule.pausedLeft !== null) when = `paused, ${clock(schedule.pausedLeft)} left`;
        else if (!schedule.enabled) when = 'paused';
        else if (!schedule.next) when = 'done';
        else if (schedule.kind === 'timer') when = `${clock(schedule.next.getTime() - now.getTime())} left, ends ${describeTime(schedule.next, now)}`;
        else when = `${describeTime(schedule.next, now)} (${describeIn(schedule.next.getTime() - now.getTime())})`;
        const repeat = schedule.repeat ? `, ${describeRepeat(toRepeat(schedule.repeat), schedule.start)}` : '';
        const script = schedule.kind === 'script' ? ` (runs ${schedule.script}${schedule.args.length ? ` ${schedule.args.join(' ')}` : ''}; tells on ${schedule.notifyOn})` : '';
        return `${schedule.kind} "${schedule.title}" [id ${schedule._id}]: ${when}${repeat}${script}`;
    }

    /**
     * The timers and alarms due in the next day (`within`), soonest first, for a phone to set ahead (docs/android.md,
     * Notifications): every run of each one running (a repeat's too), and one snoozed at the end of its snooze. Paused
     * ones aren't there.
     */
    public async upcoming(within = UPCOMING_MS): Promise<UpcomingRun[]> {
        const end = this.now().getTime() + within;
        const runs: UpcomingRun[] = [];
        for (const schedule of await this.db.assistant.schedule.findAll()) {
            if (schedule.kind !== 'timer' && schedule.kind !== 'alarm') continue;
            const kind = schedule.kind;
            if (schedule.last?.notificationId) {
                const rung = await this.notifier.get(schedule.last.notificationId).catch(() => null);
                if (rung?.status === 'snoozed' && rung.nextAt && rung.source.due && rung.nextAt.getTime() <= end)
                    runs.push({ schedule: schedule._id, kind, title: rung.title, due: rung.source.due, at: rung.nextAt });
            }
            if (!schedule.enabled) continue;
            let due = schedule.next;
            for (let count = 0; due && due.getTime() <= end && count < UPCOMING_MAX; count++) {
                runs.push({ schedule: schedule._id, kind, title: this.notification(schedule, due).title, due, at: due });
                due = schedule.repeat ? nextAfter(schedule.start, toRepeat(schedule.repeat), due) : null;
            }
        }
        return runs.sort((a, b) => a.at.getTime() - b.at.getTime() || a.schedule - b.schedule).slice(0, UPCOMING_MAX);
    }

    // ------------------------------------------------------------------ the clock

    /** Fires what is due, removes old done one-offs, and sleeps until the next. One at a time. */
    private tick(): Promise<void> {
        this.onChange();
        this.ticking = this.ticking.then(() => this.tickOnce()).catch((error: unknown) => this.logger.error({ err: error }, 'The schedule clock failed.'));
        return this.ticking;
    }

    private async tickOnce(): Promise<void> {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        if (this.stopped) return;
        const now = this.now();
        let soonest = Infinity;
        for (const schedule of await this.db.assistant.schedule.findAll()) {
            if (schedule.next === null && schedule.pausedLeft === null && schedule.last && now.getTime() - schedule.last.at.getTime() > KEEP_DONE_MS) {
                await this.db.assistant.schedule.deleteOne(schedule._id);
                continue;
            }
            if (!schedule.enabled || !schedule.next || this.firing.has(schedule._id)) continue;
            if (schedule.next.getTime() <= now.getTime() + 250) await this.fire(schedule, now);
            else soonest = Math.min(soonest, schedule.next.getTime() - now.getTime());
        }
        if (this.stopped) return;
        this.timer = setTimeout(() => void this.tick(), Math.max(50, Math.min(soonest, MAX_SLEEP_MS)));
        this.timer.unref?.();
    }

    /** It is due: moved on to its next time first (so a crash can't fire it again and again), then it goes off. */
    private async fire(schedule: Schedule, now: Date): Promise<void> {
        const due = schedule.next!;
        const lateBy = now.getTime() - due.getTime();
        const moved: Schedule = { ...schedule, next: schedule.repeat ? nextAfter(schedule.start, toRepeat(schedule.repeat), new Date(Math.max(due.getTime(), now.getTime()))) : null };
        if (schedule.repeat && lateBy > GRACE_MS) {
            moved.last = { at: now, result: 'skipped', note: `Missed ${describeTime(due, now)}: Jarvis was off.` };
            await this.db.assistant.schedule.replaceOne(moved);
            this.logger.info({ scheduleId: schedule._id, due }, 'Schedule skipped: missed while Jarvis was off.');
            return;
        }
        await this.db.assistant.schedule.replaceOne(moved);
        await this.goOff(moved, due, lateBy > 60_000);
    }

    /** Sends what it sends: a ring, a message, or (queued) a task's answer. */
    private async goOff(schedule: Schedule, due: Date, late: boolean): Promise<void> {
        this.firing.add(schedule._id);
        const run = async () => {
            try {
                await this.deliver(schedule, due, late);
            } catch (error) {
                this.logger.error({ err: error, scheduleId: schedule._id }, 'A schedule failed to go off.');
            } finally {
                this.firing.delete(schedule._id);
            }
        };
        if (schedule.kind === 'script') {
            // A script's run doesn't hold up the clock, nor wait in the task queue.
            const going = run().finally(() => this.scriptRuns.delete(going));
            this.scriptRuns.add(going);
            return;
        }
        if (schedule.kind !== 'task') return run();
        this.taskQueue = this.taskQueue.then(run);
    }

    private async deliver(schedule: Schedule, due: Date, late: boolean): Promise<void> {
        if (schedule.kind === 'script') return this.runScript(schedule);
        const now = this.now();
        await this.stopRinging(schedule);
        const lateNote = late ? `\n(Late: it was due ${describeTime(due, now)}, while Jarvis was off.)` : '';
        // The run is named by when it was due, so a phone's alarm set ahead for it is matched (docs/android.md).
        const source: NotificationSource = { kind: 'schedule', id: schedule._id, due };
        let input: NotificationSend | null;
        let note: string | undefined;
        let conversationId = schedule.conversationId;
        if (schedule.kind === 'task') {
            const answer = await this.runTask(schedule);
            conversationId = answer.conversationId ?? conversationId;
            note = answer.note;
            input = answer.text === null ? null : { title: schedule.title, text: answer.text + lateNote, ...this.notifyInput(schedule) };
        } else input = { ...this.notification(schedule, due), ...this.notifyInput(schedule) };
        if (input) input.text += input.text.endsWith(lateNote) ? '' : lateNote;

        let last: Schedule['last'];
        if (!input) last = { at: now, result: 'quiet', ...(note ? { note } : {}) };
        else {
            try {
                const sent = await this.notifier.send(input, source);
                // Acknowledged already: stopped on a phone, where it rang first (its own alarm, set ahead).
                const ok = sent.sends.some((send) => send.ok) || sent.status === 'acknowledged';
                last = { at: now, result: !ok ? 'failed' : late ? 'late' : 'sent', notificationId: sent._id, ...(note ? { note } : !ok ? { note: sent.sends.at(-1)?.error ?? 'Not sent.' } : {}) };
            } catch (error) {
                last = { at: now, result: 'failed', note: error instanceof AppError ? error.key : (error as Error).message.slice(0, 500) };
            }
        }
        const current = await this.db.assistant.schedule.findOne(schedule._id);
        if (current) await this.db.assistant.schedule.replaceOne({ ...current, last, conversationId });
        this.onChange();
        this.logger.info({ scheduleId: schedule._id, kind: schedule.kind, result: last.result }, 'Schedule went off.');
    }

    /**
     * A script schedule goes off (docs/scripts.md, On a schedule): its script runs, unattended (refused at once if a rule
     * it needs is gone); what is sent is as `notifyOn` says; five failures in a row pause it. Still running from last
     * time: this time is skipped.
     */
    private async runScript(schedule: Schedule): Promise<void> {
        const now = this.now();
        const source: NotificationSource = { kind: 'schedule', id: schedule._id };
        let last: NonNullable<Schedule['last']>;
        let failures = schedule.failures;
        let pause = false;
        const since = this.scripts ? await this.scripts().runningSince(schedule.script) : null;
        const run =
            !this.scripts || since
                ? null
                : await this.scripts()
                      .runScheduled(schedule.script, schedule.args, schedule._id)
                      .catch((error: unknown) => {
                          this.logger.warn({ err: error, scheduleId: schedule._id }, 'A script schedule couldn’t run.');
                          return error instanceof Error ? error : new Error(String(error));
                      });
        if (!this.scripts) last = { at: now, result: 'skipped', note: 'Scripts aren’t available.' };
        else if (since) last = { at: now, result: 'skipped', note: `Still running from ${clockTime(since)}.` };
        else if (run === null) last = { at: now, result: 'skipped', note: 'Scripts are off.' };
        else if (run instanceof Error) {
            failures++;
            last = { at: now, result: 'failed', note: run.message.slice(0, 500) };
        } else {
            const failed = run.status !== 'done' && run.status !== 'stopped';
            failures = failed ? failures + 1 : 0;
            pause = failed && failures >= SCRIPT_FAILURES_MAX;
            const output = run.output.trim();
            const tell = schedule.notifyOn === 'always' || (schedule.notifyOn === 'output' && (failed || output !== '')) || (schedule.notifyOn === 'failure' && failed);
            const text = pause
                ? `${schedule.script} failed ${failures} times in a row: paused. Ask me to resume it.\n${scriptEnd(run)}`
                : run.status === 'done' && output && schedule.notifyOn !== 'failure'
                  ? output
                  : scriptEnd(run);
            let notificationId: Id | undefined;
            let sendFailed = false;
            if (tell || (pause && schedule.notifyOn !== 'never')) {
                try {
                    const sent = await this.notifier.send({ title: `📜 ${schedule.title}`, text: text.slice(0, 4000), ...this.notifyInput(schedule) }, source);
                    notificationId = sent._id;
                    sendFailed = !sent.sends.some((send) => send.ok);
                } catch (error) {
                    sendFailed = true;
                    this.logger.warn({ err: error, scheduleId: schedule._id }, 'A script schedule’s notification couldn’t be sent.');
                }
            }
            const result = failed || sendFailed ? 'failed' : notificationId ? 'sent' : 'quiet';
            last = { at: now, result, note: scriptEnd(run).slice(0, 500), runId: run._id, ...(notificationId ? { notificationId } : {}) };
        }
        const current = await this.db.assistant.schedule.findOne(schedule._id);
        if (current) await this.db.assistant.schedule.replaceOne({ ...current, last, failures, ...(pause ? { enabled: false } : {}) });
        this.onChange();
        this.logger.info({ scheduleId: schedule._id, kind: schedule.kind, result: last.result, failures, paused: pause }, 'Schedule went off.');
    }

    /** A task's answer: its text, null for nothing to tell, or the reason it couldn't run (sent as the notification). */
    private async runTask(schedule: Schedule): Promise<{ text: string | null; conversationId?: Id; note?: string }> {
        if (!this.tasks) return { text: `Couldn't run "${schedule.title}": tasks aren't available.`, note: 'No task runner.' };
        const repeat = schedule.repeat ? `, ${describeRepeat(toRepeat(schedule.repeat), schedule.start)}` : '';
        const text = `(Scheduled task "${schedule.title}"${repeat}. Nobody is watching: your answer is sent to me as a notification. If there is nothing to tell me, answer only "nothing".)\n\n${schedule.instructions}`;
        try {
            const end = await this.tasks.runTask(
                { conversationId: schedule.conversationId, title: schedule.title, agent: schedule.agent, text, allowChanges: schedule.allowChanges },
                AbortSignal.any([AbortSignal.timeout(TASK_TIMEOUT_MS), this.abort.signal])
            );
            const answer = end.message?.text.trim() ?? '';
            if (end.error && !answer) return { text: `Couldn't run "${schedule.title}": ${reason(end.error)}.`, conversationId: end.conversationId, note: end.error.key };
            if (!answer || NOTHING.test(answer)) return { text: null, conversationId: end.conversationId, note: 'Nothing to tell.' };
            return { text: answer, conversationId: end.conversationId };
        } catch (error) {
            this.logger.warn({ err: error, scheduleId: schedule._id }, 'A task failed.');
            return { text: `Couldn't run "${schedule.title}": ${(error as Error).message}.`, note: (error as Error).message.slice(0, 500) };
        }
    }

    /** What a timer, alarm or reminder sends. */
    private notification(schedule: Schedule, due: Date): { title: string; text: string } {
        if (schedule.kind === 'timer') {
            const length = describeIn(schedule.duration ?? 0).replace(/^in /, '');
            return { title: `⏲ ${schedule.title}`, text: `${length} ${/^1 /.test(length) ? 'is' : 'are'} up.${schedule.message ? `\n${schedule.message}` : ''}` };
        }
        if (schedule.kind === 'alarm') return { title: `⏰ ${schedule.title}`, text: schedule.message || `It's ${clockTime(due)}.` };
        return schedule.message && schedule.message !== schedule.title ? { title: schedule.title, text: schedule.message } : { title: '', text: schedule.title };
    }

    /** How its notification is sent: timers and alarms ring; reminders and tasks as asked. All may be snoozed. */
    private notifyInput(schedule: Schedule): Partial<NotificationSend> {
        if (schedule.kind === 'timer' || schedule.kind === 'alarm') return { ring: true, every: this.settings.ring.every, times: this.settings.ring.times, snooze: schedule.snooze };
        if (!schedule.notify.untilAcknowledged) return {};
        return {
            untilAcknowledged: true,
            ...(schedule.notify.every ? { every: schedule.notify.every } : {}),
            ...(schedule.notify.times ? { times: schedule.notify.times } : {}),
            snooze: schedule.snooze
        };
    }

    /** Stops its last notification if it is still ringing or waiting: only one at a time per schedule. */
    private async stopRinging(schedule: Schedule): Promise<void> {
        if (!schedule.last?.notificationId) return;
        await this.notifier.cancel(schedule.last.notificationId).catch(() => false);
    }

    // ------------------------------------------------------------------ parts

    /** When, from what was said: a timer's length from now, or the first time and the repeat. */
    private when(kind: Schedule['kind'], input: Partial<ScheduleSet>, now: Date): Pick<Schedule, 'start' | 'repeat' | 'next' | 'duration'> {
        try {
            if (kind === 'timer') {
                if (!input.in) throw new ScheduleError('A timer needs its length: "in", e.g. "5m".');
                if (input.repeat || input.every || input.days) throw new ScheduleError('A timer doesn’t repeat: for that, set an alarm or a reminder.');
                const duration = parseSpokenDuration(input.in);
                if (duration < 1000) throw new ScheduleError('That is too short for a timer.');
                return { start: now, repeat: null, next: new Date(now.getTime() + duration), duration };
            }
            const when = parseWhen({ in: input.in, time: input.time, date: input.date, repeat: input.repeat, days: input.days, every: input.every, until: input.until }, now);
            return { start: when.start, repeat: when.repeat ? fromRepeat(when.repeat) : null, next: when.start, duration: null };
        } catch (error) {
            if (error instanceof WhenError) throw new ScheduleError(error.message);
            throw error;
        }
    }

    /** On or off, and a timer's pause and resume. */
    private timing(schedule: Schedule, input: { enabled?: boolean; pause?: boolean; resume?: boolean; add?: string }, now: Date): Partial<Schedule> {
        const out: Partial<Schedule> = {};
        const timer = schedule.kind === 'timer';
        const pause = input.pause === true || (timer && input.enabled === false);
        const resume = input.resume === true || (timer && input.enabled === true);
        if (timer && pause && schedule.next) return { pausedLeft: Math.max(0, schedule.next.getTime() - now.getTime()), next: null };
        if (timer && resume && schedule.pausedLeft !== null) Object.assign(out, { next: new Date(now.getTime() + schedule.pausedLeft), pausedLeft: null });
        if (!timer && input.enabled !== undefined && input.enabled !== schedule.enabled) {
            out.enabled = input.enabled;
            // Back on: from now, not everything missed while it was off.
            if (input.enabled && schedule.repeat) out.next = nextAfter(schedule.start, toRepeat(schedule.repeat), now);
        }
        if (input.add) Object.assign(out, this.addTime({ ...schedule, ...out }, this.duration(input.add, 'add', 86_400_000, 1000)));
        return out;
    }

    /** More time on a timer, running or paused. */
    private addTime(schedule: Schedule, ms: number): Partial<Schedule> {
        if (schedule.kind !== 'timer') throw new ScheduleError('Only a timer can be given more time: change the time instead.');
        if (schedule.pausedLeft !== null) return { pausedLeft: schedule.pausedLeft + ms, duration: (schedule.duration ?? 0) + ms };
        if (!schedule.next) throw new ScheduleError(`The "${schedule.title}" timer has finished: set a new one.`);
        return { next: new Date(schedule.next.getTime() + ms), duration: (schedule.duration ?? 0) + ms };
    }

    private notifyOf(input: { untilAcknowledged?: boolean; notifyEvery?: string; notifyTimes?: number }): Schedule['notify'] {
        const every = input.notifyEvery ? this.duration(input.notifyEvery, 'notifyEvery', REPEAT_EVERY_MAX) : undefined;
        const until = input.untilAcknowledged === true || every !== undefined || input.notifyTimes !== undefined;
        return { untilAcknowledged: until, ...(until && every ? { every } : {}), ...(until && input.notifyTimes ? { times: input.notifyTimes } : {}) };
    }

    /** A duration the model wrote ("5m"), within limits; `ScheduleError` naming the field otherwise. */
    private duration(text: string, field: string, max: number, min = REPEAT_EVERY_MIN): number {
        let ms: number;
        try {
            ms = parseSpokenDuration(text);
        } catch (error) {
            throw new ScheduleError(error instanceof Error ? `${field}: ${error.message}` : `${field}: not a duration.`);
        }
        if (ms < min || ms > max) throw new ScheduleError(`${field}: from ${describeIn(min).replace(/^in /, '')} to ${describeIn(max).replace(/^in /, '')}.`);
        return ms;
    }

    private async view(schedule: Schedule): Promise<ScheduleView> {
        let ringing: ScheduleView['ringing'] = null;
        if (schedule.last?.notificationId) {
            const notification = await this.notifier.get(schedule.last.notificationId).catch(() => null);
            if (notification && (notification.status === 'waiting' || notification.status === 'snoozed')) ringing = { notificationId: notification._id, status: notification.status };
        }
        return { ...schedule, repeatText: schedule.repeat ? describeRepeat(toRepeat(schedule.repeat), schedule.start) : null, ringing };
    }
}

/** The stored repeat as `when.ts` takes it, and back: the same fields. */
function toRepeat(repeat: NonNullable<Schedule['repeat']>): Repeat {
    return { ...repeat };
}

function fromRepeat(repeat: Repeat): NonNullable<Schedule['repeat']> {
    return {
        every: repeat.every,
        ...(repeat.interval !== undefined ? { interval: repeat.interval } : {}),
        ...(repeat.days?.length ? { days: repeat.days } : {}),
        ...(repeat.until ? { until: repeat.until } : {})
    };
}

/** "4:05", "1:02:30": what is left on a timer. */
function clock(ms: number): string {
    const seconds = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** "06:45". */
function clockTime(date: Date): string {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** How a script's run ended, in a line: "finished in 2.1 s: …", "failed: …" (docs/scripts.md, On a schedule). */
function scriptEnd(run: ScriptRun): string {
    return endText(run);
}

/** Why a task's reply failed, in a few words. */
function reason(error: AppError): string {
    if (error.key === 'api.conversation.noModel') return 'no model is chosen';
    if (error.key === 'api.conversation.emptyReply') return 'the model gave no answer';
    return `the model failed (${error.key})`;
}
