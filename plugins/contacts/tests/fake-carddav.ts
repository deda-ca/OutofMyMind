// A CardDAV server in memory, as a fetch (no network): a principal, an address book home, address books with their
// privileges and change tags, listings with ETags, multiget, GET, and writes with ETags (If-Match, If-None-Match). Enough
// of RFC 6352 for tsdav and Contacts, and strict where it matters: a stale ETag is a 412, a read-only book a 403. A refused
// sign-in answers as Google's API does: a 401 with a JSON error.

export interface FakeBook {
    /** Its path under the home: `default` → /addressbooks/me/default/. */
    path: string;
    name: string;
    readOnly?: boolean;
}

export interface FakeRequest {
    method: string;
    path: string;
    headers: Headers;
    body: string;
}

export interface FakeOptions {
    books: FakeBook[];
    /** The Authorization headers it takes. */
    accept: (authorization: string) => boolean;
    origin?: string;
    /** Multiget answers 501 (a server without it). */
    noMultiget?: boolean;
}

const HOME = '/addressbooks/me/';
const PRINCIPAL = '/principals/me/';
const NS = 'xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/"';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescape = (text: string) =>
    text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&');

function multistatus(responses: string[]): Response {
    return new Response(`<?xml version="1.0" encoding="utf-8"?><d:multistatus ${NS}>${responses.join('')}</d:multistatus>`, {
        status: 207,
        headers: { 'Content-Type': 'application/xml; charset=utf-8' }
    });
}

