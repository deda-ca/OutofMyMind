import type { Messenger, MessengerAbilities, MessengerHandlers, MessengerMessage, MessengerOutcome, MessengerQuestion, VoiceReplies } from '@jarvis/module';

import type { TelegramBot } from './bot.ts';
import { TelegramError, escapeHtml, type TelegramButton, type TelegramForwardOrigin, type TelegramMessage } from './client.ts';
import { telegramParts } from './format.ts';

/** A question's buttons' data: `ask:<question id>:<allow|always|deny>`. */
const ASK_PREFIX = 'ask:';
/** The longest voice note taken, in seconds (the core says so past it, without downloading it). */
const VOICE_MAX_S = 300;

/** What a settled question's message says under it. */
const SETTLED: Record<MessengerOutcome, string> = {
    allowed: '✓ <i>Allowed</i>',
    denied: '✕ <i>Denied</i>',
    expired: '⌛ <i>Not answered in time: nothing was done</i>',
    stopped: '⏹ <i>Stopped</i>'
};

/**
 * ✈️ Telegram's messenger (docs/telegram.md, Chatting; docs/messengers.md): the owner's messages and voice notes handed to
 * the core as the bot receives them, and the replies sent back: Markdown as Telegram's HTML (plain text when Telegram
 * refuses it), split to fit, "typing…" meanwhile, a question with Allow and Deny buttons, a voice note.
 */
export class TelegramMessenger implements Messenger {
    readonly id = 'telegram';
    readonly name = 'Telegram';
    readonly icon = '✈️';
    readonly abilities: MessengerAbilities = { buttons: true, typing: true, voice: true };
    private readonly bot: TelegramBot;
    private readonly voiceSetting: () => VoiceReplies;
    private handlers: MessengerHandlers | null = null;
    /** What each question's message said, by its message id, to change it when it is settled. */
    private readonly questions = new Map<string, string>();

    constructor(bot: TelegramBot, voiceReplies: () => VoiceReplies) {
        this.bot = bot;
        this.voiceSetting = voiceReplies;
    }

    public start(handlers: MessengerHandlers): void {
        this.handlers = handlers;
        this.bot.attach('messenger', { message: (message) => this.message(message), press: (data) => this.press(data) });
    }

    public async stop(): Promise<void> {
        this.handlers = null;
        await this.bot.detach('messenger');
    }

    public voiceReplies(): VoiceReplies {
        return this.voiceSetting();
    }

    public async send(chat: string, markdown: string): Promise<string[]> {
        const refs: string[] = [];
        for (const part of telegramParts(markdown)) refs.push(String(await this.sendPart(chat, part.html, part.plain)));
        this.bot.sent();
        return refs;
    }

    public async sendVoice(chat: string, audio: Uint8Array, seconds: number): Promise<string> {
        try {
            return String(await this.bot.withRetry(() => this.bot.client.sendVoice(chat, audio, seconds)));
        } catch (error) {
            throw new Error(this.bot.failure(error));
        }
    }

    public async typing(chat: string, voice = false): Promise<void> {
        await this.bot.client.chatAction(chat, voice ? 'record_voice' : 'typing').catch((error: unknown) => this.bot.logger.debug({ err: error }, 'Could not show “typing…”.'));
    }

    public async ask(chat: string, question: MessengerQuestion): Promise<string[]> {
        const html = `🔐 ${escapeHtml(question.summary.replace(/[\s.!?…:;,]+$/u, ''))}?`;
        const buttons: TelegramButton[] = [
            { text: '✓ Allow', data: `${ASK_PREFIX}${question.id}:allow` },
            ...(question.always ? [{ text: question.always.slice(0, 40), data: `${ASK_PREFIX}${question.id}:always` }] : []),
            { text: '✕ Deny', data: `${ASK_PREFIX}${question.id}:deny` }
        ];
        let ref: string;
        try {
            ref = String(await this.bot.withRetry(() => this.bot.client.sendMessage(chat, html, buttons)));
        } catch (error) {
            throw new Error(this.bot.failure(error));
        }
        this.questions.set(ref, html);
        return [ref];
    }

