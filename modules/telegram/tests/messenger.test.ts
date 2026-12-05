import { describe, expect, it } from 'vitest';

import type { MessengerAnswer, MessengerMessage, ModuleHost, VoiceReplies } from '@jarvis/module';

import telegramModule from '../index.ts';
import { TelegramBot } from '../src/bot.ts';
import { TelegramMessenger } from '../src/messenger.ts';
import { telegramParts } from '../src/format.ts';
import type { TelegramSettings } from '../src/types.ts';
import { quietLogger } from './helpers.ts';

// ✈️ Telegram's messenger (docs/telegram.md, Chatting): Markdown as Telegram's HTML and split to fit, the plain-text
// fallback, "typing…", a question's buttons and their presses, voice notes in (`getFile`) and out (`sendVoice`), the bot's
// menu, and only the owner's messages handed over; all over a stubbed fetch.

const TOKEN = '123456:SECRET-token';
const OWNER = '9210555621';

interface Call {
    method: string;
    body: Record<string, unknown>;
}

/** A fetch that records each Bot API call, answers from `answer`, holds the long poll open, and serves a file's bytes. */
function stubFetch(answer: (method: string, body: Record<string, unknown>) => unknown = () => ({ message_id: 1 })) {
    const calls: Call[] = [];
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
        if (url.includes('/file/bot')) return new Response(new Uint8Array([79, 103, 103, 83, 1, 2, 3]), { status: 200 });
        const method = url.split('/').at(-1)!;
        if (method === 'getUpdates') return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
        const body = (init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(String(init.body))) as Record<string, unknown>;
        calls.push({ method, body });
        const result = method === 'getMe' ? { id: 1, username: 'jarvis_bot', first_name: 'Jarvis' } : answer(method, body);
        if (result && typeof result === 'object' && 'error_code' in result) return new Response(JSON.stringify({ ok: false, ...result }), { status: 400 });
        return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    return { calls, fetchImpl };
}

/** A messenger on a bot paired with the owner, started, with what it hands over and the answers it passes on. */
function messengerWith(answer?: (method: string, body: Record<string, unknown>) => unknown, voiceReplies: VoiceReplies = 'voice') {
    const stub = stubFetch(answer);
    const bot = new TelegramBot({ token: TOKEN, chatId: OWNER, logger: quietLogger(), fetch: stub.fetchImpl, sleep: async () => {} });
    const messenger = new TelegramMessenger(bot, () => voiceReplies);
    const handed: MessengerMessage[] = [];
    const answered: [string, MessengerAnswer][] = [];
    messenger.start({
        received: async (message) => void handed.push(message),
        answered: async (id, answer) => (answered.push([id, answer]), id === 'q1')
    });
    const sent = () => stub.calls.filter((call) => call.method === 'sendMessage');
    return { bot, messenger, calls: stub.calls, handed, answered, sent };
}

const update = (message: Record<string, unknown>, from = Number(OWNER), type = 'private') => ({
    update_id: 1,
    message: { message_id: 9, date: 1_700_000_000, chat: { id: from, type }, from: { id: from, first_name: 'Ana' }, ...message }
});

describe('Markdown as Telegram’s HTML', () => {
    it('renders emphasis, code, links, headings, lists, quotes, a table and an image, escaped', () => {
        const [part] = telegramParts(
            [
                '# Plan',
                '',
                'Buy **milk** & *eggs*, ~~bread~~, `x < 2` and see [the list](https://example.com/a_b?x=1&y=2).',
                '',
                '- one',
                '  - two',
                '1. first',
                '',
                '> quoted',
                '',
                '| Day | Rain |',
                '|-----|------|',
                '| Mon | 20% |',
                '',
                '![a chart](https://example.com/c.png)',
                '',
                '```mermaid',
                'graph TD; A-->B',
                '```'
            ].join('\n')
        );
        expect(part!.html).toBe(
            [
                '<b>Plan</b>',
                '',
                'Buy <b>milk</b> &amp; <i>eggs</i>, <s>bread</s>, <code>x &lt; 2</code> and see <a href="https://example.com/a_b?x=1&amp;y=2">the list</a>.',
                '',
                '• one\n  • two\n1. first',
                '',
                '<blockquote>quoted</blockquote>',
                '',
                '<pre>Day  Rain\nMon  20%</pre>',
                '',
                '<a href="https://example.com/c.png">a chart</a>',
                '',
                '<pre>graph TD; A--&gt;B</pre>'
            ].join('\n')
        );
    });

    it('splits a long reply on its blocks, then its lines, each part within Telegram’s limit; a code block kept whole', () => {
        const paragraph = 'word '.repeat(300).trim();
        const code = '```\n' + 'line\n'.repeat(100) + '```';
        const parts = telegramParts([paragraph, paragraph, code, paragraph].join('\n\n'), 4096);
        expect(parts.length).toBeGreaterThan(1);
        for (const part of parts) expect(part.html.length).toBeLessThanOrEqual(4096);
        expect(parts.some((part) => part.html.includes(`<pre>${'line\n'.repeat(99)}line</pre>`))).toBe(true);
        const huge = telegramParts('word '.repeat(3000), 4096);
        expect(huge.length).toBeGreaterThan(3);
        for (const part of huge) expect(part.html.length).toBeLessThanOrEqual(4096);
    });
});

