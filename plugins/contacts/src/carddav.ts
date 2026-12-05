import { addressBookMultiGet, createAccount, propfind, type DAVResponse } from 'tsdav';

import { ToolFailure, type PluginLogger, type VaultSecrets } from '@jarvis/plugin';

import type { CardObject, FoundBook } from './types.ts';

// Address books over CardDAV (RFC 6352), with tsdav's PROPFIND and multiget (docs/contacts.md, CardDAV): finding an
// account's address books from the address given (an address book, its home, a principal, or a server's root), listing a
// book's cards with their ETags, fetching those that changed, and writing with If-Match / If-None-Match, so a contact
// changed elsewhere meanwhile is never overwritten. Signing in is a header on every request to the account's own server:
// Basic with the Vault's password (only for that host), or Bearer with a Google token, asked for again once after a 401.
// A failure says what the server said: its HTTP status and its own message, so a refusal (Google's, for an app password)
// is clear on the Vault's Try it, the Tools screen and to the model. `ContactsBackend` is the seam for a store that isn't CardDAV.

/** How long a server has to answer one request. */
export const TIMEOUT_MS = 30_000;
/** Cards asked for in one multiget. */
const MULTIGET_BATCH = 100;
/** The most of a server's answer quoted in a failure. */
const SAID_MAX = 300;

/** Why an address book couldn't be read or written, in words for the model (and the screens). */
export class ContactsError extends ToolFailure {
    readonly reason: 'auth' | 'unreachable' | 'server' | 'readOnly' | 'changed' | 'exists' | 'notFound';
    /** The HTTP status the server answered, when it did. */
    readonly status: number | null;

    constructor(reason: ContactsError['reason'], message: string, status: number | null = null) {
        super(message);
        this.name = 'ContactsError';
        this.reason = reason;
        this.status = status;
    }
}

/** A card's address and version, as a listing gives them. */
export interface CardRef {
    url: string;
    etag?: string;
}

/** What Contacts needs of one account's server. */
export interface ContactsBackend {
    /** Its address books. */
    books(signal: AbortSignal): Promise<FoundBook[]>;
    /** The cards in an address book: their addresses and ETags, without their text. */
    list(bookUrl: string, signal: AbortSignal): Promise<CardRef[]>;
    /** The cards at those addresses (those gone are left out). */
    cards(bookUrl: string, urls: string[], signal: AbortSignal): Promise<CardObject[]>;
    /** A card as it is now, or null when it is gone. */
    get(url: string, signal: AbortSignal): Promise<CardObject | null>;
    /** An address book's change tag (or sync token), or undefined when the server has none. */
    ctag(bookUrl: string, signal: AbortSignal): Promise<string | undefined>;
    /** Adds a card; fails if one is there already. Its address (the server's, when it moved it) and ETag. */
    create(bookUrl: string, filename: string, vcard: string, signal: AbortSignal): Promise<CardRef>;
    /** Replaces a card, only if it is still as it was read (its ETag). Its new ETag, when the server says. */
    update(object: CardObject, signal: AbortSignal): Promise<CardRef>;
    /** Deletes a card, only if it is still as it was read. */
    remove(object: CardObject, signal: AbortSignal): Promise<void>;
}

/** One account's server. */
export interface CardDavOptions {
    /** The Vault's account id, for messages and the secrets. */
    id: string;
    url: string;
    user: string;
    signIn: 'password' | 'google';
    /** The Vault's secrets: a password only for the account's own server, a Google token. */
    vault: VaultSecrets;
    logger: PluginLogger;
    /** Its own fetch (tests). */
    fetch?: typeof fetch;
}

/** Whether a request that failed with a status throws (a read), or its response is looked at (discovery, a write). */
type Mode = 'strict' | 'lenient';

/** What a run saw: a refusal, and the last answer that wasn't a success (for a failure's words). */
interface Seen {
    unauthorized: { status: number; said: string } | null;
    failure: { status: number; said: string; url: string } | null;
}

const PRIVILEGES_WRITE = ['write', 'writeContent', 'all', 'bind'];

export class CardDav implements ContactsBackend {
    private readonly options: CardDavOptions;
    private readonly fetch: typeof fetch;

