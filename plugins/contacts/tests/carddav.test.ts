import { describe, expect, it } from 'vitest';

import type { VaultSecrets } from '@jarvis/plugin';

import { CardDav, ContactsError, saidBy } from '../src/carddav.ts';
import { tryContacts } from '../src/try.ts';
import { card, fakeCardDav } from './fake-carddav.ts';
import { quietLogger } from './helpers.ts';

// CardDAV with tsdav (docs/contacts.md, CardDAV), against a fake server: finding the address books from any address (an
// address book as Google's is given, a server's root), listing and fetching cards, writes that never overwrite a change
// made elsewhere, the password only for the account's own host, and a refusal said with the server's own words.

const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const signal = () => new AbortController().signal;

function server(options: { noMultiget?: boolean } = {}) {
    const fake = fakeCardDav({
        books: [
            { path: 'default', name: 'My Contacts' },
            { path: 'shared', name: 'Office', readOnly: true }
        ],
        accept: (header) => header === basic('me@example.com', 'pw') || header === 'Bearer good',
        ...options
    });
    const hosts: string[] = [];
    const vault = (password = 'pw', token = 'good'): VaultSecrets => ({
        password: async (_id, host) => {
            hosts.push(host);
            return password;
        },
        token: async () => token
    });
    const dav = (url: string, opts: { password?: string; signIn?: 'password' | 'google'; token?: string } = {}) =>
        new CardDav({ id: 'gmail', url, user: 'me@example.com', signIn: opts.signIn ?? 'password', vault: vault(opts.password, opts.token), logger: quietLogger(), fetch: fake.fetch });
    return { fake, dav, hosts };
}

