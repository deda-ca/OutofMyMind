// Notification channels (docs/notifications.md, Concepts; docs/modules.md, Its channels): one way to reach the owner.
// The Jarvis screens and the Android phones are the server's own; a module adds one by returning it from `create`
// (Telegram). The notifications themselves stay Jarvis's: a channel is sent them, and told when one ends.

/** A notification as a channel is sent it: the server's `NotificationSchema`, written as a plain interface. Keep them in step. */
export interface Notification {
    _id: number;
    createdAt: Date;
    title: string;
    text: string;
    /** Sent again until acknowledged: how often (ms), and how many sends in all. Null: sent once. */
    repeat: { every: number; times: number } | null;
    /** It rings (a timer, an alarm): its button is ⏹ Stop rather than ✓ Got it. */
    ring: boolean;
    /** How long Snooze puts it off (ms); null: no Snooze button. */
    snooze: number | null;
    /** Where the sends of its current round start: a snooze starts a new round. */
    round: number;
    /** No Jarvis screen was open when it was sent. */
    away: boolean;
    /** Who asked: a conversation's id, a schedule's (and when that run was due). */
    source: { kind: 'conversation' | 'schedule' | 'script' | 'test' | 'system'; id?: number; due?: Date };
    status: 'sending' | 'delivered' | 'failed' | 'waiting' | 'snoozed' | 'acknowledged' | 'expired' | 'cancelled';
    /** Every send, on every channel: `refs` are the channel's own ids for what it sent (Telegram's message ids). */
    sends: { at: Date; channel: string; ok: boolean; error?: string; refs?: string[] }[];
    /** The next repeat, while waiting; the end of the snooze, while snoozed. */
    nextAt: Date | null;
    /** When it ended: acknowledged, cancelled or expired. */
    endedAt: Date | null;
    /** How it was acknowledged: a channel's id, `conversation`. */
    acknowledgedVia: string | null;
}

/** A channel as the Notifications screen shows it. */
export interface NotificationChannelView {
    id: string;
    name: string;
    icon: string;
    /** ready: it sends; off: not set up or turned off; failed: it was set up, and failed (`error` says why). */
    status: 'ready' | 'off' | 'failed';
    error: string | null;
    /** What it sends to, in words ("@jarvis_bot → chat 123"); null when it isn't set up. */
    target: string | null;
    /** Telegram: the last chat that wrote to the bot and isn't the owner's, so its id can be copied into the config. */
    lastStranger: { chatId: string; name: string; at: Date } | null;
}

/** Called by a channel when the owner acknowledges a notification there (a button). Resolves to whether it was waiting. */
export type AcknowledgeHandler = (id: number, via: string) => Promise<boolean>;

/** What a channel calls when the owner presses a notification's buttons: ✓ Got it (or ⏹ Stop), and Snooze. */
export interface ChannelHandlers {
    acknowledge: AcknowledgeHandler;
    /** Snoozes it for its own snooze length. Resolves to whether it was waiting. */
    snooze: (id: number) => Promise<boolean>;
    // What a channel that holds its own copies needs (the phones); the notification model gives them all.
    /** The notifications still open (being sent, waiting, snoozed): what a phone that connects is sent again. */
    open?: () => Promise<Notification[]>;
    /** The notification of one run of a schedule (the run due then), if it was sent: a phone's alarm set ahead names it so. */
    forRun?: (schedule: number, due: Date) => Promise<Notification | null>;
    /**
     * A run of a schedule was stopped where it rang before Jarvis sent it (a phone's own alarm, offline): when it goes off
     * here it is recorded as acknowledged `via`, and sent nowhere.
     */
    stoppedAhead?: (schedule: number, due: Date, via: string) => void;
}

/** A send that failed in the ordinary way (no Jarvis screen open): recorded, and logged quietly, not as a warning. */
export class ChannelUnavailable extends Error {}

export interface NotificationChannel {
    /** Its id, in a notification's sends and `acknowledgedVia`: `telegram`, `screen`. */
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
