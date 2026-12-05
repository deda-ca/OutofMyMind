import { randomInt } from 'node:crypto';

import type { ModuleLogger, NotificationChannelView } from '@jarvis/module';

import { TelegramClient, TelegramError, type TelegramBotInfo, type TelegramMessage, type TelegramUpdate } from './client.ts';

/** A 429 is waited out once when Telegram asks for at most this long. */
const RETRY_AFTER_MAX_S = 30;
/** A network error is tried once more after this long. */
const NETWORK_RETRY_MS = 5000;
/** Waits between failed polls: from 1 s, doubling, up to a minute. */
const POLL_BACKOFF_MIN_MS = 1000;
const POLL_BACKOFF_MAX_MS = 60_000;
/** Wrong pairing codes before a new one is made (a stranger guessing). */
const PAIR_TRIES = 5;

/** The bot's menu, set when the bot is checked: the core's commands (docs/messengers.md, A message from the owner). */
export const BOT_COMMANDS = [
    { command: 'new', description: 'Start a new conversation' },
    { command: 'stop', description: 'Stop the reply being written' }
];

/**
 * The bot and the owner's chat with it: the token from the Vault, the chat found by pairing (docs/telegram.md). No token:
 * not set up, or `locked` (the Vault is). A token and no chat: pairing, waiting for the owner to send the bot its code.
 */
export interface TelegramTarget {
    token: string;
    chatId: string;
    /** The Vault is locked, so the token can't be read: waiting for it. */
    locked?: boolean;
}

/** While pairing: what the owner sends the bot, and the link that sends it. */
export interface TelegramPairing {
    code: string;
    /** `https://t.me/<bot>?start=<code>`; null until the bot is known. */
    link: string | null;
    /** `@jarvis_bot`; null until the bot is known. */
    bot: string | null;
}

/** What the bot needs. `fetch` and `sleep` are for tests. */
export interface TelegramBotContext extends TelegramTarget {
    logger: ModuleLogger;
    /** The owner sent the pairing code: their chat, to keep. */
    onPaired?: (chatId: string) => Promise<void>;
    /** What it shows changed by itself (the bot checked, so the pairing link is known): the Tools screen loads again. */
    onChange?: () => void;
    fetch?: typeof fetch;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Who takes what the bot receives from the owner: the notification channel its buttons (✓ Got it, Snooze), the messenger
 * the owner's messages and its question's buttons (docs/telegram.md, Chatting).
 */
export interface TelegramReceiver {
    /** A button pressed by the owner, by its data: the short note to show on the phone, or null when it isn't this one's. */
    press?(data: string): Promise<string | null>;
    /** A message from the owner's own chat. */
    message?(message: TelegramMessage): Promise<void>;
}

/** What the bot says while it has no token. */
const NO_TOKEN = 'Not set up: paste your bot’s token (from @BotFather) on Assistant → Tools → Telegram.';
/** What it says while the Vault, which keeps the token, is locked. */
const LOCKED = 'Waiting for the Vault to be unlocked (System → Vault): the bot’s token is kept there.';

/**
 * ✈️ Telegram's one receiver (docs/telegram.md): the owner's own bot, its client, pairing, and its updates by long polling,
 * handed to the notification channel (a press of its buttons) or the messenger (a message from the owner, a press of a
 * question's). Telegram lets one program read a bot's updates, so there is one poller for both; it runs while either
 * is started. Only the owner's chat is listened to. Every update goes through `handleUpdate`, so a webhook can feed it later.
 */
export class TelegramBot {
    private clientNow: TelegramClient;
    private token: string;
    private chat: string;
    private locked: boolean;
    /** The code the owner sends the bot to pair, while there is a token and no chat. */
    private pairCode: string | null = null;
    private wrongCodes = 0;
    private readonly onPaired: (chatId: string) => Promise<void>;
    private readonly onChange: () => void;
    private readonly fetchImpl: typeof fetch | undefined;
    readonly logger: ModuleLogger;
    readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    private info: TelegramBotInfo | null = null;
    /** Why it can't send, when it can't (a bad token, blocked by the owner, another program reading the bot). */
    private errorNow: string | null = null;
    private lastStrangerNow: NotificationChannelView['lastStranger'] = null;
    private abort: AbortController | null = null;
    private polling: Promise<void> | null = null;
    /** Who is started and takes its updates: received from while there is one. */
    private readonly receivers = new Map<string, TelegramReceiver>();

    constructor(ctx: TelegramBotContext) {
        this.token = ctx.token;
        this.chat = ctx.chatId;
        this.locked = ctx.locked ?? false;
        this.onPaired = ctx.onPaired ?? (async () => undefined);
        this.onChange = ctx.onChange ?? (() => undefined);
        this.newPairCode();
        this.fetchImpl = ctx.fetch;
        this.clientNow = new TelegramClient(ctx.token, ctx.fetch);
        this.logger = ctx.logger;
        this.sleep = ctx.sleep ?? sleep;
    }