describe('CardDAV', () => {
    it('finds the address books from the server’s root (principal, then home), and which are read-only', async () => {
        const { dav, hosts } = server();
        expect(await dav('https://dav.example.com/').books(signal())).toEqual([
            { url: 'https://dav.example.com/addressbooks/me/default/', displayName: 'My Contacts', id: 'default', readOnly: false, ctag: 'ctag-1' },
            { url: 'https://dav.example.com/addressbooks/me/shared/', displayName: 'Office', id: 'shared', readOnly: true, ctag: 'ctag-1' }
        ]);
        expect(new Set(hosts)).toEqual(new Set(['dav.example.com']));
    });

    it('given an address book’s own address (as Google’s …/lists/default/), finds its siblings through the principal', async () => {
        const { fake, dav } = server();
        const books = await dav(fake.bookUrl('default')).books(signal());
        expect(books.map((book) => book.displayName)).toEqual(['My Contacts', 'Office']);
    });

    it('lists the cards with their ETags, fetches them (multiget, or one by one when the server hasn’t it), reads one', async () => {
        for (const noMultiget of [false, true]) {
            const { fake, dav } = server({ noMultiget });
            const href = fake.put('default', 'c1.vcf', card('c1', 'Maria Lopez'));
            fake.put('default', 'c2.vcf', card('c2', 'Bob Smith'));
            const client = dav(fake.url);
            const book = fake.bookUrl('default');
            const listed = await client.list(book, signal());
            expect(listed.map((ref) => ref.url).sort()).toEqual([`https://dav.example.com${href}`, 'https://dav.example.com/addressbooks/me/default/c2.vcf']);
            const fetched = await client.cards(
                book,
                listed.map((ref) => ref.url),
                signal()
            );
            expect(fetched.map((object) => object.vcard.match(/FN:(.*)/)?.[1]?.trim()).sort()).toEqual(['Bob Smith', 'Maria Lopez']);
            expect((await client.get(`https://dav.example.com${href}`, signal()))?.etag).toBe('"e1"');
            expect(await client.ctag(book, signal())).toBe('ctag-3');
        }
    });

    it('writes without overwriting a change made elsewhere, and deletes', async () => {
        const { fake, dav } = server();
        const client = dav(fake.url);
        const book = fake.bookUrl('default');
        const made = await client.create(book, 'new.vcf', card('new', 'Ann Lee'), signal());
        expect(made).toEqual({ url: `${book}new.vcf`, etag: '"e1"' });
        expect(fake.requests.at(-1)!.headers.get('if-none-match')).toBe('*');
        await expect(client.create(book, 'new.vcf', card('new', 'Ann Lee'), signal())).rejects.toThrow(/already in the address book/);
        fake.touch('/addressbooks/me/default/new.vcf');
        const stale = { url: made.url, etag: made.etag!, vcard: card('new', 'Ann Lee-Smith') };
        await expect(client.update(stale, signal())).rejects.toThrow(/changed elsewhere since it was read/);
        const fresh = (await client.get(made.url, signal()))!;
        expect(await client.update({ ...fresh, vcard: card('new', 'Ann Lee-Smith') }, signal())).toEqual({ url: made.url, etag: '"e3"' });
        expect(fake.requests.at(-1)!.headers.get('if-match')).toBe('"e2"');
        await expect(client.create(fake.bookUrl('shared'), 'x.vcf', card('x', 'X Y'), signal())).rejects.toMatchObject({ reason: 'readOnly', status: 403 });
        await client.remove({ ...fresh, etag: '"e3"' }, signal());
        expect(fake.cards.size).toBe(0);
        expect(await client.get(made.url, signal())).toBeNull();
    });

    it('says a refused sign-in with the server’s own words and status, and a hint for Google with an app password', async () => {
        const { fake, dav } = server();
        const failure = await dav('https://www.googleapis.com/carddav/v1/principals/me%40example.com/lists/default/', { password: 'app-password' })
            .books(signal())
            .catch((error: unknown) => error);
        // The fake isn't Google: what matters is the request went to it, and the words.
        expect(fake.requests.length).toBeGreaterThan(0);
        expect(failure).toBeInstanceOf(ContactsError);
        expect(failure).toMatchObject({ reason: 'auth', status: 401 });
        expect((failure as Error).message).toMatch(/HTTP 401: “Request had invalid authentication credentials\. Expected OAuth 2 access token/);
        expect((failure as Error).message).toMatch(/may take only Sign in with Google, not an app password/);
        expect((failure as Error).message).not.toContain('app-password');
    });

    it('asks for a fresh Google token once after a 401', async () => {
        const { fake } = server();
        const asked: boolean[] = [];
        const client = new CardDav({
            id: 'gmail',
            url: fake.url,
            user: 'me@example.com',
            signIn: 'google',
            vault: {
                password: async () => '',
                token: async (_id, scope, options) => {
                    expect(scope).toBe('contacts');
                    asked.push(options?.fresh === true);
                    return options?.fresh ? 'good' : 'expired';
                }
            },
            logger: quietLogger(),
            fetch: fake.fetch
        });
        expect(await client.books(signal())).toHaveLength(2);
        expect(asked).toEqual([false, true]);
    });

    it('sends the password only to the account’s own host', async () => {
        const seen: { host: string; authorization: string | null }[] = [];
        const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
            const url = new URL(String(input));
            seen.push({ host: url.hostname, authorization: new Headers(init.headers).get('authorization') });
            return new Response('', { status: 404 });
        }) as typeof fetch;
        const client = new CardDav({
            id: 'x',
            url: 'https://other.example.org/dav/',
            user: 'me',
            signIn: 'password',
            vault: { password: async () => 'pw', token: async () => '' },
            logger: quietLogger(),
            fetch: fetchImpl
        });
        // Not this server's: refused before the network (a fetch to another host has no header).
        await client.get('https://evil.example.com/card.vcf', signal()).catch(() => undefined);
        expect(seen.find((item) => item.host === 'evil.example.com')?.authorization).toBeNull();
    });

    it('says what a server answered when no address book is found', async () => {
        const fetchImpl = (async () => new Response('<html><body><h1>Not Found</h1><p>No such principal</p></body></html>', { status: 404, headers: { 'Content-Type': 'text/html' } })) as typeof fetch;
        const client = new CardDav({
            id: 'x',
            url: 'https://dav.example.org/nope/',
            user: 'me',
            signIn: 'password',
            vault: { password: async () => 'pw', token: async () => '' },
            logger: quietLogger(),
            fetch: fetchImpl
        });
        await expect(client.books(signal())).rejects.toThrow(
            /no address book was found from https:\/\/dav\.example\.org\/nope\/ \(https:\/\/dav\.example\.org\/nope\/ answered HTTP 404: “Not Found No such principal”\)/
        );
    });

    it('reads a server’s message from JSON, HTML or text, short', async () => {
        expect(await saidBy(new Response('{"error":{"message":"Nope"}}'))).toBe('Nope');
        expect(await saidBy(new Response('{"error":"invalid_grant","error_description":"Token expired"}'))).toBe('Token expired');
        expect(await saidBy(new Response('<p>a &amp; b</p>'))).toBe('a & b');
        expect((await saidBy(new Response('x'.repeat(1000)))).length).toBe(300);
    });
});

describe('trying an account for the Vault', () => {
    it('names the address books with their counts, or says why it failed', async () => {
        const { fake } = server();
        fake.put('default', 'c1.vcf', card('c1', 'Maria Lopez'));
        const account = {
            id: 'trying',
            name: 'Me',
            email: 'me@example.com',
            fromName: null,
            user: null,
            provider: 'other' as const,
            servers: { imap: null, smtp: null, caldav: null, carddav: fake.url },
            uses: ['contacts' as const],
            signIn: 'password' as const,
            needsReconnect: false
        };
        const good: VaultSecrets = { password: async () => 'pw', token: async () => '' };
        expect(await tryContacts(account, good, quietLogger(), signal(), fake.fetch)).toEqual([
            { server: 'carddav', ok: true, key: 'plugin.contacts.tryBooks', params: { count: 2, books: 'My Contacts (1 contact), Office (0 contacts) (read-only)' } }
        ]);
        const bad: VaultSecrets = { password: async () => 'wrong', token: async () => '' };
        const [failed] = await tryContacts(account, bad, quietLogger(), signal(), fake.fetch);
        expect(failed).toMatchObject({ ok: false, key: 'plugin.contacts.tryFailed' });
        expect(String(failed!.params.error)).toMatch(/HTTP 401: “Request had invalid authentication credentials/);
        expect(await tryContacts({ ...account, servers: { ...account.servers, carddav: null } }, good, quietLogger(), signal())).toEqual([
            { server: 'carddav', ok: false, key: 'plugin.contacts.tryNoServer', params: {} }
        ]);
    });
});
