import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import { ScheduleProvider } from '../src/tools/index.ts';
import type { ScheduleListView } from '../src/types/index.ts';

// Timers, alarms, reminders and tasks through the API and the Schedule tools (docs/schedules.md). The rules are tested in
// tests/models/schedule.test.ts; the clock isn't started here, so nothing goes off on its own.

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

const tool = (provider: ScheduleProvider, name: string, args: Record<string, unknown>) =>
    provider
        .tools()
        .find((item) => item.name === name)!
        .run(args, { signal: new AbortController().signal, conversationId: 5 });

describe('Schedule tools', () => {
    it('sets a named timer and says when it ends; lists, changes and cancels it by name', async () => {
        const { t } = await signedIn();
        const provider = new ScheduleProvider(() => t.server.model.schedule);
        const set = await tool(provider, 'set', { kind: 'timer', title: 'Turn off the oven', in: '5m' });
        expect(set.isError).toBeFalsy();
        expect(set.text).toMatch(/^Set: timer "Turn off the oven" for 5 minutes, ending today at \d\d:\d\d\. It rings on Telegram until the user presses Stop \(or Snooze\)\. Id \d+\./);
        expect((await tool(provider, 'list', {})).text).toMatch(/^timer "Turn off the oven" \[id \d+\]: (5:00|4:59) left/);
        expect((await tool(provider, 'change', { schedule: 'oven', pause: true })).text).toMatch(/paused, \d:\d\d left/);
        const [made] = (await t.server.model.schedule.list()).schedules;
        expect(made!.source).toEqual({ kind: 'conversation', id: 5 });
        expect((await tool(provider, 'cancel', { schedule: 'the oven timer' })).text).toBe('Cancelled the timer "Turn off the oven".');
        expect((await tool(provider, 'list', {})).text).toBe('Nothing is scheduled.');
    });

    it('passes the rules’ words back, and asks which when several match', async () => {
        const { t } = await signedIn();
        const provider = new ScheduleProvider(() => t.server.model.schedule);
        expect(await tool(provider, 'set', { kind: 'timer', title: 'x', in: '5m', repeat: 'daily' })).toMatchObject({
            isError: true,
            text: 'Not done: A timer doesn’t repeat: for that, set an alarm or a reminder.'
        });
        expect(await tool(provider, 'set', { kind: 'alarm', title: 'x', time: 'soonish' })).toMatchObject({ isError: true, text: expect.stringMatching(/isn't a time I understand/) });
        await tool(provider, 'set', { kind: 'alarm', title: 'Gym Monday', time: '6am', date: 'tomorrow' });
        await tool(provider, 'set', { kind: 'alarm', title: 'Gym Friday', time: '7am', date: 'tomorrow' });
        expect(await tool(provider, 'cancel', { schedule: 'gym' })).toMatchObject({ isError: true, text: expect.stringMatching(/^Several match/) });
        expect(await tool(provider, 'cancel', { schedule: 'swim' })).toMatchObject({ isError: true, text: expect.stringMatching(/^Nothing scheduled matches "swim"/) });
    });

    it('says what each does to data', () => {
        const provider = new ScheduleProvider(() => {
            throw new Error('unused');
        });
        expect(Object.fromEntries(provider.tools().map((item) => [item.name, item.effect]))).toEqual({ set: 'write', list: 'read', change: 'write', cancel: 'destructive' });
    });
});

describe('Schedule routes', () => {
    it('lists, pauses and resumes a timer, runs one now, and deletes it', async () => {
        const { t, headers } = await signedIn();
        const timer = await t.server.model.schedule.create({ kind: 'timer', title: 'Tea', in: '4m' }, { kind: 'screen' });
        const list = async () => ((await (await fetch(`${t.url}/assistant/schedule`, { headers })).json()) as ScheduleListView).schedules;
        expect((await list()).map((item) => [item.title, item.kind, item.ringing])).toEqual([['Tea', 'timer', null]]);
        const put = (body: unknown) => fetch(`${t.url}/assistant/schedule/${timer._id}`, { method: 'PUT', headers, body: JSON.stringify(body) });
        expect((await put({ pause: true })).status).toBe(200);
        expect((await list())[0]).toMatchObject({ next: null, pausedLeft: expect.any(Number) });
        expect((await put({ resume: true, add: 60_000 })).status).toBe(200);
        expect((await list())[0]!.duration).toBe(300_000);
        // No screen is open, no phone connected, and there is no Telegram in the tests: it goes off, and records that it couldn't be sent.
        expect((await fetch(`${t.url}/assistant/schedule/${timer._id}/run`, { method: 'POST', headers })).status).toBe(200);
        expect((await list())[0]!.last).toMatchObject({ result: 'failed', note: 'No Android phone is connected.' });
        expect((await fetch(`${t.url}/assistant/schedule/${timer._id}`, { method: 'DELETE', headers })).status).toBe(200);
        expect(await list()).toEqual([]);
        const gone = await fetch(`${t.url}/assistant/schedule/${timer._id}`, { method: 'DELETE', headers });
        expect([gone.status, ((await gone.json()) as { key: string }).key]).toEqual([404, 'api.schedule.notFound']);
    });

    it('pauses only a timer', async () => {
        const { t, headers } = await signedIn();
        const alarm = await t.server.model.schedule.create({ kind: 'alarm', title: 'Up', time: '5am' }, { kind: 'screen' });
        const response = await fetch(`${t.url}/assistant/schedule/${alarm._id}`, { method: 'PUT', headers, body: JSON.stringify({ pause: true }) });
        expect([response.status, ((await response.json()) as { key: string }).key]).toEqual([400, 'api.schedule.notTimer']);
        expect((await fetch(`${t.url}/assistant/schedule/${alarm._id}`, { method: 'PUT', headers, body: JSON.stringify({ enabled: false }) })).status).toBe(200);
    });

    it('needs the access token', async () => {
        const { t } = await signedIn();
        expect((await fetch(`${t.url}/assistant/schedule`)).status).toBe(401);
    });
});