    /** The Bot API for the bot now (a new one after `configure`). */
    public get client(): TelegramClient {
        return this.clientNow;
    }

    /** The owner's chat; empty until paired. */
    public get chatId(): string {
        return this.chat;
    }

    /** Whether it has a bot token and a chat id: it can send. */
    public get setUp(): boolean {
        return this.token !== '' && this.chat !== '';
    }

    /** Why it can't send, when it failed (a bad token, a blocked bot); null otherwise. */
    public get error(): string | null {
        return this.errorNow;
    }

    /** The last chat that wrote to the bot and isn't the owner's. */
    public get lastStranger(): NotificationChannelView['lastStranger'] {
        return this.lastStrangerNow ? { ...this.lastStrangerNow } : null;
    }

    /** `@jarvis_bot`, once the bot is checked. */
    public get username(): string | null {
        return this.info ? `@${this.info.username}` : null;
    }

    /** While pairing (a token, no chat): the code to send the bot, and the link that sends it. Null otherwise. */
    public pairing(): TelegramPairing | null {
        if (!this.pairCode) return null;
        return { code: this.pairCode, link: this.info ? `https://t.me/${this.info.username}?start=${this.pairCode}` : null, bot: this.username };
    }

    /** Why it can't send yet: the Vault locked, no token, or waiting for the owner's chat. */
    public notReady(): string {
        if (this.locked) return LOCKED;
        if (!this.token) return NO_TOKEN;
        if (this.errorNow) return this.errorNow;
        const pairing = this.pairing();
        return pairing?.link
            ? `Waiting for your chat: open ${pairing.link} on your phone and press Start, or send ${pairing.bot} the code ${pairing.code}.`
            : 'Checking the bot’s token with Telegram…';
    }

    /** One more receiver (`channel`, `messenger`), started: the bot is received from while there is one. */
    public attach(name: string, receiver: TelegramReceiver): void {
        this.receivers.set(name, receiver);
        if (!this.polling) this.receive();
    }

    /** A receiver stopped: with none left, the bot isn't received from. */
    public async detach(name: string): Promise<void> {
        this.receivers.delete(name);
        if (this.receivers.size === 0) await this.stopReceiving();
    }

    /**
     * The bot or the chat changed (a token typed, the Vault locked or unlocked, a chat paired or forgotten): what it knew
     * of the old bot is forgotten, and the new one is received from while a receiver is started.
     */
    public async configure(target: TelegramTarget): Promise<void> {
        const locked = target.locked ?? false;
        if (target.token === this.token && target.chatId === this.chat && locked === this.locked) return;
        await this.stopReceiving();
        const sameBot = target.token === this.token;
        this.token = target.token;
        this.chat = target.chatId;
        this.locked = locked;
        this.newPairCode();
        this.clientNow = new TelegramClient(target.token, this.fetchImpl);
        if (!sameBot) this.info = null;
        this.errorNow = null;
        this.lastStrangerNow = null;
        this.logger.info('Telegram: the bot or the chat changed.');
        if (this.receivers.size > 0) this.receive();
    }

    /** One update, from polling (or a webhook, later): a button press or a message. Only the owner's are acted on. */
    public async handleUpdate(update: TelegramUpdate): Promise<void> {
        const press = update.callback_query;
        if (press) {
            if (!this.chat || String(press.from.id) !== this.chat) {
                this.stranger(String(press.from.id), press.from.first_name ?? press.from.username ?? '');
                return;
            }
            let answer: string | null = null;
            for (const receiver of this.receivers.values()) {
                answer = (await receiver.press?.(press.data ?? '')) ?? null;
                if (answer !== null) break;
            }
            await this.client.answerCallback(press.id, answer ?? 'Already done').catch((error: unknown) => this.logger.debug({ err: error }, 'Could not answer a button press.'));
            return;
        }
        const message = update.message;
        if (!message) return;
        if (!this.chat) return this.pair(message);
        const chat = String(message.chat.id);
        if (message.chat.type !== 'private' || chat !== this.chat || String(message.from?.id ?? '') !== this.chat) {
            this.stranger(chat, message.from?.first_name ?? message.from?.username ?? '');
            return;
        }
        const takers = [...this.receivers.values()].filter((receiver) => receiver.message);
        if (!takers.length) return void this.logger.debug('Telegram: a message from the owner, and nothing to answer it.');
        for (const receiver of takers) await receiver.message!(message);
    }