    constructor(options: CardDavOptions) {
        this.options = options;
        this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    }

    /**
     * The address books: from the address's own answer (it may be an address book, say its home, or name its
     * principal), then the principal's home, then the server's .well-known address; else the address is taken as a home.
     * When a home lists none but the address is an address book, that one alone.
     */
    public async books(signal: AbortSignal): Promise<FoundBook[]> {
        return this.run(signal, 'lenient', async (fetchImpl, seen) => {
            const url = this.options.url;
            const [self] = (await propfind({
                url,
                props: {
                    'd:resourcetype': {},
                    'd:displayname': {},
                    'cs:getctag': {},
                    'd:sync-token': {},
                    'd:current-user-principal': {},
                    'card:addressbook-home-set': {},
                    'd:current-user-privilege-set': {}
                },
                depth: '0',
                fetch: fetchImpl
            })) as (DAVResponse | undefined)[];
            const here = self?.ok && self.props ? self : null;
            const isBook = here ? isAddressBook(here) : false;
            const principal = hrefOf(here?.props?.currentUserPrincipal, url);
            let home = hrefOf(here?.props?.addressbookHomeSet, url);
            if (!home && principal && principal !== url) home = await this.homeOf(principal, fetchImpl);
            if (!home && !principal && !isBook) home = await this.wellKnownHome(fetchImpl);
            if (home) {
                const found = await this.listHome(home, fetchImpl);
                if (found.length) return found;
            }
            if (isBook) return [describe(url, here!)];
            if (!home) {
                const found = await this.listHome(url, fetchImpl);
                if (found.length) return found;
            }
            const answer = seen.failure ? ` (${seen.failure.url} answered HTTP ${seen.failure.status}${seen.failure.said ? `: “${seen.failure.said}”` : ''})` : '';
            throw new ContactsError('notFound', `${this.options.id}: no address book was found from ${url}${answer}. Check the CardDAV address on System → Vault.`, seen.failure?.status ?? null);
        });
    }

    public async list(bookUrl: string, signal: AbortSignal): Promise<CardRef[]> {
        return this.run(signal, 'strict', async (fetchImpl) => {
            const responses = await propfind({ url: bookUrl, props: { 'd:getetag': {}, 'd:resourcetype': {} }, depth: '1', fetch: fetchImpl });
            const own = pathOf(bookUrl);
            return responses.flatMap((response): CardRef[] => {
                if (!response.href || !response.ok) return [];
                const url = new URL(response.href, withSlash(bookUrl)).href;
                if (pathOf(url) === own || Object.keys(response.props?.resourcetype ?? {}).includes('collection')) return [];
                const etag = textOf(response.props?.getetag);
                return [{ url, ...(etag ? { etag } : {}) }];
            });
        });
    }

    public async cards(bookUrl: string, urls: string[], signal: AbortSignal): Promise<CardObject[]> {
        const out: CardObject[] = [];
        for (let start = 0; start < urls.length; start += MULTIGET_BATCH) {
            const batch = urls.slice(start, start + MULTIGET_BATCH);
            try {
                out.push(...(await this.multiget(bookUrl, batch, signal)));
            } catch (error) {
                // A server without multiget: each card on its own.
                if (!(error instanceof ContactsError) || error.reason !== 'server' || ![400, 403, 405, 501].includes(error.status ?? 0)) throw error;
                for (const url of batch) {
                    const card = await this.get(url, signal);
                    if (card) out.push(card);
                }
            }
        }
        return out;
    }

    public async get(url: string, signal: AbortSignal): Promise<CardObject | null> {
        return this.run(signal, 'lenient', async (fetchImpl) => {
            const response = await fetchImpl(url, { method: 'GET', headers: { Accept: 'text/vcard, text/x-vcard;q=0.9' } });
            if (response.status === 404 || response.status === 410) return null;
            if (!response.ok) throw await this.failed(response, url, 'read the contact');
            const vcard = await response.text();
            const etag = response.headers.get('etag');
            return vcard.includes('BEGIN:VCARD') ? { url, ...(etag ? { etag } : {}), vcard } : null;
        });
    }

