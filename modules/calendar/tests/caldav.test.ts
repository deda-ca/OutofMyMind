process.env.TZ = 'America/Toronto';

import { describe, expect, it } from 'vitest';

import { VaultFailure, type VaultSecrets } from '@jarvis/module';

import { CalDav, CalendarError } from '../src/caldav.ts';
import { changeEvent, newEvent } from '../src/events.ts';
import { fakeCalDav } from './fake-caldav.ts';
import { quietLogger } from './helpers.ts';

// CalDAV with tsdav (docs/calendar.md), against a fake server: finding the calendars that hold events (and which can be
// written), writes that never overwrite a change made elsewhere (v1's test, ported), and signing in with a password or a
// connected account's token, asked for again once after a 401.

const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const noVault: VaultSecrets = { password: async () => '', token: async () => '' };
/** A Vault that gives one password. */
const withPassword = (password: string): VaultSecrets => ({ password: async () => password, token: async () => '' });
const signal = () => new AbortController().signal;

function passwordServer() {
    const fake = fakeCalDav({
        calendars: [
            { path: 'home', name: 'Home' },
            { path: 'family', name: 'Family', readOnly: true },
            { path: 'tasks', name: 'Tasks', components: ['VTODO'] }
        ],
        accept: (header) => header === basic('me@icloud.com', 'pw')
    });
    const dav = (password = 'pw') => new CalDav({ id: 'icloud', url: fake.url, user: 'me@icloud.com', signIn: 'password', vault: withPassword(password), logger: quietLogger(), fetch: fake.fetch });
    return { fake, dav };
}

