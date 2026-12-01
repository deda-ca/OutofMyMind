import type { Logger } from '../utility/index.ts';
import { TelegramClient, TelegramError, escapeHtml, splitMessage, type TelegramBot, type TelegramButton, type TelegramUpdate } from '../utility/telegram.ts';
import type { Id, Notification, NotificationChannelView } from '../types/index.ts';
import type { ChannelHandlers, NotificationChannel } from './channel.ts';

/** The buttons' data: `ack:<notification id>`, `snooze:<notification id>`. */
const ACK_PREFIX = 'ack:';
const SNOOZE_PREFIX = 'snooze:';
/** Room left in a message part for the title, the repeat line and the ending line. */
const PART_MAX = 3800;
/** A 429 is waited out once when Telegram asks for at most this long. */
const RETRY_AFTER_MAX_S = 30;
/** A network error is tried once more after this long. */
const NETWORK_RETRY_MS = 5000;
/** Waits between failed polls: from 1 s, doubling, up to a minute. */
const POLL_BACKOFF_MIN_MS = 1000;
const POLL_BACKOFF_MAX_MS = 60_000;
/** The owner writing to the bot is told chat isn't built at most this often. */
const NO_CHAT_NOTE_MS = 3_600_000;

/** What the Telegram channel needs. `client` and `sleep` are for tests. */
export interface TelegramChannelContext {
    token: string;
    chatId: string;
    logger: Logger;
    client?: TelegramClient;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Telegram (docs/notifications.md, Telegram): the owner's own bot. Sends notifications to the owner's chat, with a ✓ Got
 * it button when they wait for one, and receives the button presses by long polling. Only the owner's chat is sent to or
 * listened to. Every update goes through `handleUpdate`, so a webhook can feed it later.
 */
export class TelegramChannel implements NotificationChannel {
    readonly id = 'telegram';
    readonly name = 'Telegram';
    readonly icon = '✈️';
    private readonly client: TelegramClient;
    private readonly chatId: string;
    private readonly logger: Logger;
    private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    private handlers: ChannelHandlers = { acknowledge: async () => false, snooze: async () => false };
    private bot: TelegramBot | null = null;
    /** Why it can't send, when it can't (a bad token, blocked by the owner, another program reading the bot). */
    private error: string | null = null;
    private lastStranger: NotificationChannelView['lastStranger'] = null;
    private lastNoChatNote = 0;
    private abort: AbortController | null = null;
    private polling: Promise<void> | null = null;

    constructor(ctx: TelegramChannelContext) {
        this.client = ctx.client ?? new TelegramClient(ctx.token);
        this.chatId = ctx.chatId;
        this.logger = ctx.logger;
        this.sleep = ctx.sleep ?? sleep;
    }

    public start(handlers: ChannelHandlers): void {
        this.handlers = handlers;
        this.abort = new AbortController();
        this.polling = this.poll(this.abort.signal);
    }

    public async stop(): Promise<void> {
        this.abort?.abort();
        await this.polling;
        this.polling = null;
    }

    public view(): NotificationChannelView {
        return {
            id: this.id,
            name: this.name,
            icon: this.icon,
            status: this.error ? 'failed' : 'ready',
            error: this.error,
            target: `${this.bot ? `@${this.bot.username}` : 'The bot'} → chat ${this.chatId}`,
            lastStranger: this.lastStranger ? { ...this.lastStranger } : null
        };
    }

    public async send(notification: Notification, sendNo: number): Promise<string[]> {
        const parts = this.render(notification, sendNo);
        const buttons = this.buttons(notification);
        const refs: string[] = [];
        try {
            for (const [index, part] of parts.entries()) {
                const last = index === parts.length - 1;
                const messageId = await this.withRetry(() => this.client.sendMessage(this.chatId, part, last ? buttons : []));
                // Only the last part has the button, and only it is changed when the notification ends.
                if (last) refs.push(String(messageId));
            }
        } catch (error) {
            throw new Error(this.failure(error));
        }
        this.error = null;
        return refs;
    }

    public async ended(notification: Notification): Promise<void> {
        const footer = endLine(notification);
        if (!footer) return;
        for (const [index, send] of notification.sends.entries()) {
            if (send.channel !== this.id || !send.ok) continue;
            const parts = this.render(notification, index + 1);
            for (const ref of send.refs ?? []) {
                try {
                    await this.client.editMessage(this.chatId, Number(ref), `${parts[parts.length - 1]}\n\n${footer}`);
                } catch (error) {
                    // An old message (over 48 hours) can't be edited: nothing to do about it.
                    this.logger.debug({ err: error, notificationId: notification._id, messageId: ref }, 'Could not change a sent message.');
                }
            }
        }
    }

