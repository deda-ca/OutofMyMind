import { describe, expect, it } from 'vitest';

import type { PluginHost, Notification } from '@jarvis/plugin';

import telegramPlugin from '../index.ts';
import { TelegramSettingsSchema, type TelegramSettings } from '../src/types.ts';
import { TelegramChannel } from '../src/channel.ts';
import { TelegramBot, type TelegramBotContext } from '../src/bot.ts';
import { BOT_TOKEN, TelegramSetup } from '../src/setup.ts';
import { TelegramClient, TelegramError, escapeHtml, splitMessage } from '../src/client.ts';
import { quietLogger } from './helpers.ts';

// Telegram (docs/telegram.md): the Bot API client over a stubbed fetch (the token never in an error), and
// the channel: the ✓ Got it button, acknowledgements from the owner only, messages changed when a notification ends.

const TOKEN = '123456:SECRET-token';
const OWNER = '9210555621';
/** Answered by a request held open until it is aborted, as a quiet long poll is. */
const HOLD = Symbol('hold');

/** The bot's own calls while it receives: not recorded by `quiet` stubs. */
const POLLING = new Set(['getMe', 'setMyCommands', 'getUpdates']);

/**
 * A fetch that records each call (method and body) and answers from `answer`. `quiet`: the bot is checked, and its long
 * poll held open, without being recorded.
 */