    public async ctag(bookUrl: string, signal: AbortSignal): Promise<string | undefined> {
        return this.run(signal, 'strict', async (fetchImpl) => {
            const [response] = await propfind({ url: bookUrl, props: { 'cs:getctag': {}, 'd:sync-token': {} }, depth: '0', fetch: fetchImpl });
            return textOf(response?.props?.getctag) ?? textOf(response?.props?.syncToken);
        });
    }

    public async create(bookUrl: string, filename: string, vcard: string, signal: AbortSignal): Promise<CardRef> {
        return this.run(signal, 'lenient', async (fetchImpl) => {
            const url = new URL(encodeURIComponent(filename), withSlash(bookUrl)).href;
            const response = await fetchImpl(url, { method: 'PUT', body: vcard, headers: { 'Content-Type': 'text/vcard; charset=utf-8', 'If-None-Match': '*' } });
            await this.check(response, url, 'add');
            const location = response.headers.get('location');
            const etag = response.headers.get('etag');
            return { url: location ? new URL(location, url).href : url, ...(etag ? { etag } : {}) };
        });
    }

    public async update(object: CardObject, signal: AbortSignal): Promise<CardRef> {
        return this.run(signal, 'lenient', async (fetchImpl) => {
            // A write without If-Match would overwrite blindly.
            if (!object.etag) throw new ContactsError('changed', `${this.options.id}: the server gave no version (ETag) for this contact, so it can't be changed safely.`);
            const response = await fetchImpl(object.url, { method: 'PUT', body: object.vcard, headers: { 'Content-Type': 'text/vcard; charset=utf-8', 'If-Match': object.etag } });
            await this.check(response, object.url, 'change');
            const etag = response.headers.get('etag');
            return { url: object.url, ...(etag ? { etag } : {}) };
        });
    }

    public async remove(object: CardObject, signal: AbortSignal): Promise<void> {
        await this.run(signal, 'lenient', async (fetchImpl) => {
            const response = await fetchImpl(object.url, { method: 'DELETE', headers: object.etag ? { 'If-Match': object.etag } : {} });
            // Gone already: what was wanted.
            if (response.status !== 404 && response.status !== 410) await this.check(response, object.url, 'delete');
        });
    }

    private async multiget(bookUrl: string, urls: string[], signal: AbortSignal): Promise<CardObject[]> {
        return this.run(signal, 'strict', async (fetchImpl) => {
            const responses = await addressBookMultiGet({
                url: bookUrl,
                props: { 'd:getetag': {}, 'card:address-data': {} },
                objectUrls: urls.map((url) => new URL(url).pathname),
                depth: '1',
                fetch: fetchImpl
            });
            return responses.flatMap((response): CardObject[] => {
                const vcard = textOf(response.props?.addressData);
                if (!response.ok || !response.href || !vcard?.includes('BEGIN:VCARD')) return [];
                const etag = textOf(response.props?.getetag);
                return [{ url: new URL(response.href, withSlash(bookUrl)).href, ...(etag ? { etag } : {}), vcard }];
            });
        });
    }

    /** A principal's address book home, or null. */
    private async homeOf(principal: string, fetchImpl: typeof fetch): Promise<string | null> {
        const [response] = await propfind({ url: principal, props: { 'card:addressbook-home-set': {} }, depth: '0', fetch: fetchImpl });
        return response?.ok ? hrefOf(response.props?.addressbookHomeSet, principal) : null;
    }

    /** The home tsdav finds from the server's root (.well-known/carddav, then the principal), or null. */
    private async wellKnownHome(fetchImpl: typeof fetch): Promise<string | null> {
        try {
            const account = await createAccount({ account: { accountType: 'carddav', serverUrl: this.options.url }, fetch: fetchImpl });
            return account.homeUrl ?? null;
        } catch (error) {
            if (error instanceof ContactsError) throw error;
            this.options.logger.debug({ account: this.options.id, reason: (error as Error).message }, 'No principal found from the server’s root.');
            return null;
        }
    }

    /** The address books in a home. */
    private async listHome(home: string, fetchImpl: typeof fetch): Promise<FoundBook[]> {
        const responses = await propfind({
            url: home,
            props: { 'd:resourcetype': {}, 'd:displayname': {}, 'cs:getctag': {}, 'd:sync-token': {}, 'd:current-user-privilege-set': {} },
            depth: '1',
            fetch: fetchImpl
        });
        return responses.filter((response) => response.ok && response.href && isAddressBook(response)).map((response) => describe(new URL(response.href!, withSlash(home)).href, response));
    }

