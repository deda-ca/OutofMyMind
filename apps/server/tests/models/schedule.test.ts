import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../../src/db/index.ts';
import { ScheduleModel, type ScheduleNotifier, type ScriptRunner, type TaskRunner } from '../../src/models/schedule.ts';
import { ScheduleError, type Notification, type NotificationSend, type NotificationSource, type ScheduleSet, type ScriptRun } from '../../src/types/index.ts';
import { AppError, StatusCode, createLogger } from '../../src/utility/index.ts';

// Timers, alarms, reminders and tasks (docs/schedules.md) with a fake notifier, a fake task runner and a fake clock: what
// each kind sends, repeats, pause and resume, timers' time, missed runs, and tasks' answers.

/** Records what was sent and cancelled; each send is a notification that is delivered. */
class FakeNotifier implements ScheduleNotifier {
    sent: { input: NotificationSend; source: NotificationSource; id: number }[] = [];
    cancelled: number[] = [];
    failing = false;
    private nextId = 1;

    async send(input: NotificationSend, source: NotificationSource): Promise<Notification> {
        if (this.failing) throw new AppError(StatusCode.Conflict, 'api.notification.noChannel');
        const id = this.nextId++;
        this.sent.push({ input, source, id });
        return {
            _id: id,
            createdAt: new Date(),
            title: input.title ?? '',
            text: input.text,
            repeat: null,
            ring: input.ring ?? false,
            snooze: input.snooze ?? null,
            round: 0,
            away: false,
            source,
            status: input.ring || input.untilAcknowledged ? 'waiting' : 'delivered',
            sends: [{ at: new Date(), channel: 'fake', ok: true }],
            nextAt: null,
            endedAt: null,
            acknowledgedVia: null
        };
    }
    async cancel(id: number): Promise<boolean> {
        this.cancelled.push(id);
        return true;
    }
    async get(id: number): Promise<Notification> {
        const found = this.sent.find((item) => item.id === id);
        if (!found) throw new AppError(StatusCode.NotFound, 'api.notification.notFound');
        return { ...(await this.send(found.input, found.source)), _id: id, status: this.cancelled.includes(id) ? 'cancelled' : found.input.ring ? 'waiting' : 'delivered' };
    }
}

/** Answers tasks with `answer` (or fails), recording what it was asked. */
class FakeTasks implements TaskRunner {
    asked: { text: string; conversationId: number | null; allowChanges: boolean }[] = [];
    answer: string | Error = 'Take an umbrella.';
    async runTask(task: { conversationId: number | null; text: string; allowChanges: boolean }): Promise<{ conversationId: number; message?: { text: string }; error?: AppError }> {
        this.asked.push({ text: task.text, conversationId: task.conversationId, allowChanges: task.allowChanges });
        if (this.answer instanceof Error) throw this.answer;
        return { conversationId: 900, message: { text: this.answer } };
    }
}

let dir: string;
let db: Database;
let notifier: FakeNotifier;
let tasks: FakeTasks;
let model: ScheduleModel;
const settings = { ring: { every: 60_000, times: 15 }, snooze: 300_000 };

async function startModel(): Promise<ScheduleModel> {
    const created = new ScheduleModel({ logger: createLogger({ console: false }), db, notifier, tasks, settings });
    await created.start();
    return created;
}

// Monday 30 November 2026, 20:00 local.
const START = new Date(2026, 10, 30, 20, 0);

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(START);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-schedule-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    notifier = new FakeNotifier();
    tasks = new FakeTasks();
    model = await startModel();
});

