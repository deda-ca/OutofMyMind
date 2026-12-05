import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import { NotifyProvider, type NotifyBackend } from '../src/tools/index.ts';
import { AppError, StatusCode } from '../src/utility/index.ts';
import type { Notification, NotificationListView, NotificationSend, NotificationSource } from '../src/types/index.ts';

// Notifications through the API and the Notify tools (docs/notifications.md). The model's rules, and Telegram, are
// tested in tests/models/notification.test.ts and plugins/telegram/tests.

let t: TestServer | null = null;

afterEach(async () => {
    await t?.close();
    t = null;
});

async function signedIn(settings: Record<string, unknown> = {}): Promise<{ t: TestServer; jwt: string }> {
    t = await startTestServer(settings);
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    return { t, jwt };
}

describe('Notification routes', () => {
    it('lists none, with no channel, and refuses to send or test without one', async () => {
        const { t, jwt } = await signedIn({ notification: { channels: { screen: { enabled: false }, android: { enabled: false } } } });
        const headers = { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' };
        const list = (await (await fetch(`${t.url}/assistant/notification`, { headers })).json()) as NotificationListView;
        expect(list).toEqual({ notifications: [], waiting: 0, channels: [] });
        const send = await fetch(`${t.url}/assistant/notification`, { method: 'POST', headers, body: JSON.stringify({ text: 'Hello' }) });
        expect(send.status).toBe(409);
        expect(((await send.json()) as { key: string }).key).toBe('api.notification.noChannel');
        const test = await fetch(`${t.url}/assistant/notification/test`, { method: 'POST', headers });
        expect(test.status).toBe(409);
        const missing = await fetch(`${t.url}/assistant/notification/12345/acknowledge`, { method: 'POST', headers });
        expect(((await missing.json()) as { key: string }).key).toBe('api.notification.notFound');
        const bad = await fetch(`${t.url}/assistant/notification`, { method: 'POST', headers, body: JSON.stringify({ text: 'Hi', every: '10s' }) });
        expect(bad.status).toBe(400);
    });

    it('needs the access token', async () => {
        const { t } = await signedIn();
        expect((await fetch(`${t.url}/assistant/notification`)).status).toBe(401);
    });

    it('has the Telegram plugin’s channel while the plugin is on, and not once it is turned off', async () => {
        // On, with no bot token (nothing goes to Telegram): its channel is there, off, saying why.
        const { t, jwt } = await signedIn({ plugins: { telegram: { enabled: true } } });
        const channels = async () =>
            ((await (await fetch(`${t.url}/assistant/notification`, { headers: { Authorization: `Bearer ${jwt}` } })).json()) as NotificationListView).channels.map((channel) => [
                channel.id,
                channel.status
            ]);
        await expect.poll(() => t.server.model.plugins.ids()).toContain('telegram');
        expect(await channels()).toEqual([
            ['screen', 'ready'],
            ['android', 'ready'],
            ['telegram', 'off']
        ]);
        // Turned off on save: its channel goes with it.
        await t.server.model.plugins.reload({ telegram: { enabled: false } });
        expect(await channels()).toEqual([
            ['screen', 'ready'],
            ['android', 'ready']
        ]);
    });
});

describe('The android channel', () => {
    it('is on by default, and off when notification.channels.android.enabled is false', async () => {
        const { t, jwt } = await signedIn({ notification: { channels: { android: { enabled: false } } } });
        const list = (await (await fetch(`${t.url}/assistant/notification`, { headers: { Authorization: `Bearer ${jwt}` } })).json()) as NotificationListView;
        expect(list.channels.map((channel) => channel.id)).toEqual(['screen']);
        expect(t.server.model.settings.current.notification.android).toEqual({ enabled: false });
        // A notification isn't sent to phones at all: only the screens' send is recorded.
        const sent = (await (
            await fetch(`${t.url}/assistant/notification`, { method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Hi' }) })
        ).json()) as { _id: number };
        expect((await t.server.model.notification.get(sent._id)).sends.map((send) => send.channel)).toEqual(['screen']);
    });
});

describe('Notify tools', () => {
    /** A backend that records sends, and answers as the model would. */
    function backend(error?: AppError) {
        const sent: { input: NotificationSend; source: NotificationSource }[] = [];
        const fake: NotifyBackend = {
            send: async (input, source) => {
                if (error) throw error;
                sent.push({ input, source });
                return {
                    _id: 9,
                    createdAt: new Date(),
                    title: input.title ?? '',
                    text: input.text,
                    repeat: input.untilAcknowledged || input.every || input.times ? { every: input.every ?? 300_000, times: input.times ?? 12 } : null,
                    ring: false,
                    snooze: null,
                    round: 0,
                    away: false,
                    source,
                    status: 'waiting',
                    sends: [{ at: new Date(), channel: 'telegram', ok: true }],
                    nextAt: null,
                    endedAt: null,
                    acknowledgedVia: null
                } satisfies Notification;
            },
            list: async () => ({ notifications: [], waiting: 0, channels: [] }),
            acknowledge: async () => [],
            cancel: async () => false,
            snooze: async () => false
        };
        return { sent, provider: new NotifyProvider(fake) };
    }

    const run = (provider: NotifyProvider, tool: string, args: Record<string, unknown>) =>
        provider
            .tools()
            .find((item) => item.name === tool)!
            .run(args, { signal: new AbortController().signal, conversationId: 77 });

    it('sends what the user asked, from the conversation, and says how it repeats', async () => {
        const { sent, provider } = backend();
        const outcome = await run(provider, 'send', { text: 'Call Sam', every: '2min', times: 20 });
        expect(sent).toEqual([{ input: { text: 'Call Sam', every: 120_000, times: 20 }, source: { kind: 'conversation', id: 77 } }]);
        expect(outcome.text).toBe('Sent on Telegram (id 9); it repeats every 2 minutes, 20 times in all, until the user presses ✓ Got it.');
    });

    it('refuses a repeat faster than a minute, and says why nothing was sent', async () => {
        const { sent, provider } = backend();
        const outcome = await run(provider, 'send', { text: 'Spam', every: '10s' });
        expect(outcome.isError).toBe(true);
        expect(outcome.text).toMatch(/At least every minute/);
        expect(sent).toEqual([]);
        const none = await run(backend(new AppError(StatusCode.Conflict, 'api.notification.noChannel')).provider, 'send', { text: 'Hi' });
        expect(none).toMatchObject({ isError: true, text: expect.stringMatching(/no notification channel/) });
    });

    it('is a write that leaves the machine; listing reads', () => {
        const { provider } = backend();
        const tools = Object.fromEntries(provider.tools().map((tool) => [tool.name, { effect: tool.effect, external: tool.external }]));
        expect(tools).toEqual({
            send: { effect: 'write', external: true },
            list: { effect: 'read', external: false },
            acknowledge: { effect: 'write', external: false },
            cancel: { effect: 'write', external: false },
            snooze: { effect: 'write', external: false }
        });
    });
});
