import z from 'zod';

import { AppError } from '../utility/index.ts';
import {
    NOTIFICATION_TEXT_MAX,
    NOTIFICATION_TITLE_MAX,
    NotificationSendSchema,
    REPEAT_TIMES_MAX,
    REPEAT_TIMES_MIN,
    type Id,
    type Notification,
    type NotificationListView,
    type NotificationSend,
    type NotificationSource
} from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** What the Notify tools need: the notification model's methods. */
export interface NotifyBackend {
    send(input: NotificationSend, source: NotificationSource): Promise<Notification>;
    list(): Promise<NotificationListView>;
    acknowledge(id: Id | undefined, via: string): Promise<Notification[]>;
    cancel(id: Id): Promise<boolean>;
    snooze(id: Id, ms?: number): Promise<boolean>;
}

/** How many notifications `list` shows. */
const LIST_MAX = 15;

/**
 * 🔔 Notify (docs/notifications.md, The tools): sends the owner a notification on Telegram now, repeated until they
 * press ✓ Got it when asked; lists them; and acknowledges or stops one when the owner says so in the conversation.
 */
export class NotifyProvider extends BuiltInProvider {
    readonly id = 'notify';
    readonly name = 'Notify';
    readonly icon = '🔔';
    readonly description = 'Sends you a notification on your phone (Telegram), repeated until you press ✓ Got it when you ask.';
    readonly instructions =
        'notify__send reaches {{user}} on their phone (Telegram), now. When {{user}} wants to be sure they see it ("make sure I get it", "keep at it until I answer"), set untilAcknowledged, with every and times if they said; it repeats until they press ✓ Got it. When {{user}} says they got it, or "stop" to something ringing, use notify__acknowledge; "snooze", notify__snooze; to stop one without it counting as seen, notify__cancel.';
    private readonly backend: NotifyBackend;

    constructor(backend: NotifyBackend) {
        super();
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'send',
                effect: 'write',
                external: true,
                description: 'Sends the user a notification now: on their phone (Telegram) and on any open Jarvis screen. Only to them: there is no other recipient.',
                args: z.object({
                    text: z.string().max(NOTIFICATION_TEXT_MAX).describe('The message, plain text, as you’d say it.'),
                    title: z.string().max(NOTIFICATION_TITLE_MAX).optional().describe('A few words shown bold above it, e.g. "Reminder".'),
                    untilAcknowledged: z.boolean().optional().describe('Send it again until the user presses ✓ Got it on it.'),
                    every: z.string().max(20).optional().describe('How often it is sent again, e.g. "2min", "1h" (1 minute to 1 day). Default: 5min. Implies untilAcknowledged.'),
                    times: z.int().min(REPEAT_TIMES_MIN).max(REPEAT_TIMES_MAX).optional().describe('How many times it is sent in all, the first included. Default: 12. Implies untilAcknowledged.')
                }),
                run: async (args, context) => {
                    const parsed = NotificationSendSchema.safeParse(args);
                    if (!parsed.success) throw new ToolFailure(`Not sent: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}.`);
                    let notification: Notification;
                    try {
                        notification = await this.backend.send(parsed.data, { kind: 'conversation', ...(context.conversationId !== undefined ? { id: context.conversationId } : {}) });
                    } catch (error) {
                        if (error instanceof AppError && error.key === 'api.notification.noChannel')
                            throw new ToolFailure('Not sent: no notification channel is on (no Jarvis screen or phone, and the Telegram module is off).');
                        if (error instanceof AppError && error.key === 'api.notification.tooMany') throw new ToolFailure('Not sent: too many notifications this hour. Tell the user instead.');
                        throw error;
                    }
                    return describeSend(notification);
                }
            }),
            defineTool({
                name: 'list',
                effect: 'read',
                description: 'The recent notifications sent to the user, newest first: id, when, status, how many times sent.',
                args: z.object({ waiting: z.boolean().optional().describe('Only those still waiting for ✓ Got it.') }),
                run: async ({ waiting }) => {
                    const view = await this.backend.list();
                    const items = view.notifications.filter((item) => !waiting || item.status === 'waiting').slice(0, LIST_MAX);
                    if (items.length === 0) return waiting ? 'No notification is waiting.' : 'No notifications yet.';
                    return items.map(describeItem).join('\n');
                }
            }),
            defineTool({
                name: 'acknowledge',
                effect: 'write',
                description: 'For when the user says they got a notification, or says "stop" to something ringing: stops it, as if they pressed ✓ Got it or ⏹ Stop. Without an id, every waiting one.',
                args: z.object({ id: z.int().positive().optional().describe('The notification’s id (from notify__list). Leave it out for every waiting one.') }),
                run: async ({ id }) => {
                    const done = await this.backend.acknowledge(id, 'conversation').catch(notFound);
                    if (done.length === 0) return id ? `Notification ${id} wasn’t waiting: nothing to do.` : 'No notification was waiting.';
                    return `Acknowledged: ${done.map((item) => `"${label(item)}"`).join(', ')}.`;
                }
            }),
            defineTool({
                name: 'cancel',
                effect: 'write',
                description: 'Stops a waiting notification from repeating, without it being acknowledged.',
                args: z.object({ id: z.int().positive().describe('The notification’s id (from notify__list).') }),
                run: async ({ id }) => ((await this.backend.cancel(id).catch(notFound)) ? `Stopped notification ${id}.` : `Notification ${id} wasn’t waiting: nothing to do.`)
            }),
            defineTool({
                name: 'snooze',
                effect: 'write',
                description: 'Snoozes what is ringing or waiting ("snooze", "five more minutes"): it stops now and comes again later. Without an id, everything ringing or waiting.',
                args: z.object({
                    id: z.int().positive().optional().describe('The notification’s id (from notify__list). Leave it out for everything ringing or waiting.'),
                    minutes: z.int().min(1).max(1440).optional().describe('How long. Default: its own snooze length, else 5 minutes.')
                }),
                run: async ({ id, minutes }) => {
                    const ms = minutes !== undefined ? minutes * 60_000 : undefined;
                    const ids = id !== undefined ? [id] : (await this.backend.list()).notifications.filter((item) => item.status === 'waiting').map((item) => item._id);
                    const done: Id[] = [];
                    for (const each of ids) if (await this.backend.snooze(each, ms).catch(notFound)) done.push(each);
                    if (done.length === 0) return 'Nothing was ringing or waiting.';
                    return `Snoozed ${done.length === 1 ? `notification ${done[0]}` : `${done.length} notifications`}${minutes ? ` for ${minutes} minutes` : ''}.`;
                }
            })
        ];
    }
}