afterEach(async () => {
    await model.stop();
    vi.useRealTimers();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** Moves the clock on, a minute at a time, letting what goes off finish (it writes the database for real). */
async function minutes(count: number): Promise<void> {
    for (let index = 0; index < count; index++) {
        await vi.advanceTimersByTimeAsync(60_000);
        await model.settled();
    }
}

const set = (input: Partial<ScheduleSet> & Pick<ScheduleSet, 'kind' | 'title'>) => model.create(input as ScheduleSet, { kind: 'conversation', id: 7 });

describe('ScheduleModel', () => {
    it('rings a named timer when it runs out, with Snooze', async () => {
        const timer = await set({ kind: 'timer', title: 'Turn off the oven', in: '5m' });
        expect(timer).toMatchObject({ duration: 300_000, next: new Date(2026, 10, 30, 20, 5), repeat: null });
        expect(model.describe(timer)).toBe('timer "Turn off the oven" [id ' + timer._id + ']: 5:00 left, ends today at 20:05');
        await minutes(4);
        expect(notifier.sent).toHaveLength(0);
        await minutes(1);
        expect(notifier.sent).toEqual([
            {
                input: { title: '⏲ Turn off the oven', text: '5 minutes are up.', ring: true, every: 60_000, times: 15, snooze: 300_000 },
                source: { kind: 'schedule', id: timer._id, due: new Date(2026, 10, 30, 20, 5) },
                id: 1
            }
        ]);
        expect(await model.get(timer._id)).toMatchObject({ next: null, last: { result: 'sent', notificationId: 1 } });
        // Done one-offs are removed after a day.
        await minutes(60 * 24 + 1);
        expect((await model.list()).schedules).toEqual([]);
    });

    it('pauses, resumes and adds time to a timer', async () => {
        const timer = await set({ kind: 'timer', title: 'Tea', in: '4m' });
        await minutes(1);
        await model.update(timer._id, { pause: true });
        expect(await model.get(timer._id)).toMatchObject({ next: null, pausedLeft: 180_000 });
        await minutes(10);
        expect(notifier.sent).toHaveLength(0);
        await model.change(timer._id, { resume: true, add: '2m' });
        expect(await model.get(timer._id)).toMatchObject({ pausedLeft: null, next: new Date(2026, 10, 30, 20, 16), duration: 360_000 });
        await minutes(5);
        expect(notifier.sent).toHaveLength(1);
        expect(notifier.sent[0]!.input.text).toBe('6 minutes are up.');
        await expect(model.update(timer._id, { add: 60_000 })).rejects.toThrow(ScheduleError);
    });

    it('refuses a timer that repeats, and one with no length', async () => {
        await expect(set({ kind: 'timer', title: 'x', in: '5m', repeat: 'daily' })).rejects.toThrow(/doesn’t repeat/);
        await expect(set({ kind: 'timer', title: 'x', time: '7pm' })).rejects.toThrow(/needs its length/);
        await expect(set({ kind: 'alarm', title: 'x', time: '25:00' })).rejects.toThrow(/isn't a valid time/);
    });

    it('rings an alarm at its time, every weekday, stopping the last one that still rings', async () => {
        const alarm = await set({ kind: 'alarm', title: 'Wake up', time: '5am', repeat: 'weekdays', snooze: '10m' });
        expect(alarm.next).toEqual(new Date(2026, 11, 1, 5, 0));
        expect(model.describe(alarm)).toMatch(/tomorrow at 05:00 \(in 9 hours\), every weekday at 05:00$/);
        await minutes(9 * 60);
        expect(notifier.sent.map((item) => item.input)).toEqual([{ title: '⏰ Wake up', text: "It's 05:00.", ring: true, every: 60_000, times: 15, snooze: 600_000 }]);
        expect((await model.get(alarm._id)).next).toEqual(new Date(2026, 11, 2, 5, 0));
        // The next morning: yesterday's, still ringing, is stopped first.
        await minutes(24 * 60);
        expect(notifier.cancelled).toEqual([1]);
        expect(notifier.sent).toHaveLength(2);
    });

    it('sends a reminder as written, once or until ✓ Got it', async () => {
        await set({ kind: 'reminder', title: 'Call Sam', in: '10m' });
        await set({ kind: 'reminder', title: 'Pills', message: 'Take your pills with water.', in: '10m', untilAcknowledged: true, notifyEvery: '2m', notifyTimes: 20 });
        await minutes(10);
        expect(notifier.sent.map((item) => item.input)).toEqual([
            { title: '', text: 'Call Sam' },
            { title: 'Pills', text: 'Take your pills with water.', untilAcknowledged: true, every: 120_000, times: 20, snooze: 300_000 }
        ]);
    });

    it('runs a task fresh, read-only, and sends its answer; nothing to tell sends nothing', async () => {
        const task = await set({ kind: 'task', title: 'Weather', instructions: 'Tell me if I need an umbrella.', time: '7am', repeat: 'daily' });
        await minutes(11 * 60);
        expect(tasks.asked).toHaveLength(1);
        expect(tasks.asked[0]).toMatchObject({ conversationId: null, allowChanges: false });
        expect(tasks.asked[0]!.text).toMatch(/^\(Scheduled task "Weather", every day at 07:00\. .*\n\nTell me if I need an umbrella\.$/s);
        expect(notifier.sent.map((item) => item.input)).toEqual([{ title: 'Weather', text: 'Take an umbrella.' }]);
        expect(await model.get(task._id)).toMatchObject({ conversationId: 900, last: { result: 'sent' } });
        tasks.answer = 'Nothing.';
        await minutes(24 * 60);
        expect(tasks.asked[1]!.conversationId).toBe(900);
        expect(notifier.sent).toHaveLength(1);
        expect((await model.get(task._id)).last).toMatchObject({ result: 'quiet' });
        await expect(set({ kind: 'task', title: 'Empty', time: '8am' })).rejects.toThrow(/needs its instructions/);
    });

    it('tells the owner when a task couldn’t run', async () => {
        tasks.answer = new Error('the engine is down');
        const task = await set({ kind: 'task', title: 'News', instructions: 'Summarise the news.', in: '1m' });
        await minutes(1);
        expect(notifier.sent[0]!.input).toEqual({ title: 'News', text: 'Couldn\'t run "News": the engine is down.' });
        expect((await model.get(task._id)).last?.result).toBe('sent');
    });

    it('goes off now, without moving its next time', async () => {
        const reminder = await set({ kind: 'reminder', title: 'Bins', time: '7pm', repeat: 'weekly' });
        await model.runNow(reminder._id);
        expect(notifier.sent).toHaveLength(1);
        expect((await model.get(reminder._id)).next).toEqual(reminder.next);
    });

    it('pauses a repeat, and back on goes on from now', async () => {
        const reminder = await set({ kind: 'reminder', title: 'Stretch', every: '1h' });
        await model.change(reminder._id, { enabled: false });
        await minutes(5 * 60);
        expect(notifier.sent).toHaveLength(0);
        await model.change(reminder._id, { enabled: true });
        expect((await model.get(reminder._id)).next).toEqual(new Date(2026, 11, 1, 2, 0));
    });

    it('catches up after Jarvis was off: a one-off late, a repeat only within 30 minutes', async () => {
        const once = await set({ kind: 'reminder', title: 'Dentist', time: '21:00' });
        const soon = await set({ kind: 'alarm', title: 'Soon', time: '22:30', repeat: 'daily' });
        const missed = await set({ kind: 'alarm', title: 'Missed', time: '21:00', repeat: 'daily' });
        await model.stop();
        vi.setSystemTime(new Date(2026, 10, 30, 22, 50));
        model = await startModel();
        await model.settled();
        const byTitle = Object.fromEntries(notifier.sent.map((item) => [item.input.title || item.input.text.split('\n')[0], item.input.text]));
        expect(byTitle['Dentist']).toBe('Dentist\n(Late: it was due today at 21:00, while Jarvis was off.)');
        expect(byTitle['⏰ Soon']).toMatch(/Late: it was due today at 22:30/);
        expect(byTitle['⏰ Missed']).toBeUndefined();
        expect(await model.get(missed._id)).toMatchObject({ next: new Date(2026, 11, 1, 21, 0), last: { result: 'skipped' } });
        expect((await model.get(once._id)).last?.result).toBe('late');
        expect((await model.get(soon._id)).next).toEqual(new Date(2026, 11, 1, 22, 30));
    });

    it('finds by id or title, skips a repeat’s next time, and deletes one, stopping it ringing', async () => {
        const oven = await set({ kind: 'timer', title: 'Turn off the oven', in: '1m' });
        const gym = await set({ kind: 'alarm', title: 'Gym', time: '6:30', days: ['mon', 'wed', 'fri'] });
        expect((await model.find('the oven timer')).map((item) => item._id)).toEqual([oven._id]);
        expect((await model.find(String(gym._id))).map((item) => item._id)).toEqual([gym._id]);
        await model.skipNext(gym._id);
        expect((await model.get(gym._id)).next).toEqual(new Date(2026, 11, 4, 6, 30));
        await expect(model.skipNext(oven._id)).rejects.toThrow(/doesn't repeat/);
        await minutes(1);
        await model.delete(oven._id);
        expect(notifier.cancelled).toContain(1);
        await expect(model.get(oven._id)).rejects.toThrow(AppError);
    });

    it('records a failure to send', async () => {
        notifier.failing = true;
        const reminder = await set({ kind: 'reminder', title: 'Hello', in: '1m' });
        await minutes(1);
        expect((await model.get(reminder._id)).last).toMatchObject({ result: 'failed', note: 'api.notification.noChannel' });
    });

    it('lists the soonest first, paused timers after, with the repeat in words', async () => {
        const later = await set({ kind: 'reminder', title: 'Later', time: '23:00', repeat: 'daily' });
        const soon = await set({ kind: 'timer', title: 'Soon', in: '1m' });
        const paused = await set({ kind: 'timer', title: 'Paused', in: '9m' });
        await model.update(paused._id, { pause: true });
        const list = (await model.list()).schedules;
        expect(list.map((item) => item._id)).toEqual([soon._id, later._id, paused._id]);
        expect(list[1]!.repeatText).toBe('every day at 23:00');
    });
});

/** A script runner whose runs end as `outcome` says; records what it ran. */
class FakeScripts implements ScriptRunner {
    ran: { name: string; args: string[]; scheduleId: number }[] = [];
    outcome: Partial<ScriptRun> | null = { status: 'done', output: '' };
    refuse: string | null = null;
    since: Date | null = null;
    async runScheduled(name: string, args: string[], scheduleId: number): Promise<ScriptRun | null> {
        this.ran.push({ name, args, scheduleId });
        if (this.outcome === null) return null;
        return { _id: 500 + this.ran.length, kind: 'script', script: name, durationMs: 400, exitCode: 0, output: '', errors: '', note: '', ...this.outcome } as ScriptRun;
    }
    async schedulable(): Promise<string | null> {
        return this.refuse;
    }
    async runningSince(): Promise<Date | null> {
        return this.since;
    }
}

describe('script schedules (docs/scripts.md, On a schedule)', () => {
    let scripts: FakeScripts;
    let scripted: ScheduleModel;
    const setScript = (input: Partial<ScheduleSet>) => scripted.create({ kind: 'script', ...input } as ScheduleSet, { kind: 'conversation', id: 7 });
    async function tick(count: number): Promise<void> {
        for (let index = 0; index < count; index++) {
            await vi.advanceTimersByTimeAsync(60_000);
            await scripted.settled();
        }
    }

    beforeEach(async () => {
        await model.stop();
        scripts = new FakeScripts();
        scripted = new ScheduleModel({ logger: createLogger({ console: false }), db, notifier, tasks, settings, scripts: () => scripts });
        await scripted.start();
        model = scripted;
    });

    it('runs the script every so often, telling nothing while it works; the title is the script’s', async () => {
        const schedule = await setScript({ script: 'site-check', every: '15m' });
        expect(schedule).toMatchObject({ title: 'site-check', script: 'site-check', args: [], notifyOn: 'failure', repeat: { every: 'minute', interval: 15 } });
        expect(scripted.describe(schedule)).toContain('(runs site-check; tells on failure)');
        await tick(15);
        expect(scripts.ran).toEqual([{ name: 'site-check', args: [], scheduleId: schedule._id }]);
        expect(notifier.sent).toEqual([]);
        expect((await scripted.get(schedule._id)).last).toMatchObject({ result: 'quiet', runId: 501 });
    });

    it('is refused when the script can’t be scheduled (no rules, problems, missing)', async () => {
        scripts.refuse = 'site-check needs the network, which you haven’t allowed: run it once and press Always.';
        await expect(setScript({ script: 'site-check', every: '15m' })).rejects.toThrow(/run it once and press Always/);
        await expect(setScript({ every: '15m' })).rejects.toThrow(/needs its script/);
    });

    it('a failure is told once; output as notifyOn says', async () => {
        scripts.outcome = { status: 'failed', errors: 'TypeError: fetch failed (ECONNREFUSED)', exitCode: 1 };
        const schedule = await setScript({ script: 'site-check', every: '1m' });
        await tick(1);
        expect(notifier.sent.at(-1)).toMatchObject({
            input: { title: '📜 site-check', text: 'failed in 0.4 s: TypeError: fetch failed (ECONNREFUSED)' },
            source: { kind: 'schedule', id: schedule._id }
        });
        expect((await scripted.get(schedule._id)).last).toMatchObject({ result: 'failed', runId: 501 });
        scripts.outcome = { status: 'done', output: 'Up: 200 in 120 ms\n' };
        await scripted.change(schedule._id, { notifyOn: 'output' });
        await tick(1);
        expect(notifier.sent.at(-1)?.input.text).toBe('Up: 200 in 120 ms');
        await scripted.change(schedule._id, { notifyOn: 'always' });
        scripts.outcome = { status: 'done', output: '' };
        await tick(1);
        expect(notifier.sent.at(-1)?.input.text).toBe('finished in 0.4 s, nothing printed.');
        await scripted.change(schedule._id, { notifyOn: 'never' });
        scripts.outcome = { status: 'failed', errors: 'boom' };
        const before = notifier.sent.length;
        await tick(1);
        expect(notifier.sent).toHaveLength(before);
    });

    it('a run refused (a rule taken back) is notified with why', async () => {
        scripts.outcome = { status: 'refused', note: 'site-check needs the network, which isn’t allowed now: run it once and press Always.' };
        await setScript({ script: 'site-check', every: '1m' });
        await tick(1);
        expect(notifier.sent.at(-1)?.input.text).toBe('was refused: site-check needs the network, which isn’t allowed now: run it once and press Always.');
    });

    it('five failures in a row pause it, and say so', async () => {
        scripts.outcome = { status: 'failed', errors: 'boom' };
        const schedule = await setScript({ script: 'site-check', every: '1m' });
        await tick(5);
        const paused = await scripted.get(schedule._id);
        expect(paused).toMatchObject({ enabled: false, failures: 5 });
        expect(notifier.sent.at(-1)?.input.text).toMatch(/^site-check failed 5 times in a row: paused\. Ask me to resume it\./);
        await tick(3);
        expect(scripts.ran).toHaveLength(5);
        await scripted.change(schedule._id, { enabled: true });
        expect((await scripted.get(schedule._id)).failures).toBe(0);
    });

    it('still running from last time: skipped; the provider off: skipped', async () => {
        const schedule = await setScript({ script: 'site-check', every: '1m' });
        scripts.since = new Date(2026, 10, 30, 20, 0);
        await tick(1);
        expect((await scripted.get(schedule._id)).last).toMatchObject({ result: 'skipped', note: 'Still running from 20:00.' });
        scripts.since = null;
        scripts.outcome = null;
        await tick(1);
        expect((await scripted.get(schedule._id)).last).toMatchObject({ result: 'skipped', note: 'Scripts are off.' });
    });
});

describe('following an undo (docs/undo.md, When an undo changes what a model holds)', () => {
    /** The change that wrote the newest version of a schedule. */
    const lastChange = async (id: number) => (await db.change.versions('assistant.schedule', id)).at(-1)!.change;

    it('a deleted timer brought back by an undo through the database is set again, and rings on time', async () => {
        const timer = await set({ kind: 'timer', title: 'Tea', in: '1m' });
        await vi.advanceTimersByTimeAsync(30_000);
        await model.delete(timer._id);
        // The clock now sleeps its longest (a minute from the delete), past the timer's end: only following the undo sets it again.
        await db.change.undo(await lastChange(timer._id));
        await model.settled();
        expect((await model.get(timer._id)).next).toEqual(new Date(2026, 10, 30, 20, 1));
        await vi.advanceTimersByTimeAsync(31_000);
        await model.settled();
        expect(notifier.sent.map((item) => item.input.title)).toEqual(['⏲ Tea']);
    });

    it('an alarm turned off and turned back on by an undo rings at its time', async () => {
        const alarm = await set({ kind: 'alarm', title: 'Wake', time: '20:01' } as ScheduleSet);
        await vi.advanceTimersByTimeAsync(30_000);
        await model.change(alarm._id, { enabled: false });
        await db.change.undo(await lastChange(alarm._id));
        await model.settled();
        await vi.advanceTimersByTimeAsync(31_000);
        await model.settled();
        expect(notifier.sent.map((item) => item.input.title)).toEqual(['⏰ Wake']);
    });

    it('a timer taken away by an undo before it ends never rings', async () => {
        const timer = await set({ kind: 'timer', title: 'Eggs', in: '1m' });
        await db.change.undo(await lastChange(timer._id));
        await model.settled();
        expect((await model.list()).schedules).toEqual([]);
        await minutes(3);
        expect(notifier.sent).toHaveLength(0);
    });
});
