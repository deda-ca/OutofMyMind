import type { Id, Notification, NotificationChannelView } from '../types/index.ts';

// A channel (docs/notifications.md, Concepts): one way to reach the owner. This release has one, Telegram; the phone app,
// SMS, email and the Jarvis screen will each be a class like it, and a key under `notification.channels`.

/** Called by a channel when the owner acknowledges a notification there (a button). Resolves to whether it was waiting. */
export type AcknowledgeHandler = (id: Id, via: string) => Promise<boolean>;

/** What a channel calls when the owner presses a notification's buttons: ✓ Got it (or ⏹ Stop), and Snooze. */
export interface ChannelHandlers {
    acknowledge: AcknowledgeHandler;
    /** Snoozes it for its own snooze length. Resolves to whether it was waiting. */
    snooze: (id: Id) => Promise<boolean>;
    // What a channel that holds its own copies needs (the phones: `channels/android.ts`); the notification model gives them all.
    /** The notifications still open (being sent, waiting, snoozed): what a phone that connects is sent again. */
    open?: () => Promise<Notification[]>;
    /** The notification of one run of a schedule (the run due then), if it was sent: a phone's alarm set ahead names it so. */
    forRun?: (schedule: Id, due: Date) => Promise<Notification | null>;
    /**
     * A run of a schedule was stopped where it rang before Jarvis sent it (a phone's own alarm, offline): when it goes off
     * here it is recorded as acknowledged `via`, and sent nowhere.
     */
    stoppedAhead?: (schedule: Id, due: Date, via: string) => void;
}

/** A send that failed in the ordinary way (no Jarvis screen open): recorded, and logged quietly, not as a warning. */
export class ChannelUnavailable extends Error {}

export interface NotificationChannel {
    /** Its id, as in the config file and in a notification's sends: `telegram`. */
    readonly id: string;
    readonly name: string;
    /** An emoji. */
    readonly icon: string;
    /** Starts it (Telegram: checks the bot and starts receiving). Doesn't wait for the network. */
    start(handlers: ChannelHandlers): void;
    stop(): Promise<void>;
    /** How it is now, for the screen. */
    view(): NotificationChannelView;
    /**
     * Sends a notification: its `sendNo`th send (1 is the first; more is a repeat). Resolves to the channel's own ids for
     * what it sent (to change them when it ends); throws an `Error` whose message says why it failed, in words.
     */
    send(notification: Notification, sendNo: number): Promise<string[]>;
    /** The notification ended (acknowledged, cancelled, expired) or was snoozed: what it showed is changed to say so. Never throws. */
    ended(notification: Notification): Promise<void>;
}