function notFound(error: unknown): never {
    if (error instanceof AppError && error.key === 'api.notification.notFound') throw new ToolFailure('There is no notification with that id: see notify__list.');
    throw error;
}

function label(notification: Notification): string {
    const text = notification.title || notification.text;
    return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

function minutes(ms: number): string {
    if (ms % 3_600_000 === 0) return `${ms / 3_600_000} hour${ms === 3_600_000 ? '' : 's'}`;
    const m = Math.round(ms / 60_000);
    return `${m} minute${m === 1 ? '' : 's'}`;
}

/** What the model is told after a send. */
function describeSend(notification: Notification): string {
    // Right after `send`, every send is the first one: one per channel.
    const ok = notification.sends.filter((send) => send.ok).map((send) => CHANNEL_NAMES[send.channel] ?? send.channel);
    if (ok.length === 0) {
        const why =
            notification.sends
                .map((send) => send.error)
                .filter(Boolean)
                .join('; ') || 'it could not be sent';
        return notification.repeat ? `Not delivered yet (${why}); it will be tried again in ${minutes(notification.repeat.every)}. Id ${notification._id}.` : `Not sent: ${why}`;
    }
    const where = `Sent ${ok.length > 1 ? `on ${ok.slice(0, -1).join(', ')} and ${ok.at(-1)}` : `on ${ok[0]}`} (id ${notification._id})`;
    if (!notification.repeat) return `${where}.`;
    return `${where}; it repeats every ${minutes(notification.repeat.every)}, ${notification.repeat.times} times in all, until the user presses ✓ Got it.`;
}

/** How a channel is named to the model. */
const CHANNEL_NAMES: Record<string, string> = { telegram: 'Telegram', screen: 'the Jarvis screen' };

function describeItem(notification: Notification): string {
    const sent = notification.sends.filter((send) => send.ok).length;
    const repeat = notification.repeat ? `, sent ${sent} of ${notification.repeat.times}` : '';
    return `${notification._id} · ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(notification.createdAt)} · "${label(notification)}" · ${notification.status}${repeat}`;
}
