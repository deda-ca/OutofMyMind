import { createAccount, createCalendarObject, fetchHomeUrl, deleteCalendarObject, fetchCalendarObjects, fetchCalendars, isCollectionDirty, type DAVAccount, type DAVCalendar } from 'tsdav';

import { ToolFailure, type ModuleLogger, type VaultSecrets } from '@jarvis/module';

import type { CalendarAuth, CalendarObject } from './types.ts';

// Calendars over CalDAV (RFC 4791), with tsdav (docs/calendar.md): finding an account's calendars, asking one for the
// events of a time range, and writing with If-Match / If-None-Match, so an event changed elsewhere meanwhile is never
// overwritten. Signing in is a header on every request to the account's server: Basic with a password (the Vault's,
// given only for that server, or the config file's), or Bearer with a Google access token, asked for again once after a 401. `CalendarBackend` is the seam for a calendar that isn't CalDAV.

/** How long a server has to answer one request. */
export const TIMEOUT_MS = 30_000;

/** Why a calendar couldn't be read or written, in words for the model. */
export class CalendarError extends ToolFailure {
    readonly reason: 'auth' | 'unreachable' | 'server' | 'readOnly' | 'changed' | 'exists';

    constructor(reason: CalendarError['reason'], message: string) {
        super(message);
        this.name = 'CalendarError';
        this.reason = reason;
    }
}

/** A calendar as the server lists it. */
export interface FoundCalendar {
    url: string;
    displayName: string;
    /** The last part of its address (Google: the calendar's id, before `/events/`). */
    id: string;
    readOnly: boolean;
    ctag?: string;
}

/** What the Calendar needs of one account's server. */
export interface CalendarBackend {
    /** Its calendars that hold events. */
    calendars(signal: AbortSignal): Promise<FoundCalendar[]>;
    /** The event objects of a calendar with an occurrence in [from, to) (the server decides; occurrences are checked after). */
    events(calendarUrl: string, from: Date, to: Date, signal: AbortSignal): Promise<CalendarObject[]>;
    /** The object holding the event with that UID, or null. */
    byUid(calendarUrl: string, uid: string, signal: AbortSignal): Promise<CalendarObject | null>;
    /** The object at that address as it is now, or null when it is gone. */
    get(calendarUrl: string, url: string, signal: AbortSignal): Promise<CalendarObject | null>;
    /** Adds an object; fails if one is there already. Returns its address. */
    create(calendarUrl: string, filename: string, ics: string, signal: AbortSignal): Promise<string>;
    /** Replaces an object, only if it is still as it was read (its ETag). */
    update(object: CalendarObject, signal: AbortSignal): Promise<void>;
    /** Deletes an object, only if it is still as it was read. */
    remove(object: CalendarObject, signal: AbortSignal): Promise<void>;
    /** The calendar's change tag, or undefined when the server has none. */
    ctag(calendarUrl: string, signal: AbortSignal): Promise<string | undefined>;
}

/** One account's server. */
export interface CalDavOptions {
    /** The account's id in the settings, for messages. */
    id: string;
    url: string;
    user?: string;
    auth: CalendarAuth;
    /** The Vault's secrets: a password only for the account's own server, a Google token. */
    vault: VaultSecrets;
    logger: ModuleLogger;
    /** Its own fetch (tests). */
    fetch?: typeof fetch;
}

/** Whether a request that failed with a status throws (a query), or its response is looked at (a write, discovery). */
type Mode = 'strict' | 'lenient';

const XML_PRIVILEGES_WRITE = ['write', 'writeContent', 'all', 'bind'];

export class CalDav implements CalendarBackend {
    private readonly options: CalDavOptions;
    private readonly fetch: typeof fetch;
    /** Where the calendars were found (the calendar home), once. */
    private account: DAVAccount | null = null;

    constructor(options: CalDavOptions) {
        this.options = options;
        this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    }