describe('TelegramMessenger', () => {
    it('sends a reply as HTML, and again as plain text when Telegram can’t parse it', async () => {
        let first = true;
        const { messenger, sent } = messengerWith((method) => {
            if (method === 'sendMessage' && first) {
                first = false;
                return { error_code: 400, description: 'Bad Request: can’t parse entities' };
            }
            return { message_id: 5 };
        });
        expect(await messenger.send(OWNER, 'It is **sunny**.')).toEqual(['5']);
        expect(sent()[0]!.body).toMatchObject({ chat_id: OWNER, text: 'It is <b>sunny</b>.', parse_mode: 'HTML' });
        expect(sent()[1]!.body).toMatchObject({ chat_id: OWNER, text: 'It is **sunny**.' });
        expect(sent()[1]!.body.parse_mode).toBeUndefined();
        await messenger.stop();
    });

    it('shows “typing…” and “recording a voice message…”', async () => {
        const { messenger, calls } = messengerWith(() => true);
        await messenger.typing(OWNER);
        await messenger.typing(OWNER, true);
        expect(calls.filter((call) => call.method === 'sendChatAction').map((call) => call.body.action)).toEqual(['typing', 'record_voice']);
        await messenger.stop();
    });

    it('asks with Allow and Deny (and Always), passes a press on, and settles the message', async () => {
        const { bot, messenger, calls, sent, answered } = messengerWith((method) => (method === 'sendMessage' ? { message_id: 77 } : true));
        expect(await messenger.ask(OWNER, { id: 'q1', summary: 'Send the mail to Bob.', always: 'Always allow mail' })).toEqual(['77']);
        expect(sent()[0]!.body).toMatchObject({
            text: '🔐 Send the mail to Bob?',
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: '✓ Allow', callback_data: 'ask:q1:allow' },
                        { text: 'Always allow mail', callback_data: 'ask:q1:always' },
                        { text: '✕ Deny', callback_data: 'ask:q1:deny' }
                    ]
                ]
            }
        });
        await bot.handleUpdate({ update_id: 2, callback_query: { id: 'c', from: { id: Number(OWNER) }, data: 'ask:q1:allow' } });
        expect(answered).toEqual([['q1', 'allow']]);
        expect(calls.find((call) => call.method === 'answerCallbackQuery')?.body).toEqual({ callback_query_id: 'c', text: 'Allowed' });
        // Another's press: ignored.
        await bot.handleUpdate({ update_id: 3, callback_query: { id: 'd', from: { id: 555 }, data: 'ask:q1:deny' } });
        expect(answered).toHaveLength(1);
        await messenger.settled(OWNER, ['77'], 'allowed');
        expect(calls.find((call) => call.method === 'editMessageText')?.body).toMatchObject({
            message_id: 77,
            text: '🔐 Send the mail to Bob?\n\n✓ <i>Allowed</i>',
            reply_markup: { inline_keyboard: [] }
        });
        await messenger.stop();
    });

    it('hands over the owner’s messages, a forwarded one marked, and nobody else’s', async () => {
        const { bot, messenger, handed } = messengerWith();
        await bot.handleUpdate(update({ text: 'Add milk' }));
        await bot.handleUpdate(update({ text: 'Meet at 6?', forward_origin: { type: 'user', sender_user: { id: 5, first_name: 'Bob' } } }));
        await bot.handleUpdate(update({ text: 'Hi' }, 777));
        await bot.handleUpdate(update({ text: 'Hi' }, Number(OWNER), 'group'));
        expect(handed).toEqual([
            { ref: `${OWNER}:9`, chat: OWNER, from: { id: OWNER, name: 'Ana', owner: true }, at: new Date(1_700_000_000_000), text: 'Add milk' },
            expect.objectContaining({ text: 'Meet at 6?', forwarded: { name: 'Bob' } })
        ]);
        await messenger.stop();
    });

    it('downloads a voice note and hands its bytes over; one too long is handed without them', async () => {
        const { bot, messenger, handed, calls } = messengerWith((method) => (method === 'getFile' ? { file_path: 'voice/file_1.oga', file_size: 7 } : { message_id: 1 }));
        await bot.handleUpdate(update({ voice: { file_id: 'F1', duration: 3, mime_type: 'audio/ogg' } }));
        expect(calls.find((call) => call.method === 'getFile')?.body).toEqual({ file_id: 'F1' });
        expect(handed[0]).toMatchObject({ text: '', voice: { type: 'audio/ogg', seconds: 3 } });
        expect([...handed[0]!.voice!.data.subarray(0, 4)]).toEqual([79, 103, 103, 83]);
        await bot.handleUpdate(update({ voice: { file_id: 'F2', duration: 900 } }));
        expect(handed[1]!.voice).toMatchObject({ seconds: 900, data: new Uint8Array() });
        expect(calls.filter((call) => call.method === 'getFile')).toHaveLength(1);
        await messenger.stop();
    });

    it('says what it can’t read: a sticker, a photo', async () => {
        const { bot, messenger, handed, sent } = messengerWith();
        await bot.handleUpdate(update({ sticker: {} }));
        expect(handed).toEqual([]);
        expect(sent()[0]!.body.text).toMatch(/only read text and voice notes/);
        await messenger.stop();
    });

    it('sends a voice note as a form, with its length', async () => {
        const { messenger, calls } = messengerWith(() => ({ message_id: 31 }));
        expect(await messenger.sendVoice(OWNER, new Uint8Array([1, 2, 3]), 2.4)).toBe('31');
        const call = calls.find((item) => item.method === 'sendVoice')!;
        expect(call.body).toMatchObject({ chat_id: OWNER, duration: '2' });
        expect(call.body.voice).toBeInstanceOf(Blob);
        await messenger.stop();
    });

    it('sets /new and /stop in the bot’s menu when the bot is checked', async () => {
        const { calls, messenger } = messengerWith(() => true);
        await expect.poll(() => calls.find((call) => call.method === 'setMyCommands')).toBeTruthy();
        expect(calls.find((call) => call.method === 'setMyCommands')!.body.commands).toEqual([
            { command: 'new', description: 'Start a new conversation' },
            { command: 'stop', description: 'Stop the reply being written' }
        ]);
        await messenger.stop();
    });
});

