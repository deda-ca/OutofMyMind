import { occurrences } from '../src/events.ts';

// A CalDAV server in memory, as a fetch (no network): a principal, a calendar home, calendars with their privileges and
// change tags, time-range and UID queries, multiget, and writes with ETags (If-Match, If-None-Match). Enough of RFC 4791
// for tsdav and the Calendar, and strict where it matters: a stale ETag is a 412, a read-only calendar a 403.

export interface FakeCalendar {
    /** Its path under the home: `home` → /calendars/me/home/. */
    path: string;
    name: string;
    readOnly?: boolean;
    /** What it holds: VEVENT by default. */
    components?: string[];
}

export interface FakeRequest {
    method: string;
    path: string;
    headers: Headers;
    body: string;
}

export interface FakeOptions {
    calendars: FakeCalendar[];
    /** The Authorization headers it takes. */
    accept: (authorization: string) => boolean;
    origin?: string;
    /**
     * As Google's older CalDAV address: the principal doesn't say it is one (`current-user-principal` is a 404), and
     * listed (depth 1) it has a child whose properties are a 404, which tsdav refuses as a calendar home.
     */
    googleLike?: boolean;
}

const HOME = '/calendars/me/';
const PRINCIPAL = '/principals/me/';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescape = (text: string) =>
    text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&');
const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/"';

function multistatus(responses: string[]): Response {
    return new Response(`<?xml version="1.0" encoding="utf-8"?><d:multistatus ${NS}>${responses.join('')}</d:multistatus>`, {
        status: 207,
        headers: { 'Content-Type': 'application/xml; charset=utf-8' }
    });
}

const missing = (href: string, props: string) =>
    `<d:response><d:href>${escape(href)}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`;