    public async settled(chat: string, refs: string[], outcome: MessengerOutcome): Promise<void> {
        for (const ref of refs) {
            const html = this.questions.get(ref) ?? '🔐';
            this.questions.delete(ref);
            try {
                await this.bot.client.editMessage(chat, Number(ref), `${html}\n\n${SETTLED[outcome]}`);
            } catch (error) {
                this.bot.logger.debug({ err: error, messageId: ref }, 'Could not change a question’s message.');
            }
        }
    }

    /** One message: its HTML, sent again as plain text when Telegram can't parse it; a 429 or a network error tried again. */
    private async sendPart(chat: string, html: string, plain: string): Promise<number> {
        try {
            return await this.bot.withRetry(() => this.bot.client.sendMessage(chat, html));
        } catch (error) {
            if (!(error instanceof TelegramError && error.code === 400 && /parse|entit|tag/i.test(error.message))) throw new Error(this.bot.failure(error));
            this.bot.logger.debug({ err: error }, 'Telegram refused a reply’s HTML; sent as plain text.');
        }
        try {
            return await this.bot.withRetry(() => this.bot.client.sendText(chat, plain));
        } catch (error) {
            throw new Error(this.bot.failure(error));
        }
    }

    /** A message from the owner's chat, handed to the core: its text, or its voice note downloaded. */
    private async message(message: TelegramMessage): Promise<void> {
        const handlers = this.handlers;
        if (!handlers) return;
        const chat = String(message.chat.id);
        const from = message.from;
        const handed: MessengerMessage = {
            ref: `${chat}:${message.message_id}`,
            chat,
            from: { id: String(from?.id ?? chat), name: from?.first_name ?? from?.username ?? '', owner: true },
            at: new Date(message.date * 1000),
            text: message.text ?? '',
            ...(message.forward_origin ? { forwarded: { name: originName(message.forward_origin) } } : {})
        };
        if (message.voice) {
            const seconds = message.voice.duration;
            // Too long: handed without its bytes (the core says so); else downloaded.
            if (seconds > VOICE_MAX_S) handed.voice = { data: new Uint8Array(), type: message.voice.mime_type ?? 'audio/ogg', seconds };
            else {
                try {
                    handed.voice = { data: await this.bot.client.download(message.voice.file_id), type: message.voice.mime_type ?? 'audio/ogg', seconds };
                } catch (error) {
                    this.bot.logger.warn({ err: error }, 'Telegram: a voice note could not be downloaded.');
                    await this.send(chat, `I couldn’t get that voice note from Telegram (${error instanceof TelegramError ? error.message : 'it failed'}). Could you send it again, or type it?`).catch(
                        () => undefined
                    );
                    return;
                }
            }
        }
        if (!handed.text && !handed.voice) {
            await this.send(chat, 'I can only read text and voice notes here for now.').catch(() => undefined);
            return;
        }
        await handlers.received(handed);
    }

    /** A press of a question's buttons: to the core; null for another button. */
    private async press(data: string): Promise<string | null> {
        if (!data.startsWith(ASK_PREFIX)) return null;
        const [id, answer] = data.slice(ASK_PREFIX.length).split(':');
        if (!id || (answer !== 'allow' && answer !== 'always' && answer !== 'deny') || !this.handlers) return 'Already answered';
        const waiting = await this.handlers.answered(id, answer);
        return waiting ? (answer === 'deny' ? 'Denied' : 'Allowed') : 'Already answered';
    }
}

/** Who a forwarded message came from, by name. */
function originName(origin: TelegramForwardOrigin): string {
    const user = origin.sender_user;
    if (user) return [user.first_name, user.username ? `@${user.username}` : ''].filter(Boolean).join(' ') || 'someone';
    return origin.sender_user_name ?? origin.sender_chat?.title ?? origin.chat?.title ?? 'someone';
}
