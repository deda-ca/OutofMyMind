import type { Database } from '../db/index.ts';
import { ChannelUnavailable, type ChannelHandlers, type NotificationChannel } from '../channels/channel.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { SNOOZE_DEFAULT, SNOOZE_MAX, type Id, type Notification, type NotificationListView, type NotificationRepeat, type NotificationSend, type NotificationSource } from '../types/index.ts';

/** The most notifications kept; older ones that are done are removed. */
export const MAX_NOTIFICATIONS = 200;
/** The most sends an hour from the model's tool, so a model in a loop can't flood the phone. */
export const TOOL_SENDS_PER_HOUR = 20;
/** "While you were away" shows what was missed in the last day. */
const AWAY_MS = 86_400_000;
/** The repeat timer never sleeps longer than this, so a clock change or a sleeping machine doesn't hold it up long. */
const MAX_SLEEP_MS = 60_000;
/** A run stopped ahead on a phone is remembered this long after it was due (Jarvis catches up a missed one-off at start). */
const STOPPED_AHEAD_MS = 86_400_000;

/** What the notification model receives. `now` is for tests. */
export interface NotificationContext {
    logger: Logger;
    db: Database;
    /** The server's own channels, set up in the config file (the screens, the phones). The plugins' are added with `addChannel`. */
    channels: NotificationChannel[];
    /** The repeat of a notification that waits for an acknowledgement and doesn't say: `every` in ms. */
    repeat: NotificationRepeat;
    now?: () => Date;
}

/**
 * Notifications (docs/notifications.md): sends them on the channels, sends one again every `repeat.every` until the owner
 * acknowledges it (or `repeat.times` sends), and takes the acknowledgement from any channel, the API or the model. Kept
 * in the database, so a waiting notification goes on repeating after a restart.
 */
export class NotificationModel {
    private readonly logger: Logger;
    private readonly db: Database;
    /** The channels now: replaced, never changed in place, so a send going through them isn't upset by one added or taken away. */
    private channels: NotificationChannel[];
    /** What the channels call when a button is pressed. */
    private readonly handlers: ChannelHandlers;
    /** Started, and not stopped: a channel added now is started at once. */
    private started = false;
    private defaults: NotificationRepeat;
    private readonly now: () => Date;
    private timer: ReturnType<typeof setTimeout> | null = null;
    /** The repeats being sent now, if any. */
    private running: Promise<void> = Promise.resolve();
    /** Notifications being sent now, so a repeat never overlaps a send of the same one. */
    private readonly busy = new Set<Id>();
    /** When the model's tool sent, in the last hour. */
    private toolSends: number[] = [];
    private stopped = false;
    /** Runs of schedules stopped on a phone before they went off here (`stoppedAhead`): `<schedule>@<due ms>` → how. Kept in memory. */
    private readonly ahead = new Map<string, { via: string; due: number }>();

    constructor(ctx: NotificationContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.channels = [...ctx.channels];
        this.defaults = ctx.repeat;
        this.now = ctx.now ?? (() => new Date());
        this.handlers = {
            acknowledge: (id, via) => this.acknowledgeOne(id, via),
            snooze: (id) => this.snoozeOne(id, undefined),
            open: () => this.open(),
            forRun: (schedule, due) => this.forRun(schedule, due),
            stoppedAhead: (schedule, due, via) => this.stoppedAhead(schedule, due, via)
        };
    }

    /** The `notification` settings' repeat changed (docs/settings.md): for the notifications sent from now. */
    public applyRepeat(repeat: NotificationRepeat): void {
        this.defaults = { ...repeat };
    }

    /** A plugin's channel (Telegram, docs/plugins.md): sent on with the others from now, and started if the notifications are. */
    public addChannel(channel: NotificationChannel): void {
        if (this.channels.includes(channel)) return;
        this.channels = [...this.channels, channel];
        if (this.started) channel.start(this.handlers);
        this.logger.debug({ channel: channel.id }, 'A notification channel was added.');
    }

    /** A plugin's channel taken away (the plugin stopped, or was turned off): stopped, and no longer sent on. */
    public async removeChannel(channel: NotificationChannel): Promise<void> {
        if (!this.channels.includes(channel)) return;
        this.channels = this.channels.filter((item) => item !== channel);
        if (this.started) await channel.stop();
        this.logger.debug({ channel: channel.id }, 'A notification channel was removed.');
    }

    /** Starts the channels, sends again what was being sent when the server stopped, and schedules the repeats. */
    public async start(): Promise<void> {
        this.stopped = false;
        this.started = true;
        for (const channel of this.channels) channel.start(this.handlers);
        const unsent = (await this.db.assistant.notification.findAll()).filter((notification) => notification.status === 'sending');
        this.running = Promise.all(unsent.map((notification) => this.deliver(notification._id))).then(() => undefined);
        await this.schedule();
        this.logger.debug({ channels: this.channels.map((channel) => channel.id) }, 'Notification model started.');
    }