describe('CalDAV', () => {
    it('finds the calendars that hold events, and which are read-only', async () => {
        const { dav } = passwordServer();
        const found = await dav().calendars(signal());
        expect(found).toEqual([
            { url: 'https://dav.example.com/calendars/me/home/', displayName: 'Home', id: 'home', readOnly: false, ctag: 'ctag-1' },
            { url: 'https://dav.example.com/calendars/me/family/', displayName: 'Family', id: 'family', readOnly: true, ctag: 'ctag-1' }
        ]);
    });

    it('follows a principal that doesn’t say it is one to its calendar home (Google’s …/user/ address)', async () => {
        const fake = fakeCalDav({ calendars: [{ path: 'events', name: 'me@gmail.com' }], accept: (header) => header === basic('me@gmail.com', 'pw'), googleLike: true });
        const dav = new CalDav({ id: 'google', url: fake.principalUrl, user: 'me@gmail.com', signIn: 'password', vault: withPassword('pw'), logger: quietLogger(), fetch: fake.fetch });
        expect((await dav.calendars(signal())).map((calendar) => calendar.url)).toEqual(['https://dav.example.com/calendars/me/events/']);
        // Asked for its calendar home, not listed as if it were one (which failed: "Calendar discovery failed: 404 Not Found").
        expect(fake.requests.some((request) => request.path === '/principals/me/' && request.body.includes('calendar-home-set'))).toBe(true);
        expect(fake.requests.some((request) => request.path === '/principals/me/' && request.headers.get('depth') === '1')).toBe(false);
    });

    it('writes without overwriting edits made elsewhere, reads back by time range and by UID, deletes', async () => {
        const { fake, dav: make } = passwordServer();
        const dav = make();
        const home = 'https://dav.example.com/calendars/me/home/';
        const event = newEvent({ summary: 'Dentist', start: new Date('2026-11-12T20:00:00Z'), end: new Date('2026-11-12T21:00:00Z') });
        const url = await dav.create(home, `${event.uid}.ics`, event.ics, signal());
        expect(fake.requests.at(-1)!.headers.get('if-none-match')).toBe('*');
        // Already there: no silent overwrite.
        await expect(dav.create(home, `${event.uid}.ics`, event.ics, signal())).rejects.toThrow(/already in the calendar/);
        const [read] = await dav.events(home, new Date('2026-11-12T00:00:00Z'), new Date('2026-11-13T00:00:00Z'), signal());
        expect(read).toMatchObject({ url, etag: '"e1"' });
        expect(fake.requests.at(-1)!.body).toMatch(/time-range start="20261112T000000Z" end="20261113T000000Z"/);
        expect(await dav.events(home, new Date('2026-11-13T00:00:00Z'), new Date('2026-11-14T00:00:00Z'), signal())).toEqual([]);
        // Changed elsewhere since it was read: 412, in words.
        fake.touch(new URL(url).pathname);
        const stale = { ...read!, ics: changeEvent(read!.ics, { summary: 'Dentist (moved)' }) };
        const failure = await dav.update(stale, signal()).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(CalendarError);
        expect((failure as CalendarError).message).toMatch(/changed elsewhere since it was read: look again first/);
        const fresh = (await dav.byUid(home, event.uid, signal()))!;
        expect(fresh.etag).toBe('"e2"');
        await dav.update({ ...fresh, ics: changeEvent(fresh.ics, { summary: 'Dentist (moved)' }) }, signal());
        expect(fake.requests.at(-1)!.headers.get('if-match')).toBe('"e2"');
        const now = (await dav.get(home, url, signal()))!;
        expect(now.ics).toMatch(/SUMMARY:Dentist \(moved\)/);
        expect(await dav.ctag(home, signal())).toBe('ctag-4');
        await dav.remove(now, signal());
        expect(fake.objects.size).toBe(0);
        expect(await dav.get(home, url, signal())).toBeNull();
        // Deleting what is gone already is done.
        await dav.remove(now, signal());
    });

    it('says a read-only calendar is read-only, a refused password, and a server out of reach', async () => {
        const { fake, dav } = passwordServer();
        const event = newEvent({ summary: 'x', start: new Date(), end: new Date(Date.now() + 3_600_000) });
        await expect(dav().create('https://dav.example.com/calendars/me/family/', 'x.ics', event.ics, signal())).rejects.toThrow(/read-only/);
        await expect(dav('wrong').calendars(signal())).rejects.toThrow(/icloud: the calendar server refused the user name or password/);
        fake.trouble.unreachable = true;
        fake.trouble.times = 100;
        await expect(dav().calendars(signal())).rejects.toThrow(/icloud: the calendar server can't be reached \(connect ECONNREFUSED\)/);
    });

    it('signs in with a Google token, fetched again once after a 401', async () => {
        let current = 'old';
        const asked: { fresh: boolean }[] = [];
        const vault: VaultSecrets = {
            password: async () => '',
            token: async (_id, scope, options) => {
                expect(scope).toBe('calendar');
                asked.push({ fresh: options?.fresh === true });
                if (options?.fresh) current = 'new';
                return current;
            }
        };
        const fake = fakeCalDav({ calendars: [{ path: 'me', name: 'Me' }], accept: (header) => header === 'Bearer new' });
        const dav = new CalDav({ id: 'google', url: fake.url, signIn: 'google', vault, logger: quietLogger(), fetch: fake.fetch });
        expect((await dav.calendars(signal())).map((calendar) => calendar.displayName)).toEqual(['Me']);
        expect(asked).toEqual([{ fresh: false }, { fresh: true }]);
        // Refused again with the fresh one: it needs signing in again.
        current = 'revoked';
        const refusing = new CalDav({
            id: 'google',
            url: fake.url,
            signIn: 'google',
            vault: { ...vault, token: async () => 'revoked' },
            logger: quietLogger(),
            fetch: fake.fetch
        });
        await expect(refusing.calendars(signal())).rejects.toThrow(/google: Google refused Jarvis's access. Sign in with Google again on System → Vault/);
        // The host's own failure (no such account) passes through in its words.
        const missing = new CalDav({
            id: 'google',
            url: fake.url,
            signIn: 'google',
            vault: {
                ...vault,
                token: async () => {
                    throw new VaultFailure('notFound', 'No connected account "nobody".');
                }
            },
            logger: quietLogger(),
            fetch: fake.fetch
        });
        await expect(missing.calendars(signal())).rejects.toThrow('No connected account "nobody".');
    });
});
