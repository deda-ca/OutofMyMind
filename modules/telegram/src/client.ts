// Telegram's Bot API (https://core.telegram.org/bots/api), the few methods Jarvis uses, over `fetch`: no library and no
// Jarvis in it. The bot's token is part of every address, so it never goes into an error message (docs/notifications.md).

/** The longest message Telegram takes, in characters. */
export const TELEGRAM_MESSAGE_MAX = 4096;

/** How long `getUpdates` holds the request open when nothing arrives (long polling), in seconds. */
export const TELEGRAM_POLL_SECONDS = 50;

/** A failed Bot API call: Telegram's error code (`401`, `403`, `409`, `429`…) or 0 for a network error, and its words. */
export class TelegramError extends Error {
    readonly code: number;
    /** With a 429: how long Telegram asks to wait, in seconds. */
    readonly retryAfter: number | null;

    constructor(code: number, message: string, retryAfter: number | null = null) {
        super(message);
        this.name = 'TelegramError';
        this.code = code;
        this.retryAfter = retryAfter;
    }
}

/** A button under a message: pressing it sends the bot `data` (a callback query). */
export interface TelegramButton {
    text: string;
    data: string;
}

/** Who sent something: their user id is also their private chat's id. */
export interface TelegramUser {
    id: number;
    first_name?: string;
    username?: string;
}

/** The parts of an update Jarvis reads. */
export interface TelegramUpdate {
    update_id: number;
    message?: { message_id: number; date: number; chat: { id: number; type: string }; from?: TelegramUser; text?: string };
    callback_query?: { id: string; from: TelegramUser; data?: string; message?: { message_id: number; chat: { id: number } } };
}

/** The bot itself, from `getMe`. */
export interface TelegramBot {
    id: number;
    username: string;
    first_name: string;
}

type Fetch = typeof fetch;

/** The Bot API, for one bot. `fetchImpl` is for tests. */
export class TelegramClient {
    private readonly token: string;
    private readonly fetchImpl: Fetch;

    constructor(token: string, fetchImpl: Fetch = fetch) {
        this.token = token;
        this.fetchImpl = fetchImpl;
    }

    /**
     * Calls a Bot API method. Throws `TelegramError`: Telegram's code and description, or code 0 for a network error
     * (with the cause's message, never the address, which holds the token).
     */
    public async call<T>(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal, timeoutMs = 30_000): Promise<T> {
        const timeout = AbortSignal.timeout(timeoutMs);
        let response: Response;
        try {
            response = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(params),
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout
            });
        } catch (error) {
            if (signal?.aborted) throw error;
            const cause = (error as Error & { cause?: Error }).cause;
            throw new TelegramError(0, this.clean(timeout.aborted ? 'Telegram did not answer in time.' : `Could not reach Telegram: ${cause?.message ?? (error as Error).message}`));
        }
        let body: { ok?: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } };
        try {
            body = (await response.json()) as typeof body;
        } catch {
            throw new TelegramError(response.status, `Telegram answered ${response.status} with no JSON.`);
        }
        if (!body.ok) throw new TelegramError(body.error_code ?? response.status, this.clean(body.description ?? `Telegram answered ${response.status}.`), body.parameters?.retry_after ?? null);
        return body.result as T;
    }

    /** The bot: checks the token. */
    public getMe(signal?: AbortSignal): Promise<TelegramBot> {
        return this.call<TelegramBot>('getMe', {}, signal);
    }

    /** Sends an HTML message, with buttons in one row under it; returns its message id. */
    public async sendMessage(chatId: string, html: string, buttons: TelegramButton[] = []): Promise<number> {
        const sent = await this.call<{ message_id: number }>('sendMessage', {
            chat_id: chatId,
            text: html,
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            ...(buttons.length ? { reply_markup: keyboard(buttons) } : {})
        });
        return sent.message_id;
    }

    /** Replaces a message's text and buttons (none: the buttons are removed). */
    public async editMessage(chatId: string, messageId: number, html: string, buttons: TelegramButton[] = []): Promise<void> {
        await this.call('editMessageText', { chat_id: chatId, message_id: messageId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: keyboard(buttons) });
    }

    /** Ends the spinner on a pressed button, with a short note shown on the phone. */
    public async answerCallback(callbackId: string, text: string): Promise<void> {
        await this.call('answerCallbackQuery', { callback_query_id: callbackId, text });
    }

    /**
     * The updates after `offset`, waiting up to `timeoutS` for one (long polling): Telegram answers the moment something
     * arrives. Confirms every update before `offset`.
     */
    public getUpdates(offset: number | undefined, signal: AbortSignal, timeoutS = TELEGRAM_POLL_SECONDS): Promise<TelegramUpdate[]> {
        return this.call<TelegramUpdate[]>(
            'getUpdates',
            { ...(offset !== undefined ? { offset } : {}), timeout: timeoutS, allowed_updates: ['message', 'callback_query'] },
            signal,
            (timeoutS + 20) * 1000
        );
    }

    /** Removes the token from a text, in case Telegram or the network ever echoes the address. */
    private clean(text: string): string {
        return this.token ? text.split(this.token).join('<token>') : text;
    }
}

function keyboard(buttons: TelegramButton[]) {
    return { inline_keyboard: buttons.length ? [buttons.map((button) => ({ text: button.text, callback_data: button.data }))] : [] };
}

/** Escapes text for a message sent as HTML. */
export function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Splits a text into parts of at most `max` characters, at a line break or a space when there is one in the last fifth. */
export function splitMessage(text: string, max = TELEGRAM_MESSAGE_MAX): string[] {
    const parts: string[] = [];
    let rest = text;
    while (rest.length > max) {
        const window = rest.slice(0, max);
        const at = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
        const cut = at > max * 0.8 ? at : max;
        parts.push(rest.slice(0, cut).trimEnd());
        rest = rest.slice(cut).trimStart();
    }
    if (rest || parts.length === 0) parts.push(rest);
    return parts;
}
