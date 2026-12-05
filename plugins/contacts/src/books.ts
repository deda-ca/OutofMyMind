import { ToolFailure, type PluginLogger, type PluginVault, type ToolNotice } from '@jarvis/plugin';

import { CardDav, type ContactsBackend } from './carddav.ts';
import { contactOf, parseVCard } from './vcard.ts';
import type { BookInfo, CardObject, Contact, ContactEntry, ContactsAccount, ContactsSettings, FoundBook } from './types.ts';

// The accounts' address books and their contacts (docs/contacts.md, Data): each account's server, the address books found
// on it (all, or those chosen), named `<account>/<book>`, and each book's cards kept in memory, read again only when the
// book's change tag moved, and then only the cards whose ETag changed. Nothing is kept on disk.

/** How long the address books found on an account are used before they are looked up again. */
const FOUND_FOR_MS = 60 * 60_000;
/** After a failure, the soonest the address books are looked up again. */
const RETRY_AFTER_MS = 60_000;
/** How long a book's cards are used without asking the server whether they changed. */
const FRESH_FOR_MS = 60_000;

/** One card read, with what Jarvis read of it. */
interface CachedCard {
    object: CardObject;
    contact: Contact;
}

/** A book's cards, as last read. */
interface BookCache {
    ctag: string | undefined;
    cards: Map<string, CachedCard>;
    /** When the server was last asked; 0: never read. */
    checkedAt: number;
    syncing: Promise<void> | null;
    /** Cards that couldn't be read (a broken vCard): counted, not shown. */
    unreadable: number;
    /** Why it couldn't be read last time (said again until it is tried again). */
    error: string | null;
}

/** One account, as it is now, and what was found on it. */
interface AccountState {
    /** The account, as JSON: a different one is a different account. */
    key: string;
    account: ContactsAccount;
    backend: ContactsBackend;
    books: BookInfo[] | null;
    /** Every address book found on it, chosen or not (the Vault's account page offers them). */
    all: FoundBook[] | null;
    /** Chosen address books not found on it. */
    missing: string[];
    error: string | null;
    checkedAt: number;
    finding: Promise<void> | null;
}

/** The accounts, as `ContactsAccounts` gives them. */
export interface AccountSource {
    list(): ContactsAccount[];
}

export interface AddressBooksOptions {
    settings: () => ContactsSettings;
    accounts: AccountSource;
    /** The Vault: its secrets, and whether it is locked (its accounts wait then). */
    vault: PluginVault;
    logger: PluginLogger;
    /** An account's server (tests: a fake one). */
    backend?: (account: ContactsAccount) => ContactsBackend;
    /** The address books found changed: the Tools screen shows them again. */
    changed?: () => void;
}

/** Contacts read from several books, and the books that couldn't be read. */
export interface Read {
    entries: ContactEntry[];
    failures: string[];
}

export class AddressBooks {
    private readonly options: AddressBooksOptions;
    private readonly states = new Map<string, AccountState>();
    private readonly caches = new Map<string, BookCache>();

    constructor(options: AddressBooksOptions) {
        this.options = options;
    }

    /** The accounts as they are now: a changed one starts afresh, a removed one goes (with its books' cards). */
    private reconcile(): AccountState[] {
        const accounts = this.options.accounts.list();
        const ids = new Set(accounts.map((account) => account.id));
        for (const id of this.states.keys()) if (!ids.has(id)) this.drop(id);
        return accounts.map((account) => {
            const key = JSON.stringify(account);
            const state = this.states.get(account.id);
            if (state && state.key === key) return state;
            if (state) this.drop(account.id);
            const backend =
                this.options.backend?.(account) ??
                new CardDav({ id: account.id, url: account.url, user: account.user, signIn: account.signIn, vault: this.options.vault, logger: this.options.logger });
            const fresh: AccountState = { key, account, backend, books: null, all: null, missing: [], error: null, checkedAt: 0, finding: null };
            this.states.set(account.id, fresh);
            return fresh;
        });
    }

    private drop(id: string): void {
        this.states.delete(id);
        for (const key of this.caches.keys()) if (key.startsWith(`${id}\n`)) this.caches.delete(key);
    }

    /** Looks up every account's address books again (on start, a Vault change, Check now). Failures are kept, not thrown. */
    public async refresh(signal: AbortSignal = AbortSignal.timeout(120_000)): Promise<void> {
        await Promise.all(this.reconcile().map((state) => this.find(state, signal, true)));
    }

    /** The accounts' ids. */
    public accountIds(): string[] {
        return this.options.accounts.list().map((account) => account.id);
    }