    public async stop(): Promise<void> {
        this.stopped = true;
        this.started = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        await this.running;
        await Promise.all(this.channels.map((channel) => channel.stop()));
    }

    /** The notifications, newest first; how many wait for an acknowledgement; and each channel. */
    public async list(): Promise<NotificationListView> {
        const all = (await this.db.assistant.notification.findAll()).reverse();
        return { notifications: all, waiting: all.filter((item) => item.status === 'waiting').length, channels: this.channels.map((channel) => channel.view()) };
    }

    /** Resolves once the repeats being sent now are sent (tests, and `stop`). */
    public settled(): Promise<void> {
        return this.running;
    }

    public async get(id: Id): Promise<Notification> {
        return this.require(id);
    }

    /**
     * Sends a notification now, and returns it as it is after the first send. Throws `api.notification.noChannel` when no
     * channel is set up, and `api.notification.tooMany` past the tool's hourly limit.
     */
    public async send(input: NotificationSend, source: NotificationSource): Promise<Notification> {
        if (this.channels.length === 0) throw new AppError(StatusCode.Conflict, 'api.notification.noChannel');
        if (source.kind === 'conversation') this.countToolSend();
        const repeats = input.ring === true || input.untilAcknowledged === true || input.every !== undefined || input.times !== undefined;
        const notification: Notification = {
            _id: generateId(),
            createdAt: this.now(),
            title: input.title ?? '',
            text: input.text,
            repeat: repeats && (input.ring === true || input.untilAcknowledged !== false) ? { every: input.every ?? this.defaults.every, times: input.times ?? this.defaults.times } : null,
            ring: input.ring === true,
            snooze: input.snooze ?? null,
            round: 0,
            away: false,
            source,
            status: 'sending',
            sends: [],
            nextAt: null,
            endedAt: null,
            acknowledgedVia: null
        };
        // Stopped on a phone before it went off here (its own alarm, offline): kept as acknowledged there, sent nowhere.
        const ahead = source.kind === 'schedule' && source.id !== undefined && source.due ? this.takeAhead(source.id, source.due) : null;
        if (ahead) {
            Object.assign(notification, { status: 'acknowledged', endedAt: this.now(), acknowledgedVia: ahead.via });
            await this.db.assistant.notification.insertOne(notification, MAX_NOTIFICATIONS);
            this.logger.info({ notificationId: notification._id, scheduleId: source.id, via: ahead.via }, 'Notification not sent: already stopped where it rang.');
            return this.require(notification._id);
        }
        await this.db.assistant.notification.insertOne(notification, MAX_NOTIFICATIONS);
        this.logger.info({ notificationId: notification._id, source: source.kind, repeat: notification.repeat }, 'Notification sent.');
        await this.deliver(notification._id);
        return this.require(notification._id);
    }

    /** A test on the channels: it waits for ✓ Got it, and is sent twice, a minute apart. */
    public test(): Promise<Notification> {
        return this.send({ title: 'Test', text: 'A test from Jarvis. Press ✓ Got it to stop it; otherwise it comes once more in a minute.', every: 60_000, times: 2 }, { kind: 'test' });
    }

    /**
     * Acknowledges one notification, or (no id) every waiting one; returns the ones acknowledged. Throws
     * `api.notification.notFound` for an id that doesn't exist. One already ended is left as it is.
     */
    public async acknowledge(id: Id | undefined, via: string): Promise<Notification[]> {
        if (id !== undefined) {
            await this.require(id);
            return (await this.acknowledgeOne(id, via)) ? [await this.require(id)] : [];
        }
        const done: Notification[] = [];
        for (const item of await this.db.assistant.notification.findAll()) {
            if ((item.status === 'waiting' || item.status === 'snoozed') && (await this.acknowledgeOne(item._id, via))) done.push(await this.require(item._id));
        }
        return done;
    }

    /**
     * Snoozes a waiting notification: it stops now, and comes again (a new round of repeats) after `ms`, or its own
     * snooze length, or 5 minutes. Throws `api.notification.notFound`; `false` when it wasn't waiting.
     */
    public async snooze(id: Id, ms?: number): Promise<boolean> {
        await this.require(id);
        return this.snoozeOne(id, ms);
    }

    /** Stops a waiting notification without acknowledging it. Throws `api.notification.notFound`; one already ended stays. */
    public async cancel(id: Id): Promise<boolean> {
        const notification = await this.require(id);
        if (!isOpen(notification)) return false;
        await this.end(notification, 'cancelled', null);
        return true;
    }