function stubFetch(answer: (method: string, body: Record<string, unknown>) => unknown, quiet = false) {
    const calls: { method: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
        const method = url.split('/').at(-1)!;
        const body = (init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(String(init.body))) as Record<string, unknown>;
        if (quiet && POLLING.has(method)) {
            if (method === 'getUpdates') return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
            const result = method === 'getMe' ? { id: 1, username: 'jarvis_bot', first_name: 'Jarvis' } : true;
            return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        calls.push({ method, body });
        const result = answer(method, body);
        if (result instanceof Error) throw result;
        if (result === HOLD) return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
        return new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    return { calls, fetchImpl };
}

const ok = (result: unknown) => ({ ok: true, result });

function notification(change: Partial<Notification> = {}): Notification {
    return {
        _id: 42,
        createdAt: new Date('2026-12-01T10:00:00Z'),
        title: 'Reminder',
        text: 'Take the <chicken> out & rest it',
        repeat: { every: 300_000, times: 12 },
        ring: false,
        snooze: null,
        round: 0,
        away: false,
        source: { kind: 'system' },
        status: 'waiting',
        sends: [],
        nextAt: null,
        endedAt: null,
        acknowledgedVia: null,
        ...change
    };
}

/** The bot, and its notification channel. */
function botAndChannel(ctx: TelegramBotContext) {
    const bot = new TelegramBot(ctx);
    return { bot, channel: new TelegramChannel(bot) };
}

function channelWith(answer: (method: string, body: Record<string, unknown>) => unknown, quiet = true) {
    const stub = stubFetch(answer, quiet);
    const { bot, channel } = botAndChannel({ token: TOKEN, chatId: OWNER, logger: quietLogger(), fetch: stub.fetchImpl, sleep: async () => {} });
    return { bot, channel, calls: stub.calls };
}

describe('TelegramClient', () => {
    it('sends HTML with the buttons in one row, and returns the message id', async () => {
        const { calls, fetchImpl } = stubFetch(() => ok({ message_id: 7 }));
        const client = new TelegramClient(TOKEN, fetchImpl);
        expect(await client.sendMessage(OWNER, '<b>Hi</b>', [{ text: '✓ Got it', data: 'ack:1' }])).toBe(7);
        expect(calls[0]).toEqual({
            method: 'sendMessage',
            body: expect.objectContaining({ chat_id: OWNER, text: '<b>Hi</b>', parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '✓ Got it', callback_data: 'ack:1' }]] } })
        });
    });

    it('throws Telegram’s code and words, and a 429’s wait', async () => {
        const { fetchImpl } = stubFetch(() => ({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 3', parameters: { retry_after: 3 } }));
        const error = await new TelegramClient(TOKEN, fetchImpl).getMe().catch((caught: unknown) => caught as TelegramError);
        expect(error).toBeInstanceOf(TelegramError);
        expect(error).toMatchObject({ code: 429, retryAfter: 3 });
    });

    it('never puts the token in an error', async () => {
        const { fetchImpl } = stubFetch(() => new TypeError('fetch failed', { cause: new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TOKEN}/getMe`) }));
        const error = (await new TelegramClient(TOKEN, fetchImpl).getMe().catch((caught: unknown) => caught)) as TelegramError;
        expect(error.code).toBe(0);
        expect(error.message).not.toContain(TOKEN);
        expect(error.message).toContain('<token>');
    });

    it('splits long text at a space or line break, and escapes HTML', () => {
        const parts = splitMessage(`${'a'.repeat(90)} ${'b'.repeat(30)}`, 100);
        expect(parts).toEqual(['a'.repeat(90), 'b'.repeat(30)]);
        expect(splitMessage('short', 100)).toEqual(['short']);
        expect(escapeHtml('<a> & b')).toBe('&lt;a&gt; &amp; b');
    });
});

describe('TelegramChannel', () => {
    it('sends to the owner with a ✓ Got it button when it waits for one, the text escaped', async () => {
        const { channel, calls } = channelWith(() => ok({ message_id: 11 }));
        expect(await channel.send(notification(), 1)).toEqual(['11']);
        expect(calls[0]!.body).toMatchObject({ chat_id: OWNER, text: '<b>Reminder</b>\nTake the &lt;chicken&gt; out &amp; rest it' });
        expect(calls[0]!.body.reply_markup).toEqual({ inline_keyboard: [[{ text: '✓ Got it', callback_data: 'ack:42' }]] });
    });

    it('marks a repeat, and sends a one-off without a button', async () => {
        const { channel, calls } = channelWith(() => ok({ message_id: 12 }));
        await channel.send(notification(), 3);
        expect(String(calls[0]!.body.text)).toMatch(/^🔁 3 of 12\n<b>Reminder<\/b>/);
        await channel.send(notification({ repeat: null }), 1);
        expect(calls[1]!.body.reply_markup).toBeUndefined();
    });

    it('rings with ⏹ Stop and 💤 Snooze, and a press on Snooze snoozes it', async () => {
        const { bot, channel, calls } = channelWith(() => ok({ message_id: 14 }));
        await channel.send(notification({ ring: true, snooze: 300_000 }), 2);
        expect(String(calls[0]!.body.text)).toMatch(/^🔔 2 of 12/);
        expect(calls[0]!.body.reply_markup).toEqual({
            inline_keyboard: [
                [
                    { text: '⏹ Stop', callback_data: 'ack:42' },
                    { text: '💤 Snooze 5 min', callback_data: 'snooze:42' }
                ]
            ]
        });
        const snoozed: number[] = [];
        channel.start({ acknowledge: async () => true, snooze: async (id) => (snoozed.push(id), true) });
        await bot.handleUpdate({ update_id: 5, callback_query: { id: 'q5', from: { id: Number(OWNER) }, data: 'snooze:42' } });
        expect(snoozed).toEqual([42]);
        expect(calls.at(-1)!.body).toEqual({ callback_query_id: 'q5', text: 'Snoozed' });
        await channel.stop();
    });

    it('fails with why in words, and shows a blocked bot as the channel’s error', async () => {
        const { channel } = channelWith(() => ({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }));
        await expect(channel.send(notification(), 1)).rejects.toThrow(/blocked it/);
        expect(channel.view()).toMatchObject({ status: 'failed', error: expect.stringMatching(/blocked it/) });
    });

    it('tries a network failure once more', async () => {
        let tries = 0;
        const { channel } = channelWith(() => (++tries === 1 ? new TypeError('fetch failed') : ok({ message_id: 13 })));
        expect(await channel.send(notification(), 1)).toEqual(['13']);
        expect(tries).toBe(2);
    });

    it('acknowledges a press from the owner only', async () => {
        const { bot, channel, calls } = channelWith(() => ok(true));
        const acknowledged: number[] = [];
        channel.start({
            acknowledge: async (id) => {
                acknowledged.push(id);
                return true;
            },
            snooze: async () => false
        });
        await bot.handleUpdate({ update_id: 1, callback_query: { id: 'q1', from: { id: Number(OWNER) }, data: 'ack:42' } });
        expect(acknowledged).toEqual([42]);
        expect(calls.at(-1)).toEqual({ method: 'answerCallbackQuery', body: { callback_query_id: 'q1', text: 'Got it' } });
        // Someone else: ignored, unanswered, remembered for the screen.
        await bot.handleUpdate({ update_id: 2, callback_query: { id: 'q2', from: { id: 555, first_name: 'Eve' }, data: 'ack:42' } });
        expect(acknowledged).toEqual([42]);
        expect(calls).toHaveLength(1);
        expect(channel.view().lastStranger).toMatchObject({ chatId: '555', name: 'Eve' });
        await channel.stop();
    });

    it('hands the owner’s messages to the messenger only, and ignores strangers’', async () => {
        const { bot, channel, calls } = channelWith(() => ok(true));
        const message = (from: number, text: string, type = 'private') => ({ update_id: 3, message: { message_id: 1, date: 0, chat: { id: from, type }, from: { id: from }, text } });
        // No messenger started: nothing answers it.
        await bot.handleUpdate(message(Number(OWNER), 'hello?'));
        expect(calls).toHaveLength(0);
        expect(calls.filter((call) => call.method === 'sendMessage')).toHaveLength(0);
        const handed: string[] = [];
        bot.attach('messenger', { message: async (received) => void handed.push(received.text ?? '') });
        await bot.handleUpdate(message(Number(OWNER), 'ok'));
        expect(handed).toEqual(['ok']);
        await bot.handleUpdate(message(777, '/start'));
        await bot.handleUpdate(message(Number(OWNER), 'in a group', 'group'));
        expect(handed).toEqual(['ok']);
        expect(channel.view().lastStranger?.chatId).toBe(OWNER);
        await bot.detach('messenger');
    });

    it('changes every sent message when the notification ends: no button, and why', async () => {
        const { channel, calls } = channelWith(() => ok(true));
        const sends = [
            { at: new Date(), channel: 'telegram', ok: true, refs: ['11'] },
            { at: new Date(), channel: 'telegram', ok: false, error: 'offline' },
            { at: new Date(), channel: 'telegram', ok: true, refs: ['13'] }
        ];
        await channel.ended(notification({ status: 'acknowledged', endedAt: new Date('2026-12-01T10:42:00'), sends }));
        expect(calls.map((call) => [call.method, call.body.message_id])).toEqual([
            ['editMessageText', 11],
            ['editMessageText', 13]
        ]);
        expect(String(calls[0]!.body.text)).toMatch(/✓ <i>Got it, 10:42<\/i>$/);
        expect(String(calls[1]!.body.text)).toMatch(/^🔁 3 of 12/);
        expect(calls[0]!.body.reply_markup).toEqual({ inline_keyboard: [] });
    });

    it('receives by long polling, from where it got to, and stops', async () => {
        let polls = 0;
        const { channel, calls } = channelWith((method) => {
            if (method === 'getMe') return ok({ id: 1, username: 'jarvis_bot', first_name: 'Jarvis' });
            if (method === 'getUpdates') {
                polls++;
                if (polls === 1) return ok([{ update_id: 100, callback_query: { id: 'q', from: { id: Number(OWNER) }, data: 'ack:42' } }]);
                return HOLD;
            }
            return ok(true);
        }, false);
        const acknowledged: number[] = [];
        channel.start({
            acknowledge: async (id) => {
                acknowledged.push(id);
                return true;
            },
            snooze: async () => false
        });
        await expect.poll(() => polls).toBe(2);
        expect(acknowledged).toEqual([42]);
        const updates = calls.filter((call) => call.method === 'getUpdates').map((call) => call.body.offset);
        expect(updates).toEqual([undefined, 101]);
        expect(channel.view().target).toBe(`@jarvis_bot → chat ${OWNER}`);
        await channel.stop();
    });
});

describe('TelegramChannel, set up and changed', () => {
    it('without a token or a chat id: off, saying why, a send fails, and nothing is received', async () => {
        const stub = stubFetch(() => ok(true));
        const { bot, channel } = botAndChannel({ token: '', chatId: OWNER, logger: quietLogger(), fetch: stub.fetchImpl, sleep: async () => {} });
        expect(bot.setUp).toBe(false);
        expect(channel.view()).toMatchObject({ status: 'off', error: expect.stringMatching(/paste your bot’s token/), target: null });
        await expect(channel.send(notification(), 1)).rejects.toThrow(/Not set up/);
        channel.start({ acknowledge: async () => false, snooze: async () => false });
        await channel.stop();
        expect(stub.calls).toEqual([]);
    });

    it('a new bot is received from at once, and the old one let go', async () => {
        const stub = stubFetch((method) => (method === 'getMe' ? ok({ id: 1, username: 'jarvis_bot', first_name: 'Jarvis' }) : method === 'getUpdates' ? HOLD : ok(true)));
        const { bot, channel } = botAndChannel({ token: '', chatId: '', logger: quietLogger(), fetch: stub.fetchImpl, sleep: async () => {} });
        channel.start({ acknowledge: async () => false, snooze: async () => false });
        await bot.configure({ token: TOKEN, chatId: OWNER });
        await expect.poll(() => stub.calls.filter((call) => call.method === 'getUpdates').length).toBe(1);
        expect(channel.view()).toMatchObject({ status: 'ready', target: `@jarvis_bot → chat ${OWNER}` });
        await bot.configure({ token: '', chatId: OWNER });
        expect(channel.view().status).toBe('off');
        await channel.stop();
    });
});

describe('the Telegram plugin', () => {
    it('is off by default, and its settings are valid when the section is empty', () => {
        expect(telegramPlugin.id).toBe('telegram');
        expect(telegramPlugin.enabledByDefault).toBe(false);
        expect(telegramPlugin.settings.parse({})).toEqual({ voiceReplies: 'voice' });
        // Nothing to write in the file: the token is in the Vault, the chat paired on the screen.
        expect(telegramPlugin.settings.safeParse({ botToken: 'x:y' }).success).toBe(false);
    });

    it('declares its bot token as a secret of its own', () => {
        expect(telegramPlugin.secrets?.map((secret) => secret.name)).toEqual([BOT_TOKEN]);
        expect(telegramPlugin.vault).toBeUndefined();
    });

    it('starts with a provider named for it, with no tools, its channel and its messenger', async () => {
        const { host } = fakeHost();
        const instance = await telegramPlugin.create(host);
        expect(instance.provider).toMatchObject({ id: 'telegram', source: 'plugin' });
        expect(instance.provider.tools()).toEqual([]);
        expect(instance.provider.status()).toMatchObject({ status: 'failed', error: expect.stringMatching(/Not set up/) });
        expect(instance.channels?.map((channel) => channel.id)).toEqual(['telegram']);
        expect(instance.messengers?.map((messenger) => messenger.id)).toEqual(['telegram']);
    });

    it('listens to the Vault: a token typed, or the Vault unlocked or locked, is read again', async () => {
        const { host, heard } = fakeHost();
        await telegramPlugin.create(host);
        expect(heard.sort()).toEqual(['vault.changed', 'vault.locked', 'vault.unlocked']);
    });
});

/** A host with a Vault (`secrets`, locked or not) and a store, in memory. */
function fakeHost(options: { secrets?: Record<string, string>; store?: Record<string, unknown>; locked?: boolean } = {}) {
    const secrets = new Map(Object.entries(options.secrets ?? {}));
    const store = new Map(Object.entries(options.store ?? {}));
    const state = { locked: options.locked ?? false, reads: 0, changed: 0 };
    const heard: string[] = [];
    const host = {
        logger: quietLogger(),
        settings: () => TelegramSettingsSchema.parse({}),
        store: { get: async (key: string) => store.get(key), set: async (key: string, value: unknown) => void store.set(key, value) },
        vault: { locked: () => state.locked },
        secrets: {
            get: async (name: string) => {
                if (state.locked) throw new Error('locked');
                state.reads++;
                return secrets.get(name) ?? null;
            },
            set: async (name: string, value: string) => void secrets.set(name, value)
        },
        events: {
            on: (name: string) => {
                heard.push(name);
                return () => undefined;
            }
        },
        changed: () => void state.changed++
    } as unknown as PluginHost<TelegramSettings>;
    return { host, secrets, store, state, heard };
}

describe('Telegram, set up from the Vault', () => {
    const telegramBot = () => new TelegramBot({ token: '', chatId: '', logger: quietLogger(), fetch: stubFetch(() => HOLD).fetchImpl, sleep: async () => {} });

    it('reads its token from the Vault and its chat from its store', async () => {
        const { host } = fakeHost({ secrets: { [BOT_TOKEN]: TOKEN }, store: { chatId: OWNER } });
        const telegram = telegramBot();
        await new TelegramSetup(host, telegram).load();
        expect(telegram.setUp).toBe(true);
    });

    it('while the Vault is locked, waits for it, without asking it for the token', async () => {
        const { host, state } = fakeHost({ secrets: { [BOT_TOKEN]: TOKEN }, store: { chatId: OWNER }, locked: true });
        const telegram = telegramBot();
        await new TelegramSetup(host, telegram).load();
        expect(state.reads).toBe(0);
        expect(telegram.setUp).toBe(false);
        expect(new TelegramChannel(telegram).view()).toMatchObject({ status: 'off', error: expect.stringMatching(/Vault to be unlocked/) });
    });

    it('a chat forgotten is forgotten: it pairs again, with a new code', async () => {
        const { host, store } = fakeHost({ store: { chatId: OWNER }, secrets: { [BOT_TOKEN]: TOKEN } });
        const telegram = telegramBot();
        const setup = new TelegramSetup(host, telegram);
        await setup.load();
        await setup.forget();
        expect(store.get('chatId')).toBe('');
        expect(telegram.setUp).toBe(false);
        expect(telegram.pairing()?.code).toMatch(/^\d{6}$/);
    });
});

describe('Telegram pairing: the owner’s chat found by a code', () => {
    const bot = { id: 1, username: 'jarvis_bot', first_name: 'Jarvis' };
    const message = (text: string, chat = 777, type = 'private') => ({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: chat, type }, from: { id: chat, first_name: 'Ana' }, text } });

    async function pairing(onPaired: (chatId: string) => Promise<void> = async () => undefined) {
        const stub = stubFetch((method) => (method === 'getMe' ? ok(bot) : method === 'getUpdates' ? HOLD : ok({ message_id: 5 })));
        const { bot: telegram, channel } = botAndChannel({ token: TOKEN, chatId: '', logger: quietLogger(), fetch: stub.fetchImpl, sleep: async () => {}, onPaired });
        channel.start({ acknowledge: async () => false, snooze: async () => false });
        await expect.poll(() => telegram.pairing()?.link).toMatch(/^https:\/\/t\.me\/jarvis_bot\?start=\d{6}$/);
        return { bot: telegram, channel, stub };
    }

    it('with a token and no chat, shows a link and a code, and can’t send yet', async () => {
        const { bot, channel } = await pairing();
        expect(bot.setUp).toBe(false);
        expect(channel.view()).toMatchObject({ status: 'off', error: expect.stringMatching(/Waiting for your chat/) });
        await expect(channel.send(notification(), 1)).rejects.toThrow(/Waiting for your chat/);
        await channel.stop();
    });

    it('the code from the link, in a private chat, makes that chat the owner’s', async () => {
        const kept: string[] = [];
        const { bot, channel, stub } = await pairing(async (chatId) => void kept.push(chatId));
        const code = bot.pairing()!.code;
        await bot.handleUpdate(message(`/start ${code}`));
        expect(kept).toEqual(['777']);
        expect(bot.setUp).toBe(true);
        expect(bot.pairing()).toBeNull();
        expect(stub.calls.find((call) => call.method === 'sendMessage')?.body).toMatchObject({ chat_id: '777', text: expect.stringMatching(/Connected/) });
        await channel.stop();
    });

    it('a wrong code, or the right one in a group, is a stranger; five wrong codes make a new one', async () => {
        const kept: string[] = [];
        const { bot, channel } = await pairing(async (chatId) => void kept.push(chatId));
        const code = bot.pairing()!.code;
        await bot.handleUpdate(message(code, -100, 'group'));
        expect(channel.view().lastStranger).toMatchObject({ chatId: '-100' });
        for (let i = 0; i < 4; i++) await bot.handleUpdate(message('000000' === code ? '111111' : '000000', 888));
        expect(kept).toEqual([]);
        expect(bot.pairing()!.code).not.toBe(code);
        await channel.stop();
    });
});
