import type { Logger } from '../utility/index.ts';
import type { DeviceAlertAction, DeviceAlertKind, DeviceUpcomingAlarm, Id, ListenServerMessage, Notification, NotificationChannelView, Schedule } from '../types/index.ts';
import type { DeviceAlerts, DeviceLink } from '../models/listen-device.ts';
import type { UpcomingRun } from '../models/schedule.ts';
import { ChannelUnavailable, type ChannelHandlers, type NotificationChannel } from './channel.ts';

/** What the Android channel needs from the schedules: a schedule's kind (null once it is gone), and the timers and alarms coming. */
export interface AndroidSchedules {
    kind(id: Id): Promise<Schedule['kind'] | null>;
    upcoming(): Promise<UpcomingRun[]>;
}

/** What the Android channel receives. */
export interface AndroidChannelContext {
    logger: Logger;
    /** The schedules: a getter, as they are made after the notifications. */
    schedules: () => AndroidSchedules;
}

/**
 * The id a phone knows a notification by (docs/android.md, The socket, for the phone). A run of a schedule is
 * `s:<schedule>:<due, epoch ms>`, the same as its alarm set ahead in `upcoming`, so the phone rings it once; any other
 * notification is `n:<notification>`. Every send and repeat of one notification carries the same id.
 */
export function alertId(notification: Notification): string {
    const { source } = notification;
    if (source.kind === 'schedule' && source.id !== undefined && source.due) return runId(source.id, source.due);
    return `n:${notification._id}`;
}

/** A run of a schedule's id: `s:<schedule>:<due, epoch ms>`. */
export function runId(schedule: Id, due: Date): string {
    return `s:${schedule}:${due.getTime()}`;
}

/** What an id from the phone names: a notification, or a run of a schedule; null when it is neither. */
export function parseAlertId(id: string): { notification: Id } | { schedule: Id; due: Date } | null {
    const notification = /^n:(\d{1,15})$/.exec(id);
    if (notification) return { notification: Number(notification[1]) };
    const run = /^s:(\d{1,15}):(\d{1,15})$/.exec(id);
    if (run) return { schedule: Number(run[1]), due: new Date(Number(run[2])) };
    return null;
}

/** What the phone shows a notification as, by where it came from. */
function kindOf(notification: Notification, scheduleKind: Schedule['kind'] | null): DeviceAlertKind {
    if (scheduleKind === 'timer' || scheduleKind === 'alarm' || scheduleKind === 'reminder') return scheduleKind;
    if (scheduleKind === null && notification.ring) return 'alarm';
    return 'message';
}

/**
 * Paired Android phones (docs/notifications.md, Android phones; docs/android.md, Notifications): a notification goes to
 * every phone with its listen socket open, as `notify`; one that ends or is snoozed anywhere is taken down (`finished`);
 * ⏹ Stop, 💤 Snooze and ✓ Got it come back as `alert` and act as the same buttons on Telegram or a screen. The phone is
 * also sent the timers and alarms due in the next day (`upcoming`), on connecting and when they change, so it rings
 * them from its own exact alarms even without a connection. A send with no phone connected fails ("No Android phone is
 * connected"), which the other channels make up for; a phone that connects is sent what still waits.
 */
export class AndroidChannel implements NotificationChannel, DeviceAlerts {
    readonly id = 'android';
    readonly name = 'Android phones';
    readonly icon = '📱';
    private readonly logger: Logger;
    private readonly schedules: () => AndroidSchedules;
    private handlers: ChannelHandlers | null = null;
    /** The phones connected (their sessions, after `welcome`), with the `upcoming` each was last sent. */
    private readonly links = new Map<DeviceLink, string>();
    /** `upcoming` and the greeting of a phone that connects, one after another, so a list is never sent out of order. */
    private queue: Promise<void> = Promise.resolve();

    constructor(ctx: AndroidChannelContext) {
        this.logger = ctx.logger;
        this.schedules = ctx.schedules;
    }

    /** The phones connected now. */
    public get count(): number {
        return this.links.size;
    }

    public start(handlers: ChannelHandlers): void {
        this.handlers = handlers;
    }

    public async stop(): Promise<void> {
        this.handlers = null;
        await this.queue;
    }

    public view(): NotificationChannelView {
        return { id: this.id, name: this.name, icon: this.icon, status: 'ready', error: null, target: `${this.links.size} connected`, lastStranger: null };
    }

    public async send(notification: Notification): Promise<string[]> {
        if (this.links.size === 0) throw new ChannelUnavailable('No Android phone is connected.');
        const message = await this.notify(notification);
        for (const link of this.links.keys()) link.send(message);
        return [];
    }

    public async ended(notification: Notification): Promise<void> {
        const message: ListenServerMessage = { type: 'finished', id: alertId(notification) };
        for (const link of this.links.keys()) link.send(message);
        // A snoozed timer or alarm comes again at the snooze's end: the phones set it ahead.
        if (notification.ring) this.refresh();
    }

