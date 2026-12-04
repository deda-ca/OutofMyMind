import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../../src/db/index.ts';
import { AndroidChannel, alertId, parseAlertId, runId } from '../../src/channels/android.ts';
import type { ChannelHandlers, NotificationChannel } from '../../src/channels/channel.ts';
import type { DeviceLink } from '../../src/models/listen-device.ts';
import { NotificationModel } from '../../src/models/notification.ts';
import { ScheduleModel } from '../../src/models/schedule.ts';
import type { ListenServerMessage, Notification, NotificationChannelView, ScheduleSet } from '../../src/types/index.ts';
import { createLogger } from '../../src/utility/index.ts';

// The `android` notification channel (docs/notifications.md, Android phones; docs/android.md, The socket, for the phone)
// with the real notification and schedule models, a fake clock, and stand-ins for the phones' sessions: `notify` to every
// phone connected, `finished` when it ends anywhere, the phone's buttons, `upcoming`, and what a phone is sent on connecting.

const logger = createLogger({ console: false });

/** A phone's session: what it was sent. */
class Phone implements DeviceLink {
    readonly device: DeviceLink['device'];
    readonly sent: ListenServerMessage[] = [];
    constructor(id = 7, kind: 'android' | 'satellite' = 'android') {
        this.device = { id, name: 'Pixel 6', kind };
    }
    send(message: ListenServerMessage): void {
        this.sent.push(message);
    }
    of<T extends ListenServerMessage['type']>(type: T): Extract<ListenServerMessage, { type: T }>[] {
        return this.sent.filter((message): message is Extract<ListenServerMessage, { type: T }> => message.type === type);
    }
}

/** Another channel (Telegram, say): its buttons are pressed by the test. */
class Other implements NotificationChannel {
    readonly id = 'telegram';
    readonly name = 'Telegram';
    readonly icon = '✈️';
    handlers!: ChannelHandlers;
    sent: number[] = [];
    start(handlers: ChannelHandlers): void {
        this.handlers = handlers;
    }
    async stop(): Promise<void> {}
    view(): NotificationChannelView {
        return { id: this.id, name: this.name, icon: this.icon, status: 'ready', error: null, target: null, lastStranger: null };
    }
    async send(notification: Notification): Promise<string[]> {
        this.sent.push(notification._id);
        return [];
    }
    async ended(): Promise<void> {}
}

// Monday 30 November 2026, 20:00 local.
const START = new Date(2026, 10, 30, 20, 0);

let dir: string;
let db: Database;
let other: Other;
let android: AndroidChannel;
let notification: NotificationModel;
let schedule: ScheduleModel;

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(START);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-android-'));
    db = new Database(path.join(dir, 'db.json'), logger);
    await db.connect();
    other = new Other();
    android = new AndroidChannel({ logger, schedules: () => ({ kind: async (id) => (await db.assistant.schedule.findOne(id))?.kind ?? null, upcoming: () => schedule.upcoming() }) });
    notification = new NotificationModel({ logger, db, channels: [other, android], repeat: { every: 300_000, times: 12 } });
    await notification.start();
    schedule = new ScheduleModel({
        logger,
        db,
        notifier: notification,
        tasks: null,
        settings: { ring: { every: 60_000, times: 15 }, snooze: 300_000 },
        onChange: () => android.refresh()
    });
    await schedule.start();
});