    /** A send, tried again once after a 429 (when the wait is short) or a network error. */
    public async withRetry<T>(run: () => Promise<T>): Promise<T> {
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

    /** Why a send failed, in words; a bad token or a blocked bot is also the bot's error until a send works. */
    public failure(error: unknown): string {
        const code = error instanceof TelegramError ? error.code : -1;
        let reason = (error as Error).message;
        if (code === 401 || code === 404) reason = 'Telegram refused the bot’s token.';
        else if (code === 403) reason = 'The bot can’t write to you: you blocked it, or never sent it /start.';
        else if (code === 400 && /chat not found/i.test(reason)) reason = 'Telegram has no such chat: Forget the chat on Assistant → Tools → Telegram, and pair it again.';
        if (code === 401 || code === 403 || code === 404 || (code === 400 && /chat not found/i.test((error as Error).message))) this.errorNow = reason;
        return reason;
    }

    /** A send worked: the last failure is over. */
    public sent(): void {
        this.errorNow = null;
    }

    /** A new pairing code while there is a token and no chat; none otherwise. Six digits, from the system's random source. */
    private newPairCode(): void {
        this.wrongCodes = 0;
        this.pairCode = this.token && !this.chat ? String(randomInt(0, 1_000_000)).padStart(6, '0') : null;
    }

    /**
     * A message while pairing: the code (`/start <code>`, from the link, or the code alone) in a private chat makes that
     * chat the owner's. Anything else is a stranger; after a few wrong codes, a new one is made.
     */
    private async pair(message: TelegramMessage): Promise<void> {
        const from = message.from?.first_name ?? message.from?.username ?? '';
        const text = (message.text ?? '').trim().replace(/^\/start\s+/, '');
        const chat = String(message.chat.id);
        if (!this.pairCode || message.chat.type !== 'private' || text !== this.pairCode) {
            this.stranger(chat, from);
            if (++this.wrongCodes >= PAIR_TRIES) {
                this.logger.warn({ chatId: chat }, 'Telegram: too many wrong pairing codes; a new one was made.');
                this.newPairCode();
            }
            return;
        }
        this.chat = chat;
        this.pairCode = null;
        this.lastStrangerNow = null;
        this.logger.info({ chatId: chat, name: from }, 'Telegram: paired with the owner’s chat.');
        await this.onPaired(chat);
        await this.client
            .sendMessage(chat, '✓ Connected. Write to me here or send a voice note, as you would at home; my notifications come here too.')
            .catch((error: unknown) => this.logger.debug({ err: error }, 'Could not say the chat was paired.'));
    }

    /** Starts receiving the bot's updates, when it has a token (with no chat yet: to pair). */
    private receive(): void {
        if (!this.token || this.locked || this.polling) return;
        this.abort = new AbortController();
        this.polling = this.poll(this.abort.signal);
    }

    private async stopReceiving(): Promise<void> {
        this.abort?.abort();
        await this.polling;
        this.polling = null;
    }

    /** Checks the bot (and sets its menu), then receives its updates until stopped: long polling, with a growing wait after a failure. */
    private async poll(signal: AbortSignal): Promise<void> {
        let offset: number | undefined;
        let wait = POLL_BACKOFF_MIN_MS;
        while (!signal.aborted) {
            try {
                if (!this.info) {
                    this.info = await this.client.getMe(signal);
                    this.logger.info({ bot: this.info.username }, 'Telegram bot ready.');
                    await this.client.setCommands(BOT_COMMANDS).catch((error: unknown) => this.logger.debug({ err: error }, 'Could not set the bot’s menu.'));
                    this.onChange();
                }
                const updates = await this.client.getUpdates(offset, signal);
                if (this.errorNow?.startsWith('Another program')) this.errorNow = null;
                wait = POLL_BACKOFF_MIN_MS;
                for (const update of updates) {
                    offset = update.update_id + 1;
                    await this.handleUpdate(update).catch((error: unknown) => this.logger.warn({ err: error }, 'A Telegram update failed.'));
                }
            } catch (error) {
                if (signal.aborted) break;
                const code = error instanceof TelegramError ? error.code : 0;
                if (code === 409) this.errorNow = 'Another program is receiving this bot’s updates (only one can): stop it, or give Jarvis a bot of its own.';
                else if (code === 401 || code === 404) this.errorNow = 'Telegram refused the bot’s token: replace it on Assistant → Tools → Telegram.';
                const level = code === 0 ? 'debug' : 'warn';
                this.logger[level]({ code, message: (error as Error).message, retryInMs: wait }, 'Telegram: receiving failed.');
                await this.sleep(wait, signal).catch(() => undefined);
                wait = Math.min(wait * 2, POLL_BACKOFF_MAX_MS);
            }
        }
    }

    private stranger(chatId: string, name: string): void {
        this.lastStrangerNow = { chatId, name, at: new Date() };
        this.logger.info({ chatId, name }, 'Telegram: ignored someone who is not the owner.');
    }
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