    private async check(response: Response, url: string, what: 'add' | 'change' | 'delete'): Promise<void> {
        if (response.ok) return;
        const id = this.options.id;
        if (response.status === 412)
            throw what === 'add'
                ? new ContactsError('exists', `${id}: a contact with that address is already in the address book.`, 412)
                : new ContactsError('changed', 'The contact was changed elsewhere since it was read: look it up again first (contacts__get), then retry.', 412);
        throw await this.failed(response, url, `${what} the contact`);
    }

    /** A failed answer as a failure in words: its status and what the server said (`what` it refused, for a write). Logged. */
    private async failed(response: Response, url: string, what: string | null): Promise<ContactsError> {
        const said = await saidBy(response);
        const status = response.status;
        const answer = `HTTP ${status}${said ? `: “${said}”` : ''}`;
        const writing = what !== null && what !== 'read the contact';
        const reason = writing && (status === 403 || status === 405) ? 'readOnly' : 'server';
        const extra = reason === 'readOnly' ? ' That address book may be read-only for Jarvis.' : '';
        this.options.logger.warn({ account: this.options.id, status, url, said }, what ? `The contacts server refused to ${what}.` : 'The contacts server answered with a failure.');
        return new ContactsError(reason, `${this.options.id}: the contacts server ${what ? `refused to ${what} (${answer})` : `answered ${answer}`}.${extra}`, status);
    }

    /** The Authorization header: Basic with the password, or Bearer with a Google token. */
    private async authorization(fresh: boolean): Promise<string> {
        if (this.options.signIn === 'google') return `Bearer ${await this.options.vault.token(this.options.id, 'contacts', fresh ? { fresh: true } : undefined)}`;
        const password = await this.options.vault.password(this.options.id, new URL(this.options.url).hostname);
        return `Basic ${Buffer.from(`${this.options.user}:${password}`).toString('base64')}`;
    }

    /**
     * Runs requests signed in, each with 30 seconds to answer. A 401 is a refusal, with the server's own words; signed in
     * with Google, the whole is tried once more with a fresh token. Failures become `ContactsError`s, logged.
     */
    private async run<T>(signal: AbortSignal, mode: Mode, work: (fetchImpl: typeof fetch, seen: Seen) => Promise<T>): Promise<T> {
        const id = this.options.id;
        const oauth = this.options.signIn === 'google';
        // A password goes only to the account's own server, not to another host a server sends Jarvis on to.
        const own = oauth ? null : new URL(this.options.url).hostname;
        for (let attempt = 0; ; attempt++) {
            const header = await this.authorization(attempt > 0);
            const seen: Seen = { unauthorized: null, failure: null };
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
                    throw new ContactsError('unreachable', `${id}: the contacts server can't be reached (${reason}).`);
                }
                // The well-known address may refuse anyone; discovery goes on from the address given.
                if (url.includes('/.well-known/')) return response;
                if (response.status === 401) {
                    seen.unauthorized = { status: 401, said: await saidBy(response) };
                    throw new ContactsError('auth', this.refused(seen.unauthorized.said), 401);
                }
                if (!response.ok && response.status !== 207) {
                    if (mode === 'strict') throw await this.failed(response, url, null);
                    seen.failure ??= { status: response.status, said: await saidBy(response), url };
                }
                return response;
            }) as typeof fetch;
            try {
                return await work(fetchImpl, seen);
            } catch (error) {
                if (seen.unauthorized && oauth && attempt === 0) continue;
                if (seen.unauthorized) {
                    this.options.logger.warn({ account: id, status: 401, url: this.options.url, said: seen.unauthorized.said }, 'The contacts server refused the sign-in.');
                    throw new ContactsError('auth', this.refused(seen.unauthorized.said), 401);
                }
                if (error instanceof ToolFailure || signal.aborted) throw error;
                this.options.logger.warn({ account: id, reason: (error as Error).message }, 'The contacts server answered unexpectedly.');
                throw new ContactsError('server', `${id}: the contacts server answered unexpectedly (${(error as Error).message}).`);
            }
        }
    }

    /** A 401 in words: what the server said, and what to do about it. */
    private refused(said: string): string {
        const id = this.options.id;
        const quoted = said ? `: “${said}”` : '';
        if (this.options.signIn === 'google') return `${id}: Google refused Jarvis's access (HTTP 401${quoted}). Sign in with Google again on System → Vault, with Contacts ticked.`;
        const google = /(^|\.)googleapis\.com$|(^|\.)google\.com$/.test(new URL(this.options.url).hostname);
        const hint = google
            ? 'Google’s CardDAV may take only Sign in with Google, not an app password: if so, the account needs Sign in with Google (System → Vault, Contacts ticked; accounts.google set up once).'
            : 'Check the user name and password on System → Vault (an app password, for iCloud and Fastmail).';
        return `${id}: the contacts server refused the sign-in (HTTP 401${quoted}). ${hint}`;
    }
}