afterEach(async () => {
    await schedule.stop();
    await notification.stop();
    vi.useRealTimers();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** Lets what is under way for the phones finish. */
async function settle(): Promise<void> {
    for (let index = 0; index < 3; index++) {
        await schedule.settled();
        await notification.settled();
        await android.settled();
    }
}

/** Moves the clock on a minute at a time, letting what goes off finish. */
async function minutes(count: number): Promise<void> {
    for (let index = 0; index < count; index++) {
        await vi.advanceTimersByTimeAsync(60_000);
        await settle();
    }
}

async function connect(phone = new Phone()): Promise<Phone> {
    android.connected(phone);
    await settle();
    return phone;
}

const set = (input: Partial<ScheduleSet> & Pick<ScheduleSet, 'kind' | 'title'>) => schedule.create(input as ScheduleSet, { kind: 'conversation', id: 1 });

describe('the android notification channel', () => {
    it('sends a notification to every phone connected, and fails with none', async () => {
        const none = await notification.send({ title: 'Download', text: 'It finished.' }, { kind: 'system' });
        expect(none.sends.find((send) => send.channel === 'android')).toMatchObject({ ok: false, error: 'No Android phone is connected.' });
        expect(none.status).toBe('delivered');

        const [one, two] = [await connect(new Phone(7)), await connect(new Phone(8))];
        const satellite = await connect(new Phone(9, 'satellite'));
        expect(android.view()).toMatchObject({ id: 'android', status: 'ready', target: '2 connected' });
        const sent = await notification.send({ title: 'Pills', text: 'Take them.', untilAcknowledged: true, snooze: 600_000 }, { kind: 'conversation', id: 3 });
        const message = { type: 'notify', id: `n:${sent._id}`, kind: 'message', title: 'Pills', text: 'Take them.', ring: false, ack: true, snooze: 600_000, at: START.getTime() };
        expect(one.of('notify')).toEqual([message]);
        expect(two.of('notify')).toEqual([message]);
        expect(satellite.sent).toEqual([]);
        expect(sent.sends.find((send) => send.channel === 'android')).toMatchObject({ ok: true });

        // Gone: not sent to any more.
        android.disconnected(one);
        android.disconnected(two);
        expect(android.view().target).toBe('0 connected');
    });

    it('tells the phones `finished` when it is acknowledged on another channel', async () => {
        const phone = await connect();
        const sent = await notification.send({ text: 'Call Sam', untilAcknowledged: true }, { kind: 'system' });
        await other.handlers.acknowledge(sent._id, 'telegram');
        expect(phone.sent.at(-1)).toEqual({ type: 'finished', id: `n:${sent._id}` });
        expect(await notification.get(sent._id)).toMatchObject({ status: 'acknowledged', acknowledgedVia: 'telegram' });
    });

    it('sends each repeat again, with the same id', async () => {
        const phone = await connect();
        const sent = await notification.send({ text: 'Call Sam', every: 60_000, times: 3 }, { kind: 'system' });
        await minutes(2);
        expect(phone.of('notify').map((message) => message.id)).toEqual([`n:${sent._id}`, `n:${sent._id}`, `n:${sent._id}`]);
        await minutes(1);
        expect(phone.sent.at(-1)).toEqual({ type: 'finished', id: `n:${sent._id}` });
        expect((await notification.get(sent._id)).status).toBe('expired');
    });

    it('acts on the phone’s Stop, Snooze and Got it as the same buttons elsewhere', async () => {
        const phone = await connect();
        const timer = await set({ kind: 'timer', title: 'Tea', in: '2m' });
        await minutes(2);
        const ring = phone.of('notify').at(-1)!;
        expect(ring).toMatchObject({ kind: 'timer', title: '⏲ Tea', ring: true, ack: false, snooze: 300_000 });
        const rung = (await schedule.get(timer._id)).last!.notificationId!;

        // 💤 Snooze: snoozed, taken down, and set ahead for the snooze's end under the same id.
        android.alert(phone, ring.id, 'snooze');
        await settle();
        expect(await notification.get(rung)).toMatchObject({ status: 'snoozed' });
        expect(phone.of('finished').at(-1)).toEqual({ type: 'finished', id: ring.id });
        expect(phone.of('upcoming').at(-1)!.alarms).toEqual([{ id: ring.id, kind: 'timer', title: '⏲ Tea', at: START.getTime() + 7 * 60_000 }]);

        // It rings again at the snooze's end: ⏹ Stop acknowledges it, as Stop on Telegram would.
        await minutes(5);
        expect(phone.of('notify').at(-1)!.id).toBe(ring.id);
        android.alert(phone, ring.id, 'stop');
        await settle();
        expect(await notification.get(rung)).toMatchObject({ status: 'acknowledged', acknowledgedVia: 'android' });
        expect(phone.of('finished').at(-1)).toEqual({ type: 'finished', id: ring.id });
        expect(phone.of('upcoming').at(-1)!.alarms).toEqual([]);

        // ✓ Got it on a reminder that waits for it.
        const reminder = await notification.send({ text: 'Pills', untilAcknowledged: true }, { kind: 'system' });
        android.alert(phone, `n:${reminder._id}`, 'ack');
        await settle();
        expect(await notification.get(reminder._id)).toMatchObject({ status: 'acknowledged', acknowledgedVia: 'android' });

        // One that is over already, or unknown: just taken down on that phone.
        const before = phone.sent.length;
        android.alert(phone, `n:${reminder._id}`, 'ack');
        android.alert(phone, 'n:99999', 'stop');
        android.alert(phone, 'nonsense', 'stop');
        await settle();
        expect(phone.sent.slice(before)).toEqual([
            { type: 'finished', id: `n:${reminder._id}` },
            { type: 'finished', id: 'n:99999' }
        ]);
    });

    it('sends `upcoming` on connecting and when a timer is set and cancelled, under the id its ring will carry', async () => {
        const alarm = await set({ kind: 'alarm', title: 'Wake up', time: '6am', repeat: 'daily' });
        await set({ kind: 'reminder', title: 'Pills', in: '10m' });
        const phone = await connect();
        const wake = new Date(2026, 11, 1, 6, 0);
        // The reminder isn't an alarm; the daily alarm once in the next day (tomorrow's is past it).
        expect(phone.of('upcoming')).toEqual([{ type: 'upcoming', alarms: [{ id: `s:${alarm._id}:${wake.getTime()}`, kind: 'alarm', title: '⏰ Wake up', at: wake.getTime() }] }]);

        const timer = await set({ kind: 'timer', title: 'Oven', in: '5m' });
        await settle();
        const due = START.getTime() + 5 * 60_000;
        expect(
            phone
                .of('upcoming')
                .at(-1)!
                .alarms.map((item) => item.id)
        ).toEqual([`s:${timer._id}:${due}`, `s:${alarm._id}:${wake.getTime()}`]);
        // Not sent again while nothing changed.
        const count = phone.of('upcoming').length;
        await minutes(1);
        expect(phone.of('upcoming')).toHaveLength(count);

        await schedule.delete(timer._id);
        await settle();
        expect(
            phone
                .of('upcoming')
                .at(-1)!
                .alarms.map((item) => item.id)
        ).toEqual([`s:${alarm._id}:${wake.getTime()}`]);

        // A timer that goes off: the ring's notify has the id it was set ahead with.
        const tea = await set({ kind: 'timer', title: 'Tea', in: '1m' });
        await settle();
        const ahead = phone.of('upcoming').at(-1)!.alarms[0]!;
        await minutes(1);
        const ring = phone.of('notify').at(-1)!;
        expect(ring).toMatchObject({ id: ahead.id, kind: 'timer', ring: true, at: ahead.at });
        expect(ring.id).toBe(`s:${tea._id}:${ahead.at}`);
        // Gone off: no longer coming.
        expect(
            phone
                .of('upcoming')
                .at(-1)!
                .alarms.map((item) => item.id)
        ).toEqual([`s:${alarm._id}:${wake.getTime()}`]);
    });

    it('sends a phone that connects what still waits or rings, after `upcoming`', async () => {
        const waiting = await notification.send({ text: 'Call Sam', untilAcknowledged: true }, { kind: 'system' });
        await notification.send({ text: 'Once only' }, { kind: 'system' });
        const ended = await notification.send({ text: 'Done with', untilAcknowledged: true }, { kind: 'system' });
        await notification.acknowledge(ended._id, 'screen');
        const phone = await connect();
        expect(phone.sent.map((message) => message.type)).toEqual(['upcoming', 'notify']);
        expect(phone.of('notify')[0]).toMatchObject({ id: `n:${waiting._id}`, text: 'Call Sam', ack: true });
        // Reconnecting is a new session: sent again.
        android.disconnected(phone);
        const again = await connect(new Phone());
        expect(again.of('notify').map((message) => message.id)).toEqual([`n:${waiting._id}`]);
    });

    it('an alarm stopped on the phone before it went off here (its own alarm, offline) isn’t rung', async () => {
        const alarm = await set({ kind: 'alarm', title: 'Wake up', in: '3m' });
        const phone = await connect();
        const ahead = phone.of('upcoming')[0]!.alarms[0]!;
        expect(parseAlertId(ahead.id)).toEqual({ schedule: alarm._id, due: new Date(ahead.at) });
        // The phone rang it and it was stopped there; the stop comes in before Jarvis's clock gets there.
        android.alert(phone, ahead.id, 'stop');
        await settle();
        await minutes(3);
        const kept = (await schedule.get(alarm._id)).last!;
        expect(kept.result).toBe('sent');
        expect(await notification.get(kept.notificationId!)).toMatchObject({ status: 'acknowledged', acknowledgedVia: 'android', sends: [] });
        expect(other.sent).toEqual([]);
        expect(phone.of('notify')).toEqual([]);
    });

    it('an alarm stopped on the phone after it went off here stops it everywhere', async () => {
        const alarm = await set({ kind: 'alarm', title: 'Wake up', in: '2m' });
        const phone = await connect();
        const ahead = phone.of('upcoming')[0]!.alarms[0]!;
        // Offline when it rang: the server rang it on the other channel.
        android.disconnected(phone);
        await minutes(2);
        const rung = (await schedule.get(alarm._id)).last!.notificationId!;
        expect(other.sent).toEqual([rung]);
        // Back online: the stop kept on the phone is passed on as it connects (its session holds it until welcome), and
        // ends it everywhere (the phone is told, as every phone is); so it isn't sent to it again.
        const back = new Phone();
        android.alert(back, ahead.id, 'stop');
        android.connected(back);
        await settle();
        expect(await notification.get(rung)).toMatchObject({ status: 'acknowledged', acknowledgedVia: 'android' });
        expect(back.sent.map((message) => message.type)).toEqual(['finished', 'upcoming']);

        // Pressed again after it is over (a second kept stop): only taken down on that phone.
        android.alert(back, ahead.id, 'stop');
        await settle();
        expect(back.sent.at(-1)).toEqual({ type: 'finished', id: ahead.id });
    });

    it('names a notification by its schedule’s run, or by itself', () => {
        const base = { _id: 5, source: { kind: 'system' } } as Notification;
        expect(alertId(base)).toBe('n:5');
        const due = new Date(2026, 11, 1, 6, 0);
        expect(alertId({ ...base, source: { kind: 'schedule', id: 12, due } })).toBe(runId(12, due));
        expect(runId(12, due)).toBe(`s:12:${due.getTime()}`);
        expect(parseAlertId('n:5')).toEqual({ notification: 5 });
        expect(parseAlertId('s:x:1')).toBeNull();
    });
});
