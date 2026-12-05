// Telegram's Bot API (https://core.telegram.org/bots/api), the few methods Jarvis uses, over `fetch`: no library and no
// Jarvis in it. The bot's token is part of every address, so it never goes into an error message (docs/telegram.md).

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

/** The most a bot may download from Telegram (`getFile`), in bytes. */
export const TELEGRAM_DOWNLOAD_MAX = 20_000_000;

/** Where a forwarded message came from (`forward_origin`): a user, a hidden user, a chat or a channel. */
export interface TelegramForwardOrigin {
    type: string;
    sender_user?: TelegramUser;
    sender_user_name?: string;
    sender_chat?: { title?: string };
    chat?: { title?: string };
}

/** A message, the parts Jarvis reads. */
export interface TelegramMessage {
    message_id: number;
    /** When it was written, in Unix seconds. */
    date: number;
    chat: { id: number; type: string };
    from?: TelegramUser;
    text?: string;
    forward_origin?: TelegramForwardOrigin;
    /** A voice note: Ogg Opus, its length in seconds. */
    voice?: { file_id: string; duration: number; mime_type?: string; file_size?: number };
}

/** The parts of an update Jarvis reads. */
export interface TelegramUpdate {
    update_id: number;
    message?: TelegramMessage;
    callback_query?: { id: string; from: TelegramUser; data?: string; message?: { message_id: number; chat: { id: number } } };
}

/** The bot itself, from `getMe`. */
export interface TelegramBotInfo {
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
     * Calls a Bot API method, its parameters as JSON (or a form, for a file). Throws `TelegramError`: Telegram's code and description, or code 0 for a network error
     * (with the cause's message, never the address, which holds the token).
     */
    public async call<T>(method: string, params: Record<string, unknown> | FormData = {}, signal?: AbortSignal, timeoutMs = 30_000): Promise<T> {
        signal?.throwIfAborted();
        const timeout = AbortSignal.timeout(timeoutMs);
        const form = params instanceof FormData;
        let response: Response;
        try {
            response = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
                method: 'POST',
                ...(form ? { body: params } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) }),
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
    public getMe(signal?: AbortSignal): Promise<TelegramBotInfo> {
        return this.call<TelegramBotInfo>('getMe', {}, signal);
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

    /** Sends a message as plain text (no HTML), with buttons in one row under it; returns its message id. */
    public async sendText(chatId: string, text: string, buttons: TelegramButton[] = []): Promise<number> {
        const sent = await this.call<{ message_id: number }>('sendMessage', {
            chat_id: chatId,
            text,
            link_preview_options: { is_disabled: true },
            ...(buttons.length ? { reply_markup: keyboard(buttons) } : {})
        });
        return sent.message_id;
    }

    /** "typing…" or "recording a voice message…" in the chat, for about 5 seconds. */
    public async chatAction(chatId: string, action: 'typing' | 'record_voice'): Promise<void> {
        await this.call('sendChatAction', { chat_id: chatId, action });
    }

    /** Sends a voice note (Ogg Opus), played in the chat as one recorded there; returns its message id. */
    public async sendVoice(chatId: string, ogg: Uint8Array, seconds: number): Promise<number> {
        const form = new FormData();
        form.set('chat_id', chatId);
        form.set('duration', String(Math.max(1, Math.round(seconds))));
        form.set('voice', new Blob([new Uint8Array(ogg)], { type: 'audio/ogg' }), 'reply.ogg');
        const sent = await this.call<{ message_id: number }>('sendVoice', form, undefined, 60_000);
        return sent.message_id;
    }

    /** The bot's menu of commands (`/new`, `/stop`), shown in the chat. */
    public async setCommands(commands: { command: string; description: string }[]): Promise<void> {
        await this.call('setMyCommands', { commands });
    }

    /** Downloads a file sent to the bot (a voice note), at most `maxBytes`. Throws `TelegramError` in words. */
    public async download(fileId: string, maxBytes = TELEGRAM_DOWNLOAD_MAX): Promise<Uint8Array> {
        const file = await this.call<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId });
        if (!file.file_path) throw new TelegramError(400, 'Telegram has no copy of that file (over 20 MB?).');
        if (file.file_size && file.file_size > maxBytes) throw new TelegramError(400, 'That file is too big.');
        let response: Response;
        try {
            response = await this.fetchImpl(`https://api.telegram.org/file/bot${this.token}/${file.file_path}`, { signal: AbortSignal.timeout(60_000) });
        } catch (error) {
            const cause = (error as Error & { cause?: Error }).cause;
            throw new TelegramError(0, this.clean(`Could not download from Telegram: ${cause?.message ?? (error as Error).message}`));
        }
        if (!response.ok) throw new TelegramError(response.status, `Could not download from Telegram (${response.status}).`);
        const data = new Uint8Array(await response.arrayBuffer());
        if (data.length > maxBytes) throw new TelegramError(400, 'That file is too big.');
        return data;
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
