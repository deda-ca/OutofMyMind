import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../../src/db/index.ts';
import { MAX_NOTIFICATIONS, NotificationModel, TOOL_SENDS_PER_HOUR } from '../../src/models/notification.ts';
import type { AcknowledgeHandler, ChannelHandlers, NotificationChannel } from '../../src/channels/channel.ts';
import type { Notification, NotificationChannelView } from '../../src/types/index.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// The notification model (docs/notifications.md) with a fake channel: sends, repeats until acknowledged, expiry,
// cancelling, failures, restarts, the cap and the tool's hourly limit.

/** A channel that records what it was asked to do, and fails while `failing` is set. */
class FakeChannel implements NotificationChannel {
    readonly id: string;
    readonly name = 'Fake';
    readonly icon = '🧪';
    sent: { id: number; sendNo: number }[] = [];
    endings: Notification[] = [];
    failing: string | null = null;
    acknowledge: AcknowledgeHandler = async () => false;
    stopped = false;

    snooze: (id: number) => Promise<boolean> = async () => false;
    constructor(id = 'fake') {
        this.id = id;
    }
    start(handlers: ChannelHandlers): void {
        this.acknowledge = handlers.acknowledge;
        this.snooze = handlers.snooze;
    }
    async stop(): Promise<void> {
        this.stopped = true;
    }
    view(): NotificationChannelView {
        return { id: this.id, name: this.name, icon: this.icon, status: 'ready', error: null, target: 'test', lastStranger: null };
    }
    async send(notification: Notification, sendNo: number): Promise<string[]> {
        if (this.failing) throw new Error(this.failing);
        this.sent.push({ id: notification._id, sendNo });
        return [`m${this.sent.length}`];
    }
    async ended(notification: Notification): Promise<void> {
        this.endings.push(notification);
    }
}

let dir: string;
let db: Database;
let channel: FakeChannel;
let model: NotificationModel;
const repeat = { every: 5 * 60_000, times: 3 };

async function startModel(channels: NotificationChannel[] = [channel]): Promise<NotificationModel> {
    const created = new NotificationModel({ logger: createLogger({ console: false }), db, channels, repeat });
    await created.start();
    return created;
}

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-notification-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    channel = new FakeChannel();
    model = await startModel();
});

afterEach(async () => {
    await model.stop();
    vi.useRealTimers();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const key = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? `${error.statusCode} ${error.key}` : String(error);
    }
    return 'no error';
};

/** Moves the clock on a minute at a time, letting each repeat finish (they write the database for real). */
async function minutes(count: number): Promise<void> {
    for (let index = 0; index < count; index++) {
        await vi.advanceTimersByTimeAsync(60_000);
        await model.settled();
    }
}

