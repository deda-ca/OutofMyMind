import type { ChannelHandlers, Notification, NotificationChannel, NotificationChannelView } from '@jarvis/plugin';

import type { TelegramBot } from './bot.ts';
import { escapeHtml, splitMessage, type TelegramButton } from './client.ts';

/** The buttons' data: `ack:<notification id>`, `snooze:<notification id>`. */
const ACK_PREFIX = 'ack:';
const SNOOZE_PREFIX = 'snooze:';
/** Room left in a message part for the title, the repeat line and the ending line. */
const PART_MAX = 3800;

/**
 * Telegram's notification channel (docs/telegram.md): notifications sent to the owner's chat through the bot, with a
 * ✓ Got it button when they wait for one, and the presses of its buttons, which the bot hands it.
 */
export class TelegramChannel implements NotificationChannel {
    readonly id = 'telegram';
    readonly name = 'Telegram';
    readonly icon = '✈️';
    private readonly bot: TelegramBot;
    private handlers: ChannelHandlers = { acknowledge: async () => false, snooze: async () => false };

    constructor(bot: TelegramBot) {
        this.bot = bot;
    }

    public start(handlers: ChannelHandlers): void {
        this.handlers = handlers;
        this.bot.attach('channel', { press: (data) => this.press(data) });
    }

    public async stop(): Promise<void> {
        await this.bot.detach('channel');
    }

    public view(): NotificationChannelView {
        const bot = this.bot;
        const lastStranger = bot.lastStranger;
        if (!bot.setUp) return { id: this.id, name: this.name, icon: this.icon, status: 'off', error: bot.notReady(), target: null, lastStranger };
        return {
            id: this.id,
            name: this.name,
            icon: this.icon,
            status: bot.error ? 'failed' : 'ready',
            error: bot.error,
            target: `${bot.username ?? 'The bot'} → chat ${bot.chatId}`,
            lastStranger
        };
    }

    public async send(notification: Notification, sendNo: number): Promise<string[]> {
        const bot = this.bot;
        if (!bot.setUp) throw new Error(bot.notReady());
        const parts = this.render(notification, sendNo);
        const buttons = this.buttons(notification);
        const refs: string[] = [];
        try {
            for (const [index, part] of parts.entries()) {
                const last = index === parts.length - 1;
                const messageId = await bot.withRetry(() => bot.client.sendMessage(bot.chatId, part, last ? buttons : []));
                // Only the last part has the button, and only it is changed when the notification ends.
                if (last) refs.push(String(messageId));
            }
        } catch (error) {
            throw new Error(bot.failure(error));
        }
        bot.sent();
        return refs;
    }

    public async ended(notification: Notification): Promise<void> {
        const footer = endLine(notification);
        const bot = this.bot;
        if (!footer || !bot.setUp) return;
        for (const [index, send] of notification.sends.entries()) {
            if (send.channel !== this.id || !send.ok) continue;
            const parts = this.render(notification, index + 1);
            for (const ref of send.refs ?? []) {
                try {
                    await bot.client.editMessage(bot.chatId, Number(ref), `${parts[parts.length - 1]}\n\n${footer}`);
                } catch (error) {
                    // An old message (over 48 hours) can't be edited: nothing to do about it.
                    bot.logger.debug({ err: error, notificationId: notification._id, messageId: ref }, 'Could not change a sent message.');
                }
            }
        }
    }

    /** A press of ✓ Got it (⏹ Stop) or Snooze from the owner: what the phone shows; null for another button. */
    private async press(data: string): Promise<string | null> {
        const snooze = data.startsWith(SNOOZE_PREFIX);
        if (!snooze && !data.startsWith(ACK_PREFIX)) return null;
        const id = Number(data.slice(snooze ? SNOOZE_PREFIX.length : ACK_PREFIX.length));
        if (!Number.isSafeInteger(id) || id <= 0) return 'Already done';
        const waiting = snooze ? await this.handlers.snooze(id) : await this.handlers.acknowledge(id, this.id);
        return waiting ? (snooze ? 'Snoozed' : 'Got it') : 'Already done';
    }

    /** Under the last part: ⏹ Stop for one that rings, ✓ Got it for one that repeats, and Snooze when it offers one. */
    private buttons(notification: Notification): TelegramButton[] {
        const buttons: TelegramButton[] = [];
        if (notification.ring) buttons.push({ text: '⏹ Stop', data: `${ACK_PREFIX}${notification._id}` });
        else if (notification.repeat) buttons.push({ text: '✓ Got it', data: `${ACK_PREFIX}${notification._id}` });
        if (notification.snooze) buttons.push({ text: `💤 Snooze ${minutesText(notification.snooze)}`, data: `${SNOOZE_PREFIX}${notification._id}` });
        return buttons;
    }

    /** The message's parts as HTML: the first with the title, a repeat marked, and the text split to fit. */
    private render(notification: Notification, sendNo: number): string[] {
        const repeat = sendNo > 1 && notification.repeat ? `${notification.ring ? '🔔' : '🔁'} ${sendNo} of ${notification.repeat.times}\n` : '';
        const title = notification.title ? `<b>${escapeHtml(notification.title)}</b>\n` : '';
        return splitMessage(notification.text, PART_MAX).map((part, index) => `${index === 0 ? repeat + title : ''}${escapeHtml(part)}`);
    }
}

/** What a sent message says once its notification ended; null when there's nothing to say. */
function endLine(notification: Notification): string | null {
    const at = notification.endedAt ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(notification.endedAt) : '';
    const time = (date: Date | null) => (date ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(date) : '');
    if (notification.status === 'snoozed') return `💤 <i>Snoozed until ${time(notification.nextAt)}</i>`;
    if (notification.status === 'acknowledged') return notification.ring ? `⏹ <i>Stopped, ${at}</i>` : `✓ <i>Got it, ${at}</i>`;
    if (notification.status === 'cancelled') return `✕ <i>Stopped, ${at}</i>`;
    if (notification.status === 'expired') return `⏹ <i>Stopped after ${notification.sends.length} tries</i>`;
    return null;
}

/** "5 min", "1 h", "1 h 30 min". */
function minutesText(ms: number): string {
    const minutes = Math.round(ms / 60_000);
    const hours = Math.floor(minutes / 60);
    if (hours === 0) return `${minutes} min`;
    return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}