    public async calendars(signal: AbortSignal): Promise<FoundCalendar[]> {
        return this.run(signal, 'lenient', async (fetchImpl) => {
            const account = await this.home(fetchImpl);
            const found = await fetchCalendars({
                account,
                props: {
                    'd:displayname': {},
                    'cs:getctag': {},
                    'd:resourcetype': {},
                    'c:supported-calendar-component-set': {},
                    'd:current-user-privilege-set': {}
                },
                projectedProps: { currentUserPrivilegeSet: true },
                fetch: fetchImpl
            }).catch((error: unknown) => {
                // Found again next time: the address may have been taken for the home after a passing failure.
                this.account = null;
                throw error;
            });
            return found.filter((calendar) => !calendar.components?.length || calendar.components.includes('VEVENT')).map((calendar) => describe(calendar));
        });
    }

    public async events(calendarUrl: string, from: Date, to: Date, signal: AbortSignal): Promise<CalendarObject[]> {
        return this.run(signal, 'strict', async (fetchImpl) => {
            const objects = await fetchCalendarObjects({
                calendar: { url: calendarUrl },
                timeRange: { start: from.toISOString(), end: to.toISOString() },
                useMultiGet: false,
                urlFilter: isObjectUrl,
                fetch: fetchImpl
            });
            return objects.flatMap(toObject);
        });
    }

    public async byUid(calendarUrl: string, uid: string, signal: AbortSignal): Promise<CalendarObject | null> {
        return this.run(signal, 'strict', async (fetchImpl) => {
            const objects = await fetchCalendarObjects({
                calendar: { url: calendarUrl },
                filters: [
                    {
                        'comp-filter': {
                            _attributes: { name: 'VCALENDAR' },
                            'comp-filter': {
                                _attributes: { name: 'VEVENT' },
                                'prop-filter': { _attributes: { name: 'UID' }, 'text-match': { _attributes: { collation: 'i;octet' }, _text: uid } }
                            }
                        }
                    }
                ],
                useMultiGet: false,
                urlFilter: isObjectUrl,
                fetch: fetchImpl
            });
            return objects.flatMap(toObject)[0] ?? null;
        });
    }

    public async get(calendarUrl: string, url: string, signal: AbortSignal): Promise<CalendarObject | null> {
        return this.run(signal, 'lenient', async (fetchImpl) => {
            try {
                const objects = await fetchCalendarObjects({ calendar: { url: calendarUrl }, objectUrls: [url], urlFilter: isObjectUrl, fetch: fetchImpl });
                return objects.flatMap(toObject)[0] ?? null;
            } catch (error) {
                // A multiget naming an object that is gone answers 404 for it, which tsdav calls an incomplete response.
                if (error instanceof CalendarError) throw error;
                return null;
            }
        });
    }

    public async create(calendarUrl: string, filename: string, ics: string, signal: AbortSignal): Promise<string> {
        return this.run(signal, 'lenient', async (fetchImpl) => {
            const response = await createCalendarObject({ calendar: { url: calendarUrl }, filename, iCalString: ics, fetch: fetchImpl });
            this.check(response, 'add');
            // Where tsdav put it (a filename of safe characters: Jarvis's are `<uuid>@jarvis.ics`).
            return new URL(`./${filename}`, calendarUrl.endsWith('/') ? calendarUrl : `${calendarUrl}/`).href;
        });
    }

    public async update(object: CalendarObject, signal: AbortSignal): Promise<void> {
        await this.run(signal, 'lenient', async (fetchImpl) => {
            const response = await this.put(object, fetchImpl);
            this.check(response, 'change');
        });
    }

    public async remove(object: CalendarObject, signal: AbortSignal): Promise<void> {
        await this.run(signal, 'lenient', async (fetchImpl) => {
            const response = await deleteCalendarObject({ calendarObject: { url: object.url, etag: object.etag }, fetch: fetchImpl });
            // Gone already: what was wanted.
            if (response.status !== 404) this.check(response, 'delete');
        });
    }

    public async ctag(calendarUrl: string, signal: AbortSignal): Promise<string | undefined> {
        return this.run(signal, 'strict', async (fetchImpl) => (await isCollectionDirty({ collection: { url: calendarUrl }, fetch: fetchImpl })).newCtag);
    }