describe('NotificationModel', () => {
    it('sends a notification once, and it is delivered', async () => {
        const sent = await model.send({ text: 'The download finished.', title: 'Done' }, { kind: 'system' });
        expect(sent).toMatchObject({ status: 'delivered', title: 'Done', repeat: null, nextAt: null });
        expect(sent.sends).toEqual([expect.objectContaining({ channel: 'fake', ok: true, refs: ['m1'] })]);
        await minutes(30);
        expect(channel.sent).toHaveLength(1);
    });

    it('takes a module’s channel as it starts and stops: started, sent on, counted in the repeats, then stopped', async () => {
        const added = new FakeChannel('module');
        model.addChannel(added);
        expect(added.stopped).toBe(false);
        // Started with the others, so its buttons work.
        expect(await added.acknowledge(1, 'module')).toBe(false);
        const sent = await model.send({ text: 'Hi', untilAcknowledged: true }, { kind: 'system' });
        expect(sent.sends.map((send) => send.channel)).toEqual(['fake', 'module']);
        await model.removeChannel(added);
        expect(added.stopped).toBe(true);
        await minutes(5);
        // The repeat goes on the channel left, as its second send.
        expect(added.sent).toEqual([{ id: sent._id, sendNo: 1 }]);
        expect(channel.sent).toEqual([
            { id: sent._id, sendNo: 1 },
            { id: sent._id, sendNo: 2 }
        ]);
        expect((await model.list()).channels.map((view) => view.id)).toEqual(['fake']);
    });

    it('fails a one-off notification the channel refuses, with why', async () => {
        channel.failing = 'Telegram refused the bot token.';
        const sent = await model.send({ text: 'Hello' }, { kind: 'system' });
        expect(sent.status).toBe('failed');
        expect(sent.sends[0]).toMatchObject({ ok: false, error: 'Telegram refused the bot token.' });
    });

    it('repeats until acknowledged, with the defaults filled in', async () => {
        const sent = await model.send({ text: 'Take the chicken out', untilAcknowledged: true }, { kind: 'system' });
        expect(sent).toMatchObject({ status: 'waiting', repeat });
        expect(sent.nextAt).toEqual(new Date('2026-12-01T10:05:00Z'));
        await minutes(5);
        expect(channel.sent.map((item) => item.sendNo)).toEqual([1, 2]);
        // Pressed on the channel: no more repeats, and the channel is told.
        expect(await channel.acknowledge(sent._id, 'fake')).toBe(true);
        const after = await model.get(sent._id);
        expect(after).toMatchObject({ status: 'acknowledged', acknowledgedVia: 'fake', nextAt: null });
        expect(channel.endings.map((item) => item.status)).toEqual(['acknowledged']);
        await minutes(30);
        expect(channel.sent).toHaveLength(2);
        // A second press: already done.
        expect(await channel.acknowledge(sent._id, 'fake')).toBe(false);
    });

    it('takes `every` and `times` as written, which imply untilAcknowledged', async () => {
        const sent = await model.send({ text: 'Stretch', every: 60_000, times: 2 }, { kind: 'system' });
        expect(sent.repeat).toEqual({ every: 60_000, times: 2 });
        const once = await model.send({ text: 'Once', untilAcknowledged: false, every: 60_000 }, { kind: 'system' });
        expect(once.repeat).toBeNull();
    });

    it('waits one more interval after the last send, then expires', async () => {
        const sent = await model.send({ text: 'Call Sam', times: 2, every: 60_000 }, { kind: 'system' });
        await minutes(1);
        expect(channel.sent).toHaveLength(2);
        expect((await model.get(sent._id)).status).toBe('waiting');
        await minutes(1);
        expect(channel.sent).toHaveLength(2);
        expect(await model.get(sent._id)).toMatchObject({ status: 'expired', nextAt: null });
        expect(channel.endings.map((item) => item.status)).toEqual(['expired']);
    });

    it('goes on repeating when a send fails, each failure counting as a send', async () => {
        channel.failing = 'Could not reach Telegram.';
        const sent = await model.send({ text: 'Water the plants', times: 3, every: 60_000 }, { kind: 'system' });
        expect(sent.status).toBe('waiting');
        channel.failing = null;
        await minutes(1);
        const after = await model.get(sent._id);
        expect(after.sends.map((send) => send.ok)).toEqual([false, true]);
        expect(channel.sent).toEqual([{ id: sent._id, sendNo: 2 }]);
    });

    it('cancels a waiting notification without acknowledging it', async () => {
        const sent = await model.send({ text: 'Stand up', untilAcknowledged: true }, { kind: 'system' });
        expect(await model.cancel(sent._id)).toBe(true);
        expect(await model.get(sent._id)).toMatchObject({ status: 'cancelled', acknowledgedVia: null });
        expect(await model.cancel(sent._id)).toBe(false);
        await minutes(30);
        expect(channel.sent).toHaveLength(1);
    });

    it('acknowledges every waiting notification at once, and refuses an unknown id', async () => {
        const a = await model.send({ text: 'A', untilAcknowledged: true }, { kind: 'system' });
        const b = await model.send({ text: 'B', untilAcknowledged: true }, { kind: 'system' });
        await model.send({ text: 'C' }, { kind: 'system' });
        const done = await model.acknowledge(undefined, 'conversation');
        expect(done.map((item) => item._id).sort()).toEqual([a._id, b._id].sort());
        expect((await model.list()).waiting).toBe(0);
        expect(await key(model.acknowledge(12345, 'screen'))).toBe('404 api.notification.notFound');
    });

    it('lists the newest first, with the waiting count and the channels', async () => {
        const first = await model.send({ text: 'First' }, { kind: 'system' });
        const second = await model.send({ text: 'Second', untilAcknowledged: true }, { kind: 'system' });
        const view = await model.list();
        expect(view.notifications.map((item) => item._id)).toEqual([second._id, first._id]);
        expect(view.waiting).toBe(1);
        expect(view.channels).toEqual([expect.objectContaining({ id: 'fake', status: 'ready' })]);
    });

    it('goes on repeating after a restart', async () => {
        const sent = await model.send({ text: 'Medicine', every: 60_000, times: 5 }, { kind: 'system' });
        await model.stop();
        expect(channel.stopped).toBe(true);
        // Off for three minutes: the repeat that was due is sent at once.
        vi.setSystemTime(new Date('2026-12-01T10:03:00Z'));
        const restarted = new FakeChannel();
        model = await startModel([restarted]);
        await vi.advanceTimersByTimeAsync(0);
        await model.settled();
        expect(restarted.sent).toEqual([{ id: sent._id, sendNo: 2 }]);
        expect(await model.get(sent._id)).toMatchObject({ status: 'waiting', nextAt: new Date('2026-12-01T10:04:00Z') });
    });

    it('sends again one that was being sent when the server stopped', async () => {
        await db.assistant.notification.insertOne(
            {
                _id: 777,
                createdAt: new Date(),
                title: '',
                text: 'Half sent',
                repeat: null,
                ring: false,
                snooze: null,
                round: 0,
                away: false,
                source: { kind: 'system' },
                status: 'sending',
                sends: [],
                nextAt: null,
                endedAt: null,
                acknowledgedVia: null
            },
            MAX_NOTIFICATIONS
        );
        await model.stop();
        model = await startModel();
        await vi.advanceTimersByTimeAsync(0);
        expect(channel.sent.some((item) => item.id === 777)).toBe(true);
        // Written through the database's queue, a moment after the send.
        await vi.waitFor(async () => expect((await model.get(777)).status).toBe('delivered'));
    });

    it('keeps the most recent, never dropping one still waiting', async () => {
        const waiting = await model.send({ text: 'Keep me', untilAcknowledged: true }, { kind: 'system' });
        for (let index = 0; index < MAX_NOTIFICATIONS; index++) await model.send({ text: `n${index}` }, { kind: 'system' });
        const all = (await model.list()).notifications;
        expect(all).toHaveLength(MAX_NOTIFICATIONS);
        expect(all.some((item) => item._id === waiting._id)).toBe(true);
    });

    it('limits sends from conversations to so many an hour', async () => {
        for (let index = 0; index < TOOL_SENDS_PER_HOUR; index++) await model.send({ text: `t${index}` }, { kind: 'conversation', id: 1 });
        expect(await key(model.send({ text: 'one more' }, { kind: 'conversation', id: 1 }))).toBe('429 api.notification.tooMany');
        // Others aren't counted; an hour later the tool can send again.
        expect(await key(model.send({ text: 'system' }, { kind: 'system' }))).toBe('no error');
        vi.setSystemTime(new Date('2026-12-01T11:01:00Z'));
        expect(await key(model.send({ text: 'later' }, { kind: 'conversation', id: 1 }))).toBe('no error');
    });

    it('refuses to send without a channel', async () => {
        await model.stop();
        model = await startModel([]);
        expect(await key(model.send({ text: 'Hello' }, { kind: 'system' }))).toBe('409 api.notification.noChannel');
    });
    it('rings until stopped, and a snooze starts a new round later', async () => {
        const sent = await model.send({ title: 'Oven', text: 'Time is up.', ring: true, every: 60_000, times: 3, snooze: 5 * 60_000 }, { kind: 'schedule', id: 5 });
        expect(sent).toMatchObject({ ring: true, snooze: 300_000, repeat: { every: 60_000, times: 3 }, status: 'waiting' });
        await minutes(1);
        expect(channel.sent.map((item) => item.sendNo)).toEqual([1, 2]);
        // Snoozed from the channel's button: quiet for 5 minutes, then from 1 again.
        expect(await channel.snooze(sent._id)).toBe(true);
        expect(await model.get(sent._id)).toMatchObject({ status: 'snoozed', nextAt: new Date('2026-12-01T10:06:00Z') });
        expect(channel.endings.map((item) => item.status)).toEqual(['snoozed']);
        await minutes(4);
        expect(channel.sent).toHaveLength(2);
        await minutes(1);
        expect(channel.sent.map((item) => item.sendNo)).toEqual([1, 2, 1]);
        expect(await model.get(sent._id)).toMatchObject({ status: 'waiting', round: 2 });
        // Stopped: done.
        expect((await model.acknowledge(sent._id, 'telegram')).map((item) => item.status)).toEqual(['acknowledged']);
        expect(await model.fromSource('schedule', 5)).toHaveLength(1);
    });

    it('snoozes for the length asked, and a snoozed one can be stopped', async () => {
        const sent = await model.send({ text: 'Alarm', ring: true }, { kind: 'schedule', id: 6 });
        expect(sent.repeat).toEqual(repeat);
        expect(await model.snooze(sent._id, 10 * 60_000)).toBe(true);
        expect((await model.get(sent._id)).nextAt).toEqual(new Date('2026-12-01T10:10:00Z'));
        expect(await model.snooze(sent._id)).toBe(false);
        expect(await model.cancel(sent._id)).toBe(true);
        await minutes(15);
        expect(channel.sent).toHaveLength(1);
    });
    it('keeps what no screen was open for, to show "while you were away" once it is over, until that is closed', async () => {
        await model.stop();
        const screen = Object.assign(new FakeChannel(), { id: 'screen' }) as FakeChannel;
        screen.failing = 'No Jarvis screen is open.';
        model = await startModel([screen, channel]);
        const missed = await model.send({ text: 'The backup failed' }, { kind: 'system' });
        expect(missed).toMatchObject({ status: 'delivered', away: true });
        const ringing = await model.send({ text: 'Alarm', ring: true }, { kind: 'system' });
        // Still ringing: shown as it is, not "while you were away".
        expect((await model.away()).map((item) => item._id)).toEqual([missed._id]);
        await model.acknowledge(ringing._id, 'telegram');
        expect((await model.away()).map((item) => item._id)).toEqual([ringing._id, missed._id]);
        screen.failing = null;
        const seen = await model.send({ text: 'Seen' }, { kind: 'system' });
        expect(seen.away).toBe(false);
        expect(await model.clearAway()).toBe(2);
        expect(await model.away()).toEqual([]);
        // A day later it is no longer news.
        screen.failing = 'No Jarvis screen is open.';
        await model.send({ text: 'Old' }, { kind: 'system' });
        vi.setSystemTime(new Date('2026-12-02T10:01:00Z'));
        expect(await model.away()).toEqual([]);
    });
});
