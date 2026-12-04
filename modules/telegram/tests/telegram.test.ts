import { describe, expect, it } from 'vitest';

import type { ModuleHost, Notification } from '@jarvis/module';

import telegramModule from '../index.ts';
import { TelegramSettingsSchema, type TelegramSettings } from '../src/types.ts';
import { TelegramChannel } from '../src/channel.ts';
import { TelegramClient, TelegramError, escapeHtml, splitMessage } from '../src/client.ts';
import { quietLogger } from './helpers.ts';

// Telegram (docs/telegram.md): the Bot API client over a stubbed fetch (the token never in an error), and
// the channel: the ✓ Got it button, acknowledgements from the owner only, messages changed when a notification ends.

const TOKEN = '123456:SECRET-token';
const OWNER = '9210555621';
/** Answered by a request held open until it is aborted, as a quiet long poll is. */
const HOLD = Symbol('hold');

/** A fetch that records each call (method and body) and answers from `answer`. */
function stubFetch(answer: (method: string, body: Record<string, unknown>) => unknown) {
    const calls: { method: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
        const method = url.split('/').at(-1)!;
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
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

function channelWith(answer: (method: string, body: Record<string, unknown>) => unknown) {
    const stub = stubFetch(answer);
    const channel = new TelegramChannel({ token: TOKEN, chatId: OWNER, logger: quietLogger(), fetch: stub.fetchImpl, sleep: async () => {} });
    return { channel, calls: stub.calls };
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
        const { channel, calls } = channelWith(() => ok({ message_id: 14 }));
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
        channel['handlers'] = { acknowledge: async () => true, snooze: async (id) => (snoozed.push(id), true) };
        await channel.handleUpdate({ update_id: 5, callback_query: { id: 'q5', from: { id: Number(OWNER) }, data: 'snooze:42' } });
        expect(snoozed).toEqual([42]);
        expect(calls.at(-1)!.body).toEqual({ callback_query_id: 'q5', text: 'Snoozed' });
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
        const { channel, calls } = channelWith(() => ok(true));
        const acknowledged: number[] = [];
        channel['handlers'] = {
            acknowledge: async (id) => {
                acknowledged.push(id);
                return true;
            },
            snooze: async () => false
        };
        await channel.handleUpdate({ update_id: 1, callback_query: { id: 'q1', from: { id: Number(OWNER) }, data: 'ack:42' } });
        expect(acknowledged).toEqual([42]);
        expect(calls.at(-1)).toEqual({ method: 'answerCallbackQuery', body: { callback_query_id: 'q1', text: 'Got it' } });
        // Someone else: ignored, unanswered, remembered for the screen.
        await channel.handleUpdate({ update_id: 2, callback_query: { id: 'q2', from: { id: 555, first_name: 'Eve' }, data: 'ack:42' } });
        expect(acknowledged).toEqual([42]);
        expect(calls).toHaveLength(1);
        expect(channel.view().lastStranger).toMatchObject({ chatId: '555', name: 'Eve' });
    });

    it('answers the owner’s message once that chat isn’t built, and ignores strangers’', async () => {
        const { channel, calls } = channelWith(() => ok({ message_id: 1 }));
        const message = (from: number, text: string) => ({ update_id: 3, message: { message_id: 1, date: 0, chat: { id: from, type: 'private' }, from: { id: from }, text } });
        await channel.handleUpdate(message(Number(OWNER), 'ok'));
        await channel.handleUpdate(message(Number(OWNER), 'hello?'));
        expect(calls.filter((call) => call.method === 'sendMessage')).toHaveLength(1);
        await channel.handleUpdate(message(777, '/start'));
        expect(calls).toHaveLength(1);
        expect(channel.view().lastStranger?.chatId).toBe('777');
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
        });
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
        const channel = new TelegramChannel({ token: '', chatId: OWNER, logger: quietLogger(), fetch: stub.fetchImpl, sleep: async () => {} });
        expect(channel.setUp).toBe(false);
        expect(channel.view()).toMatchObject({ status: 'off', error: expect.stringMatching(/modules\.telegram needs botToken/), target: null });
        await expect(channel.send(notification(), 1)).rejects.toThrow(/Not set up/);
        channel.start({ acknowledge: async () => false, snooze: async () => false });
        await channel.stop();
        expect(stub.calls).toEqual([]);
    });

    it('a new bot, saved in the config file, is received from at once, and the old one let go', async () => {
        const stub = stubFetch((method) => (method === 'getMe' ? ok({ id: 1, username: 'jarvis_bot', first_name: 'Jarvis' }) : method === 'getUpdates' ? HOLD : ok(true)));
        const channel = new TelegramChannel({ token: '', chatId: '', logger: quietLogger(), fetch: stub.fetchImpl, sleep: async () => {} });
        channel.start({ acknowledge: async () => false, snooze: async () => false });
        await channel.configure({ token: TOKEN, chatId: OWNER });
        await expect.poll(() => stub.calls.filter((call) => call.method === 'getUpdates').length).toBe(1);
        expect(channel.view()).toMatchObject({ status: 'ready', target: `@jarvis_bot → chat ${OWNER}` });
        await channel.configure({ token: '', chatId: OWNER });
        expect(channel.view().status).toBe('off');
        await channel.stop();
    });
});

describe('the Telegram module', () => {
    it('is off by default, and its settings are valid when the section is empty', () => {
        expect(telegramModule.id).toBe('telegram');
        expect(telegramModule.enabledByDefault).toBe(false);
        expect(telegramModule.settings.parse({})).toEqual({ botToken: '', chatId: '' });
        expect(telegramModule.settings.parse({ botToken: 'x:y', chatId: 123 })).toEqual({ botToken: 'x:y', chatId: '123' });
    });

    it('starts with a provider named for it, with no tools, and its channel', async () => {
        const host = { logger: quietLogger(), settings: () => TelegramSettingsSchema.parse({}) } as unknown as ModuleHost<TelegramSettings>;
        const instance = await telegramModule.create(host);
        expect(instance.provider).toMatchObject({ id: 'telegram', source: 'module' });
        expect(instance.provider.tools()).toEqual([]);
        expect(instance.provider.status()).toMatchObject({ status: 'failed', error: expect.stringMatching(/Not set up/) });
        expect(instance.channels?.map((channel) => channel.id)).toEqual(['telegram']);
    });
});