    /**
     * The account's calendar home: found from its address (principal, then home); else, the address being a principal
     * that doesn't say it is one (Google's `…/user/`), the home it points to; else the address itself.
     */
    private async home(fetchImpl: typeof fetch): Promise<DAVAccount> {
        if (this.account) return this.account;
        const serverUrl = this.options.url;
        try {
            this.account = await createAccount({ account: { accountType: 'caldav', serverUrl }, fetch: fetchImpl });
        } catch (error) {
            if (error instanceof CalendarError) throw error;
            const rootUrl = new URL('/', serverUrl).href;
            try {
                const homeUrl = await fetchHomeUrl({ account: { accountType: 'caldav', serverUrl, rootUrl, principalUrl: serverUrl }, fetch: fetchImpl });
                this.options.logger.debug({ account: this.options.id, homeUrl }, 'The address is a principal: its calendar home is used.');
                this.account = { accountType: 'caldav', serverUrl, rootUrl, principalUrl: serverUrl, homeUrl };
            } catch (homeError) {
                if (homeError instanceof CalendarError) throw homeError;
                // The address given is the calendar home (or a calendar) itself.
                this.options.logger.debug({ account: this.options.id, reason: (error as Error).message }, 'No principal found: the address is taken as the calendar home.');
                this.account = { accountType: 'caldav', serverUrl, rootUrl: serverUrl, principalUrl: serverUrl, homeUrl: serverUrl };
            }
        }
        return this.account;
    }

    private async put(object: CalendarObject, fetchImpl: typeof fetch): Promise<Response> {
        // tsdav's update leaves If-Match out when there is no ETag; a write without one would overwrite blindly.
        if (!object.etag) throw new CalendarError('changed', `${this.options.id}: the server gave no version (ETag) for this event, so it can't be changed safely.`);
        return fetchImpl(object.url, { method: 'PUT', body: object.ics, headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'If-Match': object.etag } });
    }

    private check(response: Response, what: 'add' | 'change' | 'delete'): void {
        if (response.ok) return;
        const id = this.options.id;
        if (response.status === 412)
            throw what === 'add'
                ? new CalendarError('exists', `${id}: an event with that id is already in the calendar.`)
                : new CalendarError('changed', 'The event was changed elsewhere since it was read: look again first (calendar__agenda or calendar__find), then retry.');
        if (response.status === 403 || response.status === 405) throw new CalendarError('readOnly', 'That calendar is read-only: Jarvis can read it but not change it.');
        throw new CalendarError('server', `${id}: the calendar server refused to ${what} the event (HTTP ${response.status}).`);
    }

    /** The Authorization header: Basic with the password, or Bearer with a Google token. */
    private async authorization(fresh: boolean): Promise<string> {
        const auth = this.options.auth;
        const basic = (password: string) => `Basic ${Buffer.from(`${this.options.user ?? ''}:${password}`).toString('base64')}`;
        const token = fresh ? { fresh: true } : undefined;
        if ('password' in auth) return basic(auth.password);
        if ('account' in auth) return `Bearer ${await this.options.vault.token(auth.account, 'calendar', token)}`;
        if (auth.vault === 'google') return `Bearer ${await this.options.vault.token(this.options.id, 'calendar', token)}`;
        return basic(await this.options.vault.password(this.options.id, new URL(this.options.url).hostname));
    }

    /**
     * Runs requests signed in, each with 30 seconds to answer. A 401 is a refusal; with a connected account, the whole
     * is tried once more with a fresh token. Failures become `CalendarError`s, in words for the model.
     */
    private async run<T>(signal: AbortSignal, mode: Mode, work: (fetchImpl: typeof fetch) => Promise<T>): Promise<T> {
        const id = this.options.id;
        const auth = this.options.auth;
        const oauth = 'account' in auth || ('vault' in auth && auth.vault === 'google');
        // A password of the Vault goes only to the account's own server, not to another host a server sends Jarvis on to.
        const own = 'vault' in auth && auth.vault === 'password' ? new URL(this.options.url).hostname : null;
        for (let attempt = 0; ; attempt++) {
            const header = await this.authorization(attempt > 0);
            const seen = { unauthorized: false };
            const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
                const url = String(input instanceof Request ? input.url : input);
                const headers = new Headers(init.headers);
                if (!own || new URL(url).hostname === own) headers.set('Authorization', header);
                let response: Response;
                try {
                    response = await this.fetch(url, { ...init, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
                } catch (error) {
                    if (signal.aborted) throw error;
                    const reason =
                        (error as Error).name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS / 1000} seconds` : ((error as Error & { cause?: Error }).cause?.message ?? (error as Error).message);
                    throw new CalendarError('unreachable', `${id}: the calendar server can't be reached (${reason}).`);
                }
                // The well-known address may refuse anyone; discovery goes on from the address given.
                if (url.includes('/.well-known/')) return response;
                if (response.status === 401) {
                    seen.unauthorized = true;
                    throw new CalendarError('auth', refused(id, auth));
                }
                if (mode === 'strict' && !response.ok && response.status !== 207) {
                    if (response.status === 403) throw new CalendarError('readOnly', `${id}: the calendar server refused to let Jarvis read that calendar (HTTP 403).`);
                    throw new CalendarError('server', `${id}: the calendar server answered HTTP ${response.status}.`);
                }
                return response;
            }) as typeof fetch;
            try {
                return await work(fetchImpl);
            } catch (error) {
                if (seen.unauthorized && oauth && attempt === 0) continue;
                if (seen.unauthorized) throw new CalendarError('auth', refused(id, auth));
                if (error instanceof ToolFailure || signal.aborted) throw error;
                this.options.logger.debug({ account: id, reason: (error as Error).message }, 'The calendar server answered unexpectedly.');
                throw new CalendarError('server', `${id}: the calendar server answered unexpectedly (${(error as Error).message}).`);
            }
        }
    }
}

