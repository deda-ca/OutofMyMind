import type { Notification, NotificationChannelView } from '../types/index.ts';
import { ChannelUnavailable, type ChannelHandlers, type NotificationChannel } from './channel.ts';

/** What the screen channel needs from the event stream (`EventModel`). */
export interface ScreenEvents {
    readonly count: number;
    publish(event: { type: 'notification'; notification: Notification }): number;
}

/**
 * The Jarvis screen (docs/notifications.md, The Jarvis screen): a notification pops up on every open Jarvis screen; one
 * that rings (a timer, an alarm) beeps there without a break until ⏹ Stop or 💤 Snooze, pressed on any screen or
 * channel. A send with no screen open fails ("No Jarvis screen is open"), which the other channels make up for; a
 * screen that opens later is given what is still ringing or waiting (the event route).
 */
export class ScreenChannel implements NotificationChannel {
    readonly id = 'screen';
    readonly name = 'Jarvis screens';
    readonly icon = '🖥️';
    private readonly events: ScreenEvents;

    constructor(events: ScreenEvents) {
        this.events = events;
    }

    /** The screens' buttons go through the API (acknowledge, snooze), not through the channel. */
    public start(_handlers: ChannelHandlers): void {}

    public async stop(): Promise<void> {}

    public view(): NotificationChannelView {
        const count = this.events.count;
        return { id: this.id, name: this.name, icon: this.icon, status: 'ready', error: null, target: `${count} open`, lastStranger: null };
    }

    public async send(notification: Notification): Promise<string[]> {
        if (this.events.count === 0) throw new ChannelUnavailable('No Jarvis screen is open.');
        this.events.publish({ type: 'notification', notification });
        return [];
    }

    public async ended(notification: Notification): Promise<void> {
        this.events.publish({ type: 'notification', notification });
    }
}