    // ------------------------------------------------------------------ the phones' sessions (DeviceAlerts)

    /** A phone said hello and was welcomed: it is sent the alarms coming, then what still waits or rings. */
    public connected(link: DeviceLink): void {
        if (link.device.kind !== 'android') return;
        this.links.set(link, '');
        this.logger.debug({ deviceId: link.device.id, phones: this.links.size }, 'A phone is connected for notifications.');
        this.enqueue(async () => {
            if (!this.links.has(link)) return;
            await this.sendUpcoming([link]);
            for (const notification of (await this.handlers?.open?.()) ?? []) {
                if (notification.status !== 'waiting' && notification.status !== 'sending') continue;
                if (this.links.has(link)) link.send(await this.notify(notification));
            }
        }, 'A phone could not be sent what still waits.');
    }

    public disconnected(link: DeviceLink): void {
        if (this.links.delete(link)) this.logger.debug({ deviceId: link.device.id, phones: this.links.size }, 'A phone is gone from notifications.');
    }

    /**
     * ⏹ Stop, 💤 Snooze or ✓ Got it on the phone, as the same button on Telegram or a screen: Stop and Got it acknowledge
     * it, Snooze snoozes it. A run of a schedule the phone rang from its own alarm before Jarvis sent it is stopped ahead
     * (it won't ring when it goes off here). One that is over already is taken down on that phone.
     */
    public alert(link: DeviceLink, id: string, action: DeviceAlertAction): void {
        // After the greeting of a phone that just connected: what it was sent again is then taken down in order.
        this.enqueue(() => this.act(link, id, action), 'A phone’s button could not be handled.');
    }

    /** The timers and alarms coming changed (or may have): each phone is sent them, unless it has them as they are. */
    public refresh(): void {
        if (this.links.size === 0) return;
        this.enqueue(() => this.sendUpcoming([...this.links.keys()]), 'The phones could not be sent the alarms coming.');
    }

    /** Resolves once what is under way for the phones is done (tests, and `stop`). */
    public settled(): Promise<void> {
        return this.queue;
    }

    private async act(link: DeviceLink, id: string, action: DeviceAlertAction): Promise<void> {
        const handlers = this.handlers;
        if (!handlers) return;
        const named = parseAlertId(id);
        if (!named) return void this.logger.debug({ deviceId: link.device.id, id }, 'A phone’s button named nothing known.');
        let notificationId: Id;
        if ('schedule' in named) {
            const found = (await handlers.forRun?.(named.schedule, named.due)) ?? null;
            if (!found) {
                // Rung on the phone from its own alarm before it went off here: when it does, it is already stopped.
                if (action !== 'snooze') handlers.stoppedAhead?.(named.schedule, named.due, this.id);
                else this.logger.debug({ deviceId: link.device.id, id }, 'A snooze from a phone for a run not sent here: left to ring then.');
                return;
            }
            notificationId = found._id;
        } else notificationId = named.notification;
        const done = action === 'snooze' ? await handlers.snooze(notificationId) : await handlers.acknowledge(notificationId, this.id);
        this.logger.info({ deviceId: link.device.id, notificationId, action, done }, 'A notification’s button was pressed on a phone.');
        // Over already (or never was): that phone takes it down.
        if (!done) link.send({ type: 'finished', id });
    }

    /** A notification as the phone is sent it. */
    private async notify(notification: Notification): Promise<ListenServerMessage> {
        const { source } = notification;
        const scheduleKind =
            source.kind === 'schedule' && source.id !== undefined
                ? await this.schedules()
                      .kind(source.id)
                      .catch(() => null)
                : null;
        return {
            type: 'notify',
            id: alertId(notification),
            kind: kindOf(notification, scheduleKind),
            title: notification.title,
            text: notification.text,
            ring: notification.ring,
            // ✓ Got it: it repeats until pressed. One that rings has ⏹ Stop instead.
            ack: notification.repeat !== null && !notification.ring,
            snooze: notification.snooze,
            at: (source.due ?? notification.createdAt).getTime()
        };
    }

    /** Sends `upcoming` to these phones, each only when it differs from what that phone was last sent. */
    private async sendUpcoming(links: DeviceLink[]): Promise<void> {
        const alarms: DeviceUpcomingAlarm[] = (await this.schedules().upcoming()).map((run) => ({ id: runId(run.schedule, run.due), kind: run.kind, title: run.title, at: run.at.getTime() }));
        const key = JSON.stringify(alarms);
        for (const link of links) {
            if (!this.links.has(link) || this.links.get(link) === key) continue;
            this.links.set(link, key);
            link.send({ type: 'upcoming', alarms });
        }
    }

    /** Runs a task after the ones before it; a failure is logged with `failed`, and the next goes on. */
    private enqueue(task: () => Promise<void>, failed: string): void {
        this.queue = this.queue.then(task).catch((error: unknown) => this.logger.warn({ err: error }, failed));
    }
}