/** What a server said in a failed answer, short: a JSON error's message, or the text without its markup. Never throws. */
export async function saidBy(response: Response): Promise<string> {
    let text: string;
    try {
        text = (await response.clone().text()).slice(0, 4000);
    } catch {
        return '';
    }
    try {
        const json = JSON.parse(text) as { error?: { message?: unknown } | string; error_description?: unknown; message?: unknown };
        const message = typeof json.error === 'object' ? json.error?.message : (json.error_description ?? json.message ?? json.error);
        if (typeof message === 'string') text = message;
    } catch {
        // Not JSON: text, HTML or XML.
    }
    const plain = text
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim();
    return plain.length > SAID_MAX ? `${plain.slice(0, SAID_MAX - 1)}…` : plain;
}

function withSlash(url: string): string {
    return url.endsWith('/') ? url : `${url}/`;
}

/** An address's path, without a trailing slash, decoded: to compare two ways of writing one address. */
function pathOf(url: string): string {
    const path = new URL(url, 'https://x/').pathname.replace(/\/+$/, '');
    try {
        return decodeURIComponent(path);
    } catch {
        return path;
    }
}

/** A text property's value (a string, a number, or `_text` / `_cdata`). */
function textOf(value: unknown): string | undefined {
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (value && typeof value === 'object') {
        const text = (value as { _cdata?: unknown; _text?: unknown })._cdata ?? (value as { _text?: unknown })._text;
        if (typeof text === 'string' || typeof text === 'number') return String(text);
    }
    return undefined;
}

/** The address in an `href` property (`current-user-principal`, `addressbook-home-set`), made absolute; null when none. */
function hrefOf(value: unknown, base: string): string | null {
    if (!value || typeof value !== 'object') return null;
    const href = (value as { href?: unknown }).href;
    const text = textOf(Array.isArray(href) ? href[0] : href);
    return text?.trim() ? new URL(text.trim(), base).href : null;
}

function isAddressBook(response: DAVResponse): boolean {
    return Object.keys(response.props?.resourcetype ?? {}).includes('addressbook');
}

/** An address book as found: its name, its id, whether Jarvis may write to it. */
function describe(url: string, response: DAVResponse): FoundBook {
    const id = pathOf(url).split('/').filter(Boolean).at(-1) ?? url;
    const name = textOf(response.props?.displayname)?.trim();
    const privileges = privilegesOf(response.props?.currentUserPrivilegeSet);
    const ctag = textOf(response.props?.getctag) ?? textOf(response.props?.syncToken);
    return {
        url: withSlash(url),
        displayName: name || id,
        id,
        readOnly: privileges !== null && !privileges.some((privilege) => PRIVILEGES_WRITE.includes(privilege)),
        ...(ctag ? { ctag } : {})
    };
}

/** The privileges in a `current-user-privilege-set`, or null when the server didn't say. */
function privilegesOf(set: unknown): string[] | null {
    if (!set || typeof set !== 'object') return null;
    const list = (set as { privilege?: unknown }).privilege;
    if (!list) return null;
    return (Array.isArray(list) ? list : [list]).flatMap((item) => (item && typeof item === 'object' ? Object.keys(item).filter((key) => !key.startsWith('_')) : []));
}
