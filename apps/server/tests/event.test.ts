import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import { ScreenChannel } from '../src/channels/screen.ts';
import { EventModel } from '../src/models/event.ts';
import type { Notification } from '../src/types/index.ts';
import { createLogger } from '../src/utility/index.ts';

// The Jarvis screens (docs/notifications.md, The Jarvis screen): the app-wide event stream, and the screen channel that
// pops notifications up on it.

let t: TestServer | null = null;

afterEach(async () => {
    await t?.close();
    t = null;
});

async function signedIn(): Promise<{ t: TestServer; headers: Record<string, string> }> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    return { t, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' } };
}

/** Opens a screen's stream, collecting its events by name. */
async function openScreen(url: string, headers: Record<string, string>) {
    const abort = new AbortController();
    const response = await fetch(`${url}/system/event`, { headers, signal: abort.signal });
    const events: { name: string; data: Record<string, unknown> }[] = [];
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    void (async () => {
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                buffer += decoder.decode(value, { stream: true });
                let end: number;
                while ((end = buffer.indexOf('\n\n')) >= 0) {
                    const block = buffer.slice(0, end);
                    buffer = buffer.slice(end + 2);
                    const name = /^event: (.*)$/m.exec(block)?.[1];
                    const data = /^data: (.*)$/m.exec(block)?.[1];
                    if (name && data) events.push({ name, data: JSON.parse(data) as Record<string, unknown> });
                }
            }
        } catch {
            // closed
        }
    })();
    await expect.poll(() => events.some((event) => event.name === 'ready')).toBe(true);
    return { response, events, close: () => abort.abort() };
}

const statuses = (events: { name: string; data: Record<string, unknown> }[]) =>
    events.filter((event) => event.name === 'notification').map((event) => (event.data.notification as Notification).status);

describe('The event stream and the screen channel', () => {
    it('pops a notification up on an open screen, and tells it when it is stopped', async () => {
        const { t, headers } = await signedIn();
        const screen = await openScreen(t.url, headers);
        expect(screen.response.headers.get('content-type')).toBe('text/event-stream');
        const sent = await fetch(`${t.url}/assistant/notification`, { method: 'POST', headers, body: JSON.stringify({ text: 'Pick up the kids', untilAcknowledged: true }) });
        expect(sent.status).toBe(201);
        const { _id } = (await sent.json()) as { _id: number };
        await expect.poll(() => statuses(screen.events)).toEqual(['sending']);
        await fetch(`${t.url}/assistant/notification/${_id}/acknowledge`, { method: 'POST', headers });
        await expect.poll(() => statuses(screen.events)).toEqual(['sending', 'acknowledged']);
        // Delivered on the screen; no phone is connected.
        const view = await t.server.model.notification.get(_id);
        expect(view.sends).toEqual([expect.objectContaining({ channel: 'screen', ok: true }), expect.objectContaining({ channel: 'android', ok: false, error: 'No Android phone is connected.' })]);
        screen.close();
    });

    it('gives a screen that opens what is still ringing, and tells screens the schedules changed', async () => {
        const { t, headers } = await signedIn();
        const first = await openScreen(t.url, headers);
        const waiting = await t.server.model.notification.send({ text: 'Alarm', ring: true }, { kind: 'system' });
        const late = await openScreen(t.url, headers);
        await expect.poll(() => late.events.filter((event) => event.name === 'notification').map((event) => (event.data.notification as Notification)._id)).toEqual([waiting._id]);
        await t.server.model.schedule.create({ kind: 'timer', title: 'Tea', in: '4m' }, { kind: 'screen' });
        await expect.poll(() => first.events.some((event) => event.name === 'schedule')).toBe(true);
        first.close();
        late.close();
    });

    it('shows a screen that opens what it missed, until "while you were away" is closed on any screen', async () => {
        const { t, headers } = await signedIn();
        const missed = await t.server.model.notification.send({ text: 'The backup failed' }, { kind: 'system' });
        const screen = await openScreen(t.url, headers);
        await expect.poll(() => screen.events.filter((event) => event.name === 'away').map((event) => (event.data.notifications as Notification[]).map((item) => item._id))).toEqual([[missed._id]]);
        expect((await fetch(`${t.url}/assistant/notification/away/clear`, { method: 'POST', headers })).status).toBe(200);
        await expect.poll(() => screen.events.filter((event) => event.name === 'away').length).toBe(2);
        expect(await t.server.model.notification.away()).toEqual([]);
        screen.close();
    });

    it('needs the access token', async () => {
        const { t } = await signedIn();
        expect((await fetch(`${t.url}/system/event`)).status).toBe(401);
    });
});

describe('ScreenChannel', () => {
    it('fails a send with no screen open, and publishes to the open ones', async () => {
        const events = new EventModel({ logger: createLogger({ console: false }) });
        const channel = new ScreenChannel(events);
        const notification = { _id: 1 } as Notification;
        await expect(channel.send(notification)).rejects.toThrow('No Jarvis screen is open.');
        const told: unknown[] = [];
        let ended = 0;
        const close = events.connect(
            (event) => told.push(event),
            () => ended++
        )!;
        expect(await channel.send(notification)).toEqual([]);
        await channel.ended(notification);
        expect(told).toEqual([
            { type: 'notification', notification },
            { type: 'notification', notification }
        ]);
        expect(channel.view().target).toBe('1 open');
        close();
        expect(events.count).toBe(0);
        events.connect(
            () => undefined,
            () => ended++
        );
        events.stop();
        expect(ended).toBe(1);
    });
});