    /** Every address book found on an account, chosen or not, by name (looked up when not yet); null when it couldn't be. */
    public async available(id: string, signal: AbortSignal): Promise<string[] | null> {
        const state = this.reconcile().find((item) => item.account.id === id);
        if (!state) return null;
        await this.find(state, signal, false);
        return state.all?.map((book) => book.displayName) ?? null;
    }

    /** The address books found so far (the instructions, the notices), without asking any server. */
    public found(): BookInfo[] {
        const states = this.reconcile();
        // An account new to Contacts is looked up now, in the background.
        for (const state of states) if (!state.books && !state.error && !state.finding) this.find(state, AbortSignal.timeout(120_000), false).catch(() => undefined);
        return states.flatMap((state) => state.books ?? []);
    }

    /** Every address book in use, looked up when not yet found (or found long ago). Accounts that fail are in `failures`. */
    public async all(signal: AbortSignal, force = false): Promise<{ books: BookInfo[]; failures: string[] }> {
        const states = this.reconcile();
        await Promise.all(states.map((state) => this.find(state, signal, force)));
        return {
            books: states.flatMap((state) => state.books ?? []),
            failures: states.filter((state) => !state.books && state.error).map((state) => state.error!)
        };
    }

    /** An address book by its name (`gmail/My Contacts`), or by its name alone when only one account has it. */
    public async resolve(name: string, signal: AbortSignal): Promise<BookInfo> {
        const { books, failures } = await this.all(signal);
        const wanted = name.trim().toLowerCase();
        const exact = books.find((book) => book.name.toLowerCase() === wanted);
        if (exact) return exact;
        const byPart = books.filter((book) => book.displayName.toLowerCase() === wanted || book.id.toLowerCase() === wanted || `${book.account}/${book.id}`.toLowerCase() === wanted);
        if (byPart.length === 1) return byPart[0]!;
        if (byPart.length > 1) throw new ToolFailure(`"${name}" is in more than one account: say which (${byPart.map((book) => book.name).join(', ')}).`);
        throw new ToolFailure(`No address book "${name}". The address books are ${books.map((book) => book.name).join(', ') || 'none found'}${failures.length ? `; ${failures.join(' ')}` : ''}.`);
    }

    /** Where new contacts go: `default`, else the first address book that can be written. */
    public async defaultBook(signal: AbortSignal): Promise<BookInfo> {
        const name = this.options.settings().default;
        if (name) return this.resolve(name, signal);
        const { books, failures } = await this.all(signal);
        const first = books.find((book) => !book.readOnly);
        if (first) return first;
        if (failures.length) throw new ToolFailure(failures.join(' '));
        throw new ToolFailure(this.accountIds().length ? 'No address book that can be written was found on the accounts.' : NO_ACCOUNT);
    }

    /** The server a book is on. */
    public backendOf(book: BookInfo): ContactsBackend {
        const state = this.states.get(book.account) ?? this.reconcile().find((item) => item.account.id === book.account);
        if (!state) throw new ToolFailure(`No contacts account "${book.account}".`);
        return state.backend;
    }

    /** The contacts of those books (each read again if it changed); a book that fails is named. */
    public async read(books: BookInfo[], signal: AbortSignal, force = false): Promise<Read> {
        const results = await Promise.allSettled(books.map(async (book) => this.sync(book, signal, force)));
        const entries: ContactEntry[] = [];
        const failures: string[] = [];
        results.forEach((result, index) => {
            const book = books[index]!;
            if (result.status === 'rejected') {
                if (signal.aborted) throw result.reason;
                failures.push(`${book.name} couldn't be read: ${(result.reason as Error).message}`);
                return;
            }
            for (const card of this.cacheOf(book).cards.values()) entries.push({ contact: card.contact, book, id: idOf(book, card.object.url), object: card.object });
        });
        return { entries, failures };
    }

    /** How many contacts a book had when last read, or null when it wasn't yet. */
    public count(book: BookInfo): number | null {
        const cache = this.caches.get(cacheKey(book));
        return cache && cache.checkedAt ? cache.cards.size : null;
    }

    /** A contact by the id the tools gave (`gmail/My Contacts/c1234`), from its book as read now. */
    public async entry(given: string, signal: AbortSignal): Promise<ContactEntry> {
        const id = given.trim();
        const account = id.split('/')[0] ?? '';
        if (!this.accountIds().includes(account))
            throw new ToolFailure(`"${id}" isn't a contact id from contacts__find (they start with the account: ${this.accountIds().join(', ') || 'none set up'}).`);
        const { books } = await this.all(signal);
        const book = books.filter((item) => item.account === account && id.startsWith(`${item.name}/`)).sort((a, b) => b.name.length - a.name.length)[0];
        if (!book) throw new ToolFailure(`"${id}" names no address book of ${account} in use now: look it up again with contacts__find.`);
        const key = id.slice(book.name.length + 1);
        await this.sync(book, signal, false);
        const card = [...this.cacheOf(book).cards.values()].find((item) => cardKey(item.object.url) === key);
        if (!card) throw new ToolFailure(`No contact ${id} on ${book.name} now: it may have been deleted. Look again with contacts__find.`);
        return { contact: card.contact, book, id, object: card.object };
    }