describe('the Telegram module: voice replies on its card', () => {
    it('a press of its button moves to the next choice, saved as its setting', async () => {
        const saved: Partial<TelegramSettings>[] = [];
        let settings: TelegramSettings = { voiceReplies: 'voice' };
        const store = new Map<string, unknown>([['chatId', OWNER]]);
        const host = {
            logger: quietLogger(),
            settings: () => settings,
            saveSettings: async (change: Partial<TelegramSettings>) => {
                saved.push(change);
                settings = { ...settings, ...change };
            },
            store: { get: async (key: string) => store.get(key), set: async (key: string, value: unknown) => void store.set(key, value) },
            vault: { locked: () => true },
            secrets: { get: async () => null },
            events: { on: () => () => undefined },
            changed: () => undefined
        } as unknown as ModuleHost<TelegramSettings>;
        const instance = await telegramModule.create(host);
        // Not set up (the Vault is locked): no buttons yet.
        expect(instance.provider.actions?.()).toEqual([]);
        // Set up: the button says the choice now.
        const bot = (instance.messengers![0] as unknown as { bot: TelegramBot }).bot;
        await bot.configure({ token: TOKEN, chatId: OWNER });
        expect(instance.provider.actions?.()[0]).toMatchObject({ id: 'voice-replies', key: 'module.telegram.voiceRepliesVoice' });
        await instance.provider.act!('voice-replies');
        await instance.provider.act!('voice-replies');
        expect(saved).toEqual([{ voiceReplies: 'always' }, { voiceReplies: 'off' }]);
        expect(instance.messengers![0]!.voiceReplies?.()).toBe('off');
        await bot.configure({ token: '', chatId: '' });
    });
});