const ok = (href: string, props: string) => `<d:response><d:href>${escape(href)}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

function icalTime(text: string): Date {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(text)!;
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])));
}

export function fakeCalDav(options: FakeOptions) {
    const origin = options.origin ?? 'https://dav.example.com';
    const objects = new Map<string, { etag: string; ics: string }>();
    const ctags = new Map<string, number>(options.calendars.map((calendar) => [calendar.path, 1]));
    const requests: FakeRequest[] = [];
    let version = 0;
    /** Fails the next requests with this status (a server having a bad moment), or throws (unreachable). */
    const trouble: { status?: number; unreachable?: boolean; times: number } = { times: 0 };

    const calendarOf = (path: string) => options.calendars.find((calendar) => path.startsWith(`${HOME}${calendar.path}/`));
    const inCalendar = (calendar: FakeCalendar) => [...objects].filter(([path]) => path.startsWith(`${HOME}${calendar.path}/`) && path !== `${HOME}${calendar.path}/`);

    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
        const url = new URL(String(input));
        const headers = new Headers(init.headers);
        const body = typeof init.body === 'string' ? init.body : '';
        const method = (init.method ?? 'GET').toUpperCase();
        const path = decodeURIComponent(url.pathname);
        requests.push({ method, path, headers, body });
        if (trouble.times > 0) {
            trouble.times--;
            if (trouble.unreachable) throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
            return new Response('', { status: trouble.status });
        }
        if (path.startsWith('/.well-known/')) return new Response('', { status: 404 });
        if (!options.accept(headers.get('authorization') ?? '')) return new Response('Unauthorized', { status: 401 });
        const calendar = calendarOf(path);

        if (method === 'PROPFIND') {
            const depth = headers.get('depth');
            if (options.googleLike && body.includes('current-user-principal')) return multistatus([missing(path, '<d:current-user-principal/>')]);
            if (options.googleLike && path === PRINCIPAL && depth === '1')
                return multistatus([ok(PRINCIPAL, '<d:resourcetype><d:collection/><d:principal/></d:resourcetype>'), missing(`${PRINCIPAL}calendar-proxy-read/`, '<d:resourcetype/>')]);
            if (body.includes('current-user-principal')) return multistatus([ok(path, `<d:current-user-principal><d:href>${PRINCIPAL}</d:href></d:current-user-principal>`)]);
            if (body.includes('calendar-home-set')) return multistatus([ok(path, `<c:calendar-home-set><d:href>${HOME}</d:href></c:calendar-home-set>`)]);
            if (path === HOME && depth === '1') {
                return multistatus([
                    ok(HOME, '<d:resourcetype><d:collection/></d:resourcetype>'),
                    ...options.calendars.map((item) =>
                        ok(
                            `${HOME}${item.path}/`,
                            `<d:displayname>${escape(item.name)}</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
                                `<c:supported-calendar-component-set>${(item.components ?? ['VEVENT']).map((name) => `<c:comp name="${name}"/>`).join('')}</c:supported-calendar-component-set>` +
                                `<cs:getctag>ctag-${ctags.get(item.path)}</cs:getctag>` +
                                `<d:current-user-privilege-set><d:privilege><d:read/></d:privilege>${item.readOnly ? '' : '<d:privilege><d:write/></d:privilege>'}</d:current-user-privilege-set>`
                        )
                    )
                ]);
            }
            if (calendar && body.includes('supported-report-set'))
                return multistatus([ok(path, '<d:supported-report-set><d:supported-report><d:report><c:calendar-query/></d:report></d:supported-report></d:supported-report-set>')]);
            if (calendar && body.includes('getctag')) return multistatus([ok(path, `<cs:getctag>ctag-${ctags.get(calendar.path)}</cs:getctag>`)]);
            return new Response('', { status: 404 });
        }

        if (method === 'REPORT') {
            if (!calendar) return new Response('', { status: 404 });
            const data = (href: string, item: { etag: string; ics: string }) => ok(href, `<d:getetag>${escape(item.etag)}</d:getetag><c:calendar-data>${escape(item.ics)}</c:calendar-data>`);
            if (body.includes('calendar-multiget')) {
                const hrefs = [...body.matchAll(/<d:href>([^<]*)<\/d:href>/g)].map((m) => decodeURIComponent(unescape(m[1]!)));
                return multistatus(
                    hrefs.map((href) => {
                        const item = objects.get(href);
                        return item ? data(href, item) : `<d:response><d:href>${escape(href)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
                    })
                );
            }
            let list = inCalendar(calendar);
            const uid = /<c:text-match[^>]*>([^<]*)<\/c:text-match>/.exec(body);
            if (uid) list = list.filter(([, item]) => item.ics.includes(`UID:${unescape(uid[1]!)}`));
            const range = /<c:time-range start="([^"]+)" end="([^"]+)"/.exec(body);
            if (range) list = list.filter(([, item]) => occurrences(item.ics, icalTime(range[1]!), icalTime(range[2]!)).length > 0);
            return multistatus(list.map(([href, item]) => data(href, item)));
        }

        if (method === 'PUT') {
            if (!calendar) return new Response('', { status: 409 });
            if (calendar.readOnly) return new Response('', { status: 403 });
            const existing = objects.get(path);
            if (headers.get('if-none-match') === '*' && existing) return new Response('', { status: 412 });
            const ifMatch = headers.get('if-match');
            if (ifMatch && existing?.etag !== ifMatch) return new Response('', { status: 412 });
            const etag = `"e${++version}"`;
            objects.set(path, { etag, ics: body });
            ctags.set(calendar.path, (ctags.get(calendar.path) ?? 0) + 1);
            return new Response(null, { status: existing ? 204 : 201, headers: { ETag: etag } });
        }

        if (method === 'DELETE') {
            if (!calendar) return new Response('', { status: 404 });
            if (calendar.readOnly) return new Response('', { status: 403 });
            const existing = objects.get(path);
            if (!existing) return new Response('', { status: 404 });
            const ifMatch = headers.get('if-match');
            if (ifMatch && existing.etag !== ifMatch) return new Response('', { status: 412 });
            objects.delete(path);
            ctags.set(calendar.path, (ctags.get(calendar.path) ?? 0) + 1);
            return new Response(null, { status: 204 });
        }
        return new Response('', { status: 405 });
    }) as typeof fetch;

    return {
        fetch: fetchImpl,
        url: `${origin}/`,
        /** The principal's own address (`googleLike`: what Google calls `…/user/`). */
        principalUrl: `${origin}${PRINCIPAL}`,
        objects,
        requests,
        trouble,
        /** Puts an event on a calendar, as another app would. */
        put(calendarPath: string, name: string, ics: string): string {
            const href = `${HOME}${calendarPath}/${name}`;
            objects.set(href, { etag: `"e${++version}"`, ics });
            ctags.set(calendarPath, (ctags.get(calendarPath) ?? 0) + 1);
            return href;
        },
        /** Changes an event behind Jarvis's back (its ETag changes). */
        touch(href: string): void {
            const item = objects.get(href)!;
            objects.set(href, { etag: `"e${++version}"`, ics: item.ics });
            const calendar = calendarOf(href);
            if (calendar) ctags.set(calendar.path, (ctags.get(calendar.path) ?? 0) + 1);
        }
    };
}