    /** A card as it is on the server now (before a change), or null when it is gone; the cache is updated. */
    public async fresh(entry: ContactEntry, signal: AbortSignal): Promise<CardObject | null> {
        const object = await this.backendOf(entry.book).get(entry.object.url, signal);
        if (object) this.written(entry.book, object);
        else this.forget(entry.book, entry.object.url);
        return object;
    }

    /** A card Jarvis wrote, as it is now. Without its ETag, the book is read again next time. */
    public written(book: BookInfo, object: CardObject): void {
        const cache = this.cacheOf(book);
        const card = this.parse(book, object);
        if (card) cache.cards.set(object.url, card);
        // The book changed: it is listed again at the next read, and a card the server changed on its way in fetched again.
        cache.ctag = undefined;
        if (cache.checkedAt) cache.checkedAt = 1;
    }

    /** A card Jarvis deleted. */
    public forget(book: BookInfo, url: string): void {
        const cache = this.cacheOf(book);
        cache.cards.delete(url);
        cache.ctag = undefined;
    }

    /** The id the tools give a card. */
    public idOf(book: BookInfo, url: string): string {
        return idOf(book, url);
    }

    /** What the Tools screen shows per account: its address books with their counts, or why it fails. */
    public notices(): ToolNotice[] {
        const notice = (key: string, level: ToolNotice['level'], params: ToolNotice['params'] = {}): ToolNotice => ({ key: `plugin.contacts.${key}`, params, level, since: null });
        const states = this.reconcile();
        if (!states.length) return [notice('noAccounts', 'info')];
        const out: ToolNotice[] = [];
        const locked = this.options.vault.locked();
        for (const state of states) {
            const account = state.account.id;
            if (locked) out.push(notice('locked', 'warning', { account }));
            else if (state.error) out.push(notice('accountFailed', 'warning', { account, error: state.error }));
            else if (!state.books) out.push(notice('accountFinding', 'info', { account }));
            else out.push(notice('accountReady', 'info', { account, books: state.books.map((book) => describeBook(book, this.count(book))).join(', ') || '—' }));
            for (const name of state.missing) out.push(notice('bookMissing', 'warning', { account, book: name }));
            for (const book of state.books ?? []) {
                const cache = this.caches.get(cacheKey(book));
                if (cache?.unreadable) out.push(notice('unreadable', 'warning', { book: book.name, count: cache.unreadable }));
            }
        }
        const name = this.options.settings().default;
        if (name && states.every((state) => state.books) && !this.found().some((book) => book.name.toLowerCase() === name.trim().toLowerCase()))
            out.push(notice('defaultMissing', 'warning', { book: name }));
        return out;
    }

    private cacheOf(book: BookInfo): BookCache {
        const key = cacheKey(book);
        let cache = this.caches.get(key);
        if (!cache) {
            cache = { ctag: undefined, cards: new Map(), checkedAt: 0, syncing: null, unreadable: 0, error: null };
            this.caches.set(key, cache);
        }
        return cache;
    }

    /**
     * Brings a book's cards up to date, unless they were read within the minute: its change tag first (nothing more when
     * it didn't move), then its listing, and only the cards new or with another ETag. One at a time per book.
     */
    private async sync(book: BookInfo, signal: AbortSignal, force: boolean): Promise<void> {
        const cache = this.cacheOf(book);
        if (!force && cache.checkedAt && Date.now() - cache.checkedAt < FRESH_FOR_MS) {
            if (cache.error) throw new ToolFailure(cache.error);
            return;
        }
        cache.syncing ??= (async () => {
            try {
                const backend = this.backendOf(book);
                // A server without a change tag (or failing to give it): the listing says what changed.
                const ctag = await backend.ctag(book.url, signal).catch(() => undefined);
                if (ctag !== undefined && ctag === cache.ctag && cache.checkedAt) return;
                const listed = await backend.list(book.url, signal);
                const wanted = listed.filter((ref) => {
                    const held = cache.cards.get(ref.url);
                    return !held || !ref.etag || held.object.etag !== ref.etag;
                });
                const fetched = wanted.length
                    ? await backend.cards(
                          book.url,
                          wanted.map((ref) => ref.url),
                          signal
                      )
                    : [];
                const kept = new Set(listed.map((ref) => ref.url));
                for (const url of cache.cards.keys()) if (!kept.has(url)) cache.cards.delete(url);
                let unreadable = 0;
                for (const object of fetched) {
                    const card = this.parse(book, object);
                    if (card) cache.cards.set(object.url, card);
                    else unreadable++;
                }
                cache.unreadable = unreadable;
                cache.ctag = ctag;
                cache.error = null;
                this.options.logger.debug({ book: book.name, cards: cache.cards.size, fetched: fetched.length }, 'An address book was read.');
            } catch (error) {
                cache.error = error instanceof ToolFailure ? error.message : `${book.name}: ${(error as Error).message}`;
                throw error;
            } finally {
                cache.checkedAt = Date.now();
                cache.syncing = null;
            }
        })();
        const wasNew = !cache.checkedAt;
        await cache.syncing;
        if (wasNew) this.options.changed?.();
    }