function refused(id: string, auth: CalendarAuth): string {
    if ('account' in auth || ('vault' in auth && auth.vault === 'google')) return `${id}: Google refused Jarvis's access. Sign in with Google again on System → Vault, with Calendar ticked.`;
    if ('vault' in auth) return `${id}: the calendar server refused the user name or password: check it on System → Vault (an app password, for Gmail, iCloud and Fastmail).`;
    return `${id}: the calendar server refused the user name or password (an app password, for iCloud and Fastmail).`;
}

/** An event object's address (not a collection's). */
function isObjectUrl(url: string): boolean {
    return !url.endsWith('/');
}

function toObject(object: { url: string; etag?: string; data?: unknown }): CalendarObject[] {
    return typeof object.data === 'string' && object.data.includes('BEGIN:VCALENDAR') ? [{ url: object.url, ...(object.etag ? { etag: object.etag } : {}), ics: object.data }] : [];
}

/** A calendar as found: its name, its id, whether Jarvis may write to it. */
function describe(calendar: DAVCalendar): FoundCalendar {
    const parts = new URL(calendar.url).pathname.split('/').filter(Boolean).map(decodeURIComponent);
    // Google's: /caldav/v2/<calendar id>/events/.
    const id = (parts.at(-1) === 'events' && parts.length > 1 ? parts.at(-2) : parts.at(-1)) ?? calendar.url;
    const privileges = privilegesOf(calendar.projectedProps?.currentUserPrivilegeSet);
    const displayName = typeof calendar.displayName === 'string' && calendar.displayName.trim() ? calendar.displayName.trim() : id;
    return {
        url: calendar.url,
        displayName,
        id,
        readOnly: privileges !== null && !privileges.some((name) => XML_PRIVILEGES_WRITE.includes(name)),
        ...(calendar.ctag ? { ctag: calendar.ctag } : {})
    };
}

/** The privileges in a `current-user-privilege-set`, or null when the server didn't say. */
function privilegesOf(set: unknown): string[] | null {
    if (!set || typeof set !== 'object') return null;
    const list = (set as { privilege?: unknown }).privilege;
    if (!list) return null;
    return (Array.isArray(list) ? list : [list]).flatMap((item) => (item && typeof item === 'object' ? Object.keys(item).filter((key) => !key.startsWith('_')) : []));
}