    private async snoozeOne(id: Id, ms: number | undefined): Promise<boolean> {
        const notification = await this.db.assistant.notification.findOne(id);
        if (!notification || (notification.status !== 'waiting' && notification.status !== 'sending')) return false;
        const length = Math.min(Math.max(ms ?? notification.snooze ?? SNOOZE_DEFAULT, 60_000), SNOOZE_MAX);
        const snoozed: Notification = { ...notification, status: 'snoozed', nextAt: new Date(this.now().getTime() + length) };
        await this.db.assistant.notification.replaceOne(snoozed);
        this.logger.info({ notificationId: id, minutes: Math.round(length / 60_000) }, 'Notification snoozed.');
        await Promise.all(this.channels.map((channel) => channel.ended(snoozed)));
        await this.schedule();
        return true;
    }

    /** Ends a waiting notification as acknowledged; `false` when it isn't one (unknown, or ended already). */
    private async acknowledgeOne(id: Id, via: string): Promise<boolean> {
        const notification = await this.db.assistant.notification.findOne(id);
        if (!notification || !isOpen(notification)) return false;
        await this.end(notification, 'acknowledged', via);
        return true;
    }

    private async end(notification: Notification, status: 'acknowledged' | 'cancelled' | 'expired', via: string | null): Promise<void> {
        const ended: Notification = { ...notification, status, nextAt: null, endedAt: this.now(), acknowledgedVia: via };
        await this.db.assistant.notification.replaceOne(ended);
        this.logger.info({ notificationId: ended._id, status, via }, `Notification ${status}.`);
        await Promise.all(this.channels.map((channel) => channel.ended(ended)));
        await this.schedule();
    }

    /** Sends a notification once on every channel (its first send, or a repeat), and records what happened. */
    private async deliver(id: Id): Promise<void> {
        if (this.busy.has(id)) return;
        this.busy.add(id);
        try {
            const before = await this.db.assistant.notification.findOne(id);
            if (!before) return;
            const sendNo = this.sendCount(before) + 1;
            const records = [];
            for (const channel of this.channels) {
                const at = this.now();
                try {
                    const refs = await channel.send(before, sendNo);
                    records.push({ at, channel: channel.id, ok: true, ...(refs.length ? { refs } : {}) });
                } catch (error) {
                    const message = (error as Error).message.slice(0, 500);
                    records.push({ at, channel: channel.id, ok: false, error: message });
                    this.logger[error instanceof ChannelUnavailable ? 'debug' : 'warn']({ notificationId: id, channel: channel.id, error: message }, 'A notification could not be sent.');
                }
            }
            // It may have been acknowledged or cancelled while it was being sent: keep that, add the sends.
            const now = (await this.db.assistant.notification.findOne(id)) ?? before;
            const sends = [...now.sends, ...records];
            const delivered = records.some((record) => record.ok);
            // No screen open to show it on: kept for "while you were away".
            const away = now.away || records.some((record) => record.channel === 'screen' && !record.ok);
            const next: Notification = { ...now, sends, away };
            if (now.status === 'sending' || now.status === 'waiting') {
                if (!now.repeat) next.status = delivered ? 'delivered' : 'failed';
                else {
                    // After the last send it still waits one interval for the button, then expires (`repeatDue`).
                    next.status = 'waiting';
                    next.nextAt = new Date(this.now().getTime() + now.repeat.every);
                }
            }
            await this.db.assistant.notification.replaceOne(next);
            if (next.status === 'acknowledged' || next.status === 'cancelled') {
                // Ended during the send: the message just sent says so too.
                await Promise.all(this.channels.map((channel) => channel.ended(next)));
            }
        } finally {
            this.busy.delete(id);
        }
        await this.schedule();
    }

    /** Sets the timer for the next repeat due. */
    private async schedule(): Promise<void> {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        if (this.stopped) return;
        const due = (await this.db.assistant.notification.findAll()).filter((item) => (item.status === 'waiting' || item.status === 'snoozed') && item.nextAt).map((item) => item.nextAt!.getTime());
        if (due.length === 0) return;
        const wait = Math.max(0, Math.min(Math.min(...due) - this.now().getTime(), MAX_SLEEP_MS));
        this.timer = setTimeout(() => {
            this.running = this.repeatDue();
        }, wait);
        this.timer.unref?.();
    }