    private parse(book: BookInfo, object: CardObject): CachedCard | null {
        try {
            return { object, contact: contactOf(parseVCard(object.vcard)) };
        } catch (error) {
            this.options.logger.debug({ book: book.name, url: object.url, reason: (error as Error).message }, 'A card couldn’t be read.');
            return null;
        }
    }

    /** Looks up an account's address books, unless they were found lately (or failed a moment ago). One lookup at a time. */
    private async find(state: AccountState, signal: AbortSignal, force: boolean): Promise<void> {
        const age = Date.now() - state.checkedAt;
        if (!force && (state.books ? age < FOUND_FOR_MS : state.error && age < RETRY_AFTER_MS)) return;
        state.finding ??= (async () => {
            try {
                const found = await state.backend.books(signal);
                const { books, missing } = choose(state.account, found);
                if (this.states.get(state.account.id) !== state) return;
                state.all = found;
                state.books = books;
                state.missing = missing;
                state.error = null;
                this.options.logger.debug({ account: state.account.id, books: books.map((book) => book.name), missing }, 'Address books found.');
            } catch (error) {
                if (signal.aborted && !(error instanceof ToolFailure)) throw error;
                state.error = error instanceof ToolFailure ? error.message : `${state.account.id}: ${(error as Error).message}`;
                this.options.logger.warn({ account: state.account.id, reason: state.error }, 'The address books couldn’t be found.');
            } finally {
                state.checkedAt = Date.now();
                state.finding = null;
                this.options.changed?.();
            }
        })();
        await state.finding;
    }
}

/** Said when there is no account. */
export const NO_ACCOUNT = 'No contacts account is set up: one is added on System → Vault (with Contacts ticked).';

/** A book as the screens and the model see it: its name, how many contacts, whether it is read-only. */
export function describeBook(book: BookInfo, count: number | null): string {
    return `${book.displayName}${count !== null ? ` (${count} contact${count === 1 ? '' : 's'})` : ''}${book.readOnly ? ' (read-only)' : ''}`;
}

/** The address books of an account in use (all, or those chosen), named; and those chosen but not found. */
export function choose(account: ContactsAccount, found: FoundBook[]): { books: BookInfo[]; missing: string[] } {
    const matches = (book: FoundBook, wanted: string) => {
        const w = wanted.toLowerCase();
        return book.displayName.toLowerCase() === w || book.id.toLowerCase() === w || book.url === wanted;
    };
    let chosen = found;
    const missing: string[] = [];
    if (account.books.length) {
        chosen = [];
        for (const wanted of account.books) {
            const hit = found.find((book) => matches(book, wanted));
            if (hit && !chosen.includes(hit)) chosen.push(hit);
            else if (!hit) missing.push(wanted);
        }
    }
    const seen = new Set<string>();
    const books = chosen.map((book) => {
        let name = `${account.id}/${book.displayName.replace(/\//g, '-')}`;
        // Two of the same name on one account: the second has its id.
        if (seen.has(name.toLowerCase())) name = `${name} (${book.id})`;
        seen.add(name.toLowerCase());
        return { ...book, account: account.id, name };
    });
    return { books, missing };
}

/** A card's key in its book: the last part of its address, without `.vcf`. */
export function cardKey(url: string): string {
    const last = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? url;
    let decoded = last;
    try {
        decoded = decodeURIComponent(last);
    } catch {
        // Kept as it is.
    }
    return decoded.replace(/\.vcf$/i, '');
}

function idOf(book: BookInfo, url: string): string {
    return `${book.name}/${cardKey(url)}`;
}

function cacheKey(book: BookInfo): string {
    return `${book.account}\n${book.url}`;
}