    /** One update, from polling (or a webhook, later): a button press or a message. Only the owner's are acted on. */
    public async handleUpdate(update: TelegramUpdate): Promise<void> {
        const press = update.callback_query;
        if (press) {
            if (String(press.from.id) !== this.chatId) {
                this.stranger(String(press.from.id), press.from.first_name ?? press.from.username ?? '');
                return;
            }
            const data = press.data ?? '';
            const snooze = data.startsWith(SNOOZE_PREFIX);
            const id = Number(data.slice(snooze ? SNOOZE_PREFIX.length : ACK_PREFIX.length));
            let answer = 'Already done';
            if ((snooze || data.startsWith(ACK_PREFIX)) && Number.isSafeInteger(id) && id > 0) {
                const waiting = snooze ? await this.handlers.snooze(id as Id) : await this.handlers.acknowledge(id as Id, this.id);
                if (waiting) answer = snooze ? 'Snoozed' : 'Got it';
            }
            await this.client.answerCallback(press.id, answer).catch((error: unknown) => this.logger.debug({ err: error }, 'Could not answer a button press.'));
            return;
        }
        const message = update.message;
        if (!message) return;
        const chat = String(message.chat.id);
        if (chat !== this.chatId || String(message.from?.id ?? '') !== this.chatId) {
            this.stranger(chat, message.from?.first_name ?? message.from?.username ?? '');
            return;
        }
        // Chat isn't built yet (docs/notifications.md, Later): say so, now and then.
        if (Date.now() - this.lastNoChatNote < NO_CHAT_NOTE_MS) return;
        this.lastNoChatNote = Date.now();
        await this.client
            .sendMessage(this.chatId, "I can't chat here yet: I only send notifications. Talk to me on a Jarvis screen.")
            .catch((error: unknown) => this.logger.debug({ err: error }, 'Could not answer a message.'));
    }

    /** Checks the bot, then receives its updates until stopped: long polling, with a growing wait after a failure. */
    private async poll(signal: AbortSignal): Promise<void> {
        let offset: number | undefined;
        let wait = POLL_BACKOFF_MIN_MS;
        while (!signal.aborted) {
            try {
                if (!this.bot) {
                    this.bot = await this.client.getMe(signal);
                    this.logger.info({ bot: this.bot.username }, 'Telegram bot ready.');
                }
                const updates = await this.client.getUpdates(offset, signal);
                if (this.error?.startsWith('Another program')) this.error = null;
                wait = POLL_BACKOFF_MIN_MS;
                for (const update of updates) {
                    offset = update.update_id + 1;
                    await this.handleUpdate(update).catch((error: unknown) => this.logger.warn({ err: error }, 'A Telegram update failed.'));
                }
            } catch (error) {
                if (signal.aborted) break;
                const code = error instanceof TelegramError ? error.code : 0;
                if (code === 409) this.error = 'Another program is receiving this bot’s updates (only one can): stop it, or give Jarvis a bot of its own.';
                else if (code === 401 || code === 404) this.error = 'Telegram refused the bot token: check notification.channels.telegram.botToken.';
                const level = code === 0 ? 'debug' : 'warn';
                this.logger[level]({ code, message: (error as Error).message, retryInMs: wait }, 'Telegram: receiving failed.');
                await this.sleep(wait, signal).catch(() => undefined);
                wait = Math.min(wait * 2, POLL_BACKOFF_MAX_MS);
            }
        }
    }

    /** A send, tried again once after a 429 (when the wait is short) or a network error. */
    private async withRetry<T>(run: () => Promise<T>): Promise<T> {
        try {
            return await run();
        } catch (error) {
            if (!(error instanceof TelegramError)) throw error;
            if (error.code === 429 && error.retryAfter !== null && error.retryAfter <= RETRY_AFTER_MAX_S) await this.sleep(error.retryAfter * 1000, new AbortController().signal);
            else if (error.code === 0) await this.sleep(NETWORK_RETRY_MS, new AbortController().signal);
            else throw error;
            return run();
        }
    }

    /** Why a send failed, in words; a bad token or a blocked bot is also the channel's error until a send works. */
    private failure(error: unknown): string {
        const code = error instanceof TelegramError ? error.code : -1;
        let reason = (error as Error).message;
        if (code === 401 || code === 404) reason = 'Telegram refused the bot token.';
        else if (code === 403) reason = 'The bot can’t write to you: you blocked it, or never sent it /start.';
        else if (code === 400 && /chat not found/i.test(reason)) reason = 'Telegram has no such chat: check notification.channels.telegram.chatId, and send the bot /start.';
        if (code === 401 || code === 403 || code === 404 || code === 400) this.error = reason;
        return reason;
    }

    private stranger(chatId: string, name: string): void {
        this.lastStranger = { chatId, name, at: new Date() };
        this.logger.info({ chatId, name }, 'Telegram: ignored someone who is not the owner.');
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

function sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}