    /** Sends again every waiting notification whose time has come. */
    private async repeatDue(): Promise<void> {
        this.timer = null;
        const now = this.now().getTime();
        const due = (await this.db.assistant.notification.findAll()).filter((item) => (item.status === 'waiting' || item.status === 'snoozed') && item.nextAt && item.nextAt.getTime() <= now);
        for (const item of due) {
            try {
                if (item.status === 'snoozed') {
                    // The snooze is over: a new round, counted from 1.
                    await this.db.assistant.notification.replaceOne({ ...item, status: 'waiting', round: item.sends.length, nextAt: null });
                    await this.deliver(item._id);
                } else if (item.repeat && this.sendCount(item) >= item.repeat.times) {
                    await this.end(item, 'expired', null);
                    this.logger.info({ notificationId: item._id }, 'Notification expired: never acknowledged.');
                } else await this.deliver(item._id);
            } catch (error) {
                this.logger.error({ err: error, notificationId: item._id }, 'A repeat failed.');
            }
        }
        await this.schedule();
    }

    /**
     * How many times it has been sent in this round (since the last snooze): the most sends on any one channel, as every
     * send goes on each channel there is then, and a plugin's channel may come or go between two.
     */
    private sendCount(notification: Notification): number {
        const counts = new Map<string, number>();
        for (const send of notification.sends.slice(notification.round)) counts.set(send.channel, (counts.get(send.channel) ?? 0) + 1);
        return Math.max(0, ...counts.values());
    }

    private countToolSend(): void {
        const now = this.now().getTime();
        this.toolSends = this.toolSends.filter((at) => now - at < 3_600_000);
        if (this.toolSends.length >= TOOL_SENDS_PER_HOUR) throw new AppError(StatusCode.TooManyRequests, 'api.notification.tooMany', { params: { count: TOOL_SENDS_PER_HOUR } });
        this.toolSends.push(now);
    }

    /** The notifications still open (being sent, waiting for ✓ Got it, snoozed): what a screen that opens is shown. */
    public async open(): Promise<Notification[]> {
        return (await this.db.assistant.notification.findAll()).filter(isOpen);
    }

    /**
     * What was sent while no Jarvis screen was open, in the last day, and is over (what is still open is shown as it is):
     * a screen that opens shows them "while you were away", newest first.
     */
    public async away(): Promise<Notification[]> {
        const since = this.now().getTime() - AWAY_MS;
        return (await this.db.assistant.notification.findAll()).filter((item) => item.away && !isOpen(item) && item.createdAt.getTime() >= since).reverse();
    }

    /** "While you were away" was closed: none of them is shown again. Returns how many. */
    public async clearAway(): Promise<number> {
        const all = (await this.db.assistant.notification.findAll()).filter((item) => item.away && !isOpen(item));
        for (const item of all) await this.db.assistant.notification.replaceOne({ ...item, away: false });
        return all.length;
    }

    /** The notification sent for one run of a schedule (the run due at `due`), the newest if several; null when none was. */
    public async forRun(schedule: Id, due: Date): Promise<Notification | null> {
        const all = (await this.db.assistant.notification.findAll()).reverse();
        return all.find((item) => item.source.kind === 'schedule' && item.source.id === schedule && item.source.due?.getTime() === due.getTime()) ?? null;
    }

    /**
     * A run of a schedule was stopped on a phone before it went off here (the phone's own alarm, set ahead, rang while it
     * was offline): when it goes off it is kept as acknowledged `via`, and sent on no channel. Remembered in memory, until
     * a day after it was due.
     */
    public stoppedAhead(schedule: Id, due: Date, via: string): void {
        const now = this.now().getTime();
        for (const [key, item] of this.ahead) if (now - item.due > STOPPED_AHEAD_MS) this.ahead.delete(key);
        this.ahead.set(`${schedule}@${due.getTime()}`, { via, due: due.getTime() });
        this.logger.info({ scheduleId: schedule, due, via }, 'A schedule’s run was stopped before it went off here.');
    }

    /** The stop ahead for a run, if there was one: used up. */
    private takeAhead(schedule: Id, due: Date): { via: string } | null {
        const key = `${schedule}@${due.getTime()}`;
        const found = this.ahead.get(key);
        if (!found) return null;
        this.ahead.delete(key);
        return found;
    }

    /** Its notifications from one source (a schedule's), newest first. */
    public async fromSource(kind: NotificationSource['kind'], id: Id): Promise<Notification[]> {
        return (await this.db.assistant.notification.findAll()).filter((item) => item.source.kind === kind && item.source.id === id).reverse();
    }

    private async require(id: Id): Promise<Notification> {
        const notification = await this.db.assistant.notification.findOne(id);
        if (!notification) throw new AppError(StatusCode.NotFound, 'api.notification.notFound');
        return notification;
    }
}

/** Whether it can still be acknowledged, snoozed or stopped: being sent, waiting for ✓ Got it, or snoozed. */
function isOpen(notification: Notification): boolean {
    return notification.status === 'sending' || notification.status === 'waiting' || notification.status === 'snoozed';
}