const ok = (href: string, props: string) => `<d:response><d:href>${escape(href)}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

/** Google's answer to a refused sign-in. */
export const GOOGLE_401 = JSON.stringify({
    error: { code: 401, message: 'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.', status: 'UNAUTHENTICATED' }
});

export function fakeCardDav(options: FakeOptions) {
    const origin = options.origin ?? 'https://dav.example.com';
    const cards = new Map<string, { etag: string; vcard: string }>();
    const ctags = new Map<string, number>(options.books.map((book) => [book.path, 1]));
    const requests: FakeRequest[] = [];
    let version = 0;

    const bookAt = (path: string) => options.books.find((book) => path === `${HOME}${book.path}/` || path === `${HOME}${book.path}`);
    const bookOf = (path: string) => options.books.find((book) => path.startsWith(`${HOME}${book.path}/`) && path !== `${HOME}${book.path}/`);
    const bookProps = (book: FakeBook) =>
        `<d:displayname>${escape(book.name)}</d:displayname><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><cs:getctag>ctag-${ctags.get(book.path)}</cs:getctag>` +
        `<d:current-user-privilege-set><d:privilege><d:read/></d:privilege>${book.readOnly ? '' : '<d:privilege><d:write/></d:privilege>'}</d:current-user-privilege-set>`;
    const bump = (book: FakeBook) => ctags.set(book.path, (ctags.get(book.path) ?? 0) + 1);

    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
        const url = new URL(String(input));
        const headers = new Headers(init.headers);
        const body = typeof init.body === 'string' ? init.body : '';
        const method = (init.method ?? 'GET').toUpperCase();
        const path = decodeURIComponent(url.pathname);
        requests.push({ method, path, headers, body });
        if (path.startsWith('/.well-known/')) return new Response('', { status: 404 });
        if (!options.accept(headers.get('authorization') ?? '')) return new Response(GOOGLE_401, { status: 401, headers: { 'Content-Type': 'application/json' } });

        if (method === 'PROPFIND') {
            const depth = headers.get('depth');
            const book = bookAt(path);
            if (depth === '0') {
                const props: string[] = [];
                if (body.includes('current-user-principal')) props.push(`<d:current-user-principal><d:href>${PRINCIPAL}</d:href></d:current-user-principal>`);
                if (body.includes('addressbook-home-set') && path === PRINCIPAL) props.push(`<card:addressbook-home-set><d:href>${HOME}</d:href></card:addressbook-home-set>`);
                if (book) props.push(body.includes('displayname') ? bookProps(book) : `<cs:getctag>ctag-${ctags.get(book.path)}</cs:getctag>`);
                else if (path === HOME || path === PRINCIPAL || path === '/') props.push('<d:resourcetype><d:collection/></d:resourcetype>');
                else return new Response('Not Found', { status: 404 });
                return multistatus([ok(path, props.join(''))]);
            }
            if (path === HOME) return multistatus([ok(HOME, '<d:resourcetype><d:collection/></d:resourcetype>'), ...options.books.map((item) => ok(`${HOME}${item.path}/`, bookProps(item)))]);
            if (book) {
                const own = `${HOME}${book.path}/`;
                return multistatus([
                    ok(own, '<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>'),
                    ...[...cards].filter(([href]) => href.startsWith(own)).map(([href, item]) => ok(href, `<d:getetag>${escape(item.etag)}</d:getetag><d:resourcetype/>`))
                ]);
            }
            return new Response('', { status: 404 });
        }

        if (method === 'REPORT') {
            if (!bookAt(path)) return new Response('', { status: 404 });
            if (options.noMultiget) return new Response('Not Implemented', { status: 501 });
            const hrefs = [...body.matchAll(/<d:href>([^<]*)<\/d:href>/g)].map((m) => decodeURIComponent(unescape(m[1]!)));
            return multistatus(
                hrefs.map((href) => {
                    const item = cards.get(href);
                    return item
                        ? ok(href, `<d:getetag>${escape(item.etag)}</d:getetag><card:address-data>${escape(item.vcard)}</card:address-data>`)
                        : `<d:response><d:href>${escape(href)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
                })
            );
        }

        if (method === 'GET') {
            const item = cards.get(path);
            return item ? new Response(item.vcard, { status: 200, headers: { 'Content-Type': 'text/vcard', ETag: item.etag } }) : new Response('', { status: 404 });
        }

        if (method === 'PUT') {
            const book = bookOf(path);
            if (!book) return new Response('', { status: 409 });
            if (book.readOnly) return new Response('You may not change this address book.', { status: 403 });
            const existing = cards.get(path);
            if (headers.get('if-none-match') === '*' && existing) return new Response('', { status: 412 });
            const ifMatch = headers.get('if-match');
            if (ifMatch && existing?.etag !== ifMatch) return new Response('', { status: 412 });
            const etag = `"e${++version}"`;
            cards.set(path, { etag, vcard: body });
            bump(book);
            return new Response(null, { status: existing ? 204 : 201, headers: { ETag: etag } });
        }

        if (method === 'DELETE') {
            const book = bookOf(path);
            if (!book) return new Response('', { status: 404 });
            if (book.readOnly) return new Response('', { status: 403 });
            const existing = cards.get(path);
            if (!existing) return new Response('', { status: 404 });
            const ifMatch = headers.get('if-match');
            if (ifMatch && existing.etag !== ifMatch) return new Response('', { status: 412 });
            cards.delete(path);
            bump(book);
            return new Response(null, { status: 204 });
        }
        return new Response('', { status: 405 });
    }) as typeof fetch;

    return {
        fetch: fetchImpl,
        url: `${origin}/`,
        /** An address book's own address (Google's `…/lists/default/` is given so). */
        bookUrl: (path: string) => `${origin}${HOME}${path}/`,
        cards,
        requests,
        /** Puts a card in a book, as another app would. */
        put(bookPath: string, name: string, vcard: string): string {
            const href = `${HOME}${bookPath}/${name}`;
            cards.set(href, { etag: `"e${++version}"`, vcard });
            bump(options.books.find((book) => book.path === bookPath)!);
            return href;
        },
        /** Changes a card behind Jarvis's back (its ETag changes). */
        touch(href: string, vcard?: string): void {
            const item = cards.get(href)!;
            cards.set(href, { etag: `"e${++version}"`, vcard: vcard ?? item.vcard });
            const book = bookOf(href);
            if (book) bump(book);
        }
    };
}

/** A vCard 3.0 as Google writes them: a group label, a photo, fields Jarvis doesn't read. */
export function card(uid: string, name: string, lines: string[] = []): string {
    const [given = '', family = ''] = name.split(' ');
    return ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, `FN:${name}`, `N:${family};${given};;;`, ...lines, 'END:VCARD', ''].join('\r\n');
}
