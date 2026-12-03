import dns from 'node:dns';
import net from 'node:net';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { Agent, fetch as undiciFetch } from 'undici';
import { extractText } from 'unpdf';

// Reading a web page as text (docs/web.md, Reading a page), ported from v1's `plugins/web/page.ts`.
//
// Only public addresses: a page (or the model, talked into it by a page) must not reach this machine or its network
// (Jarvis's own server, the router, the engines on 127.0.0.1). Each address, every redirect included, is checked before
// it is fetched, and the connection itself refuses a private address, so a name that resolves differently the second
// time (DNS rebinding) is caught too.
//
// HTML goes through Mozilla's Readability (Firefox's reader view) to keep the article and drop menus, ads and footers,
// then becomes plain text with `#` headings and `- ` list items. PDFs are read with unpdf. Plain text, JSON, CSV and XML
// pass through. A page built by JavaScript comes back nearly empty: there is no browser here.

/** A page that can't be read, in words for the model. `private`: it was refused for pointing at this machine or its network. */
export class WebError extends Error {
    readonly private: boolean;

    constructor(message: string, options: { private?: boolean } = {}) {
        super(message);
        this.private = options.private ?? false;
    }
}

export interface PageLink {
    text: string;
    url: string;
}

export interface Page {
    /** Where it ended, after redirects. */
    url: string;
    title?: string;
    text: string;
    links: PageLink[];
    kind: 'html' | 'pdf' | 'text';
    /** Something the model should know: cut short, needs JavaScript. */
    note?: string;
}

/** What `fetch` is given: enough of the standard `fetch` for here, so tests can stand in for it. */
export type PageFetch = (url: string, init: { method?: string; redirect: 'manual'; signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>;
/** A host name to its addresses. */
export type Resolve = (host: string) => Promise<string[]>;

export interface PageFetcherOptions {
    fetch?: PageFetch;
    resolve?: Resolve;
    timeoutMs?: number;
    maxBytes?: number;
}

/** What the requests say they are: a current Firefox, as the engines refuse what doesn't look like a browser (docs/web.md). */
export const BROWSER_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

/** The longest a page may take, redirects included. */
export const PAGE_TIMEOUT_MS = 15_000;
/** The most of a page that is read. */
export const PAGE_MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_LINKS = 40;
const TEXT_TYPES = /^(text\/|application\/(json|ld\+json|xml|rss\+xml|atom\+xml|xhtml\+xml)$)/;
const PDF_TYPE = 'application/pdf';

//////////////// The addresses refused ////////////////

const PRIVATE = new net.BlockList();
for (const [address, prefix] of [
    ['0.0.0.0', 8], // "this network"
    ['10.0.0.0', 8],
    ['100.64.0.0', 10], // carrier-grade NAT, Tailscale
    ['127.0.0.0', 8],
    ['169.254.0.0', 16], // link-local, cloud metadata
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 4], // multicast
    ['240.0.0.0', 4] // reserved, broadcast
] as const)
    PRIVATE.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
    ['::', 128],
    ['::1', 128],
    ['fc00::', 7], // unique local
    ['fe80::', 10], // link-local
    ['ff00::', 8] // multicast
] as const)
    PRIVATE.addSubnet(address, prefix, 'ipv6');

/** Loopback, private, link-local and other non-public addresses (IPv4-mapped IPv6 too). Not an IP address: true. */
export function isPrivateAddress(ip: string): boolean {
    const family = net.isIP(ip);
    if (family === 4) return PRIVATE.check(ip, 'ipv4');
    if (family === 6) {
        // ::ffff:a.b.c.d is an IPv4 address.
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
        return mapped ? PRIVATE.check(mapped, 'ipv4') : PRIVATE.check(ip, 'ipv6');
    }
    return true;
}

/** A host name that is local by its name alone. */
function isLocalName(host: string): boolean {
    return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home.arpa') || !host.includes('.');
}

const systemResolve: Resolve = async (host) => (await dns.promises.lookup(host, { all: true, verbatim: true })).map((item) => item.address);

/** `dns.lookup` that fails for a private address: the last check, when connecting. */
function guardedLookup(hostname: string, options: dns.LookupOptions, callback: (error: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void): void {
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
        if (error) return callback(error, '');
        if (addresses.length === 0 || addresses.some((item) => isPrivateAddress(item.address)))
            return callback(Object.assign(new Error(`${hostname} resolves to a private address`), { code: 'EPRIVATE' }), '');
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
    });
}

const publicOnly = new Agent({ connect: { lookup: guardedLookup as never } });
export const publicFetch: PageFetch = (url, init) => undiciFetch(url, { ...init, dispatcher: publicOnly }) as unknown as Promise<Response>;

//////////////// Fetching ////////////////

/** Fetches public pages and turns them into text. */
export class PageFetcher {
    private readonly fetch: PageFetch;
    private readonly resolve: Resolve;
    private readonly timeoutMs: number;
    private readonly maxBytes: number;

    constructor(options: PageFetcherOptions = {}) {
        this.fetch = options.fetch ?? publicFetch;
        this.resolve = options.resolve ?? systemResolve;
        this.timeoutMs = options.timeoutMs ?? PAGE_TIMEOUT_MS;
        this.maxBytes = options.maxBytes ?? PAGE_MAX_BYTES;
    }

    /** The address, checked: http(s), no user or password, and public. Throws `WebError`. */
    public async check(raw: string): Promise<URL> {
        let url: URL;
        try {
            url = new URL(raw.trim());
        } catch {
            throw new WebError(`"${raw}" isn't a web address. Give a full address, like https://example.com/page.`);
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new WebError(`Only http and https pages can be read, not ${url.protocol}`);
        if (url.username || url.password) throw new WebError('An address with a user name or password in it is not read.');
        const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
        if (net.isIP(host)) {
            if (isPrivateAddress(host)) throw new WebError(`${url.host} is an address on this machine or its network; only public web pages can be read.`, { private: true });
            return url;
        }
        if (isLocalName(host)) throw new WebError(`${url.host} is a local name; only public web pages can be read.`, { private: true });
        let addresses: string[];
        try {
            addresses = await this.resolve(host);
        } catch {
            throw new WebError(`${url.host} doesn't exist (no DNS record). Check the address.`);
        }
        if (addresses.length === 0 || addresses.some(isPrivateAddress))
            throw new WebError(`${url.host} points to an address on this machine or its network; only public web pages can be read.`, { private: true });
        return url;
    }

    /** The page at `raw` as text. Throws `WebError` for anything the model should be told. */
    public async get(raw: string, signal?: AbortSignal): Promise<Page> {
        let url = await this.check(raw);
        const both = signal ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs);
        let response: Response;
        for (let hop = 0; ; hop++) {
            try {
                response = await this.fetch(url.href, {
                    redirect: 'manual',
                    signal: both,
                    headers: {
                        'User-Agent': BROWSER_USER_AGENT,
                        Accept: 'text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5',
                        'Accept-Language': 'en-US,en;q=0.9'
                    }
                });
            } catch (error) {
                if (signal?.aborted) throw error;
                throw reachError(url, error);
            }
            const location = response.headers.get('location');
            if (response.status < 300 || response.status >= 400 || !location) break;
            await response.body?.cancel().catch(() => {});
            if (hop >= MAX_REDIRECTS) throw new WebError(`${url.host} redirected too many times.`);
            url = await this.check(new URL(location, url).href);
        }

        if (response.status === 401 || response.status === 403) throw new WebError(`${url.host} refused (HTTP ${response.status}): the page needs a sign-in, or the site blocks automated reading.`);
        if (response.status === 404 || response.status === 410) throw new WebError(`There is no such page on ${url.host} (HTTP ${response.status}).`);
        if (response.status === 429) throw new WebError(`${url.host} says too many requests (HTTP 429). Try another source.`);
        if (!response.ok) throw new WebError(`${url.host} answered HTTP ${response.status}.`);

        const type = (response.headers.get('content-type') ?? '').toLowerCase();
        const mime = type.split(';')[0]!.trim();
        const pdf = mime === PDF_TYPE || (mime === 'application/octet-stream' && url.pathname.toLowerCase().endsWith('.pdf'));
        if (mime && !pdf && !TEXT_TYPES.test(mime)) {
            await response.body?.cancel().catch(() => {});
            throw new WebError(`${url.href} is a ${mime} file, not a page; it can't be read as text.`);
        }

        let body: { bytes: Uint8Array; cut: boolean };
        try {
            body = await readLimited(response, this.maxBytes);
        } catch (error) {
            if (signal?.aborted) throw error;
            throw reachError(url, error);
        }
        const cut = body.cut ? `Only the first ${Math.round(this.maxBytes / 1024 / 1024)} MB of it was read.` : undefined;

        if (pdf) {
            if (body.cut) throw new WebError(`${url.href} is a PDF over ${Math.round(this.maxBytes / 1024 / 1024)} MB, too large to read.`);
            const text = await pdfText(body.bytes);
            if (!text) throw new WebError(`No text could be read from the PDF at ${url.href} (it may be scanned images, or protected).`);
            return { url: url.href, text, links: [], kind: 'pdf' };
        }
        const isHtml = mime === 'text/html' || mime === 'application/xhtml+xml' || (!mime && looksLikeHtml(body.bytes));
        const decoded = decode(body.bytes, type, isHtml);
        if (!isHtml) return { url: url.href, text: decoded.trim(), links: [], kind: 'text', ...(cut ? { note: cut } : {}) };
        const page = extractHtml(decoded, url.href);
        const notes = [cut];
        if (page.text.length < 200 && /<script\b/i.test(decoded) && (page.text.length < 50 || decoded.length > 20 * page.text.length))
            notes.push('This page has almost no text without JavaScript (it is built in the browser), so it can’t be read this way. Try another source.');
        const note = notes.filter(Boolean).join(' ');
        return { url: url.href, ...page, kind: 'html', ...(note ? { note } : {}) };
    }
}

/** Why a page couldn't be reached, for the model. */
function reachError(url: URL, error: unknown): WebError {
    const failure = error as Error & { cause?: { code?: string; message?: string } };
    if (failure.name === 'TimeoutError' || failure.name === 'AbortError') return new WebError(`${url.host} took too long to answer.`);
    const cause = failure.cause;
    if (cause?.code === 'EPRIVATE') return new WebError(`${url.host} points to an address on this machine or its network; only public web pages can be read.`, { private: true });
    if (cause?.code === 'ENOTFOUND') return new WebError(`${url.host} doesn't exist (no DNS record). Check the address.`);
    return new WebError(`${url.host} couldn't be reached: ${cause?.message ?? failure.message}`);
}

/** The body, up to `max` bytes. */
async function readLimited(response: Response, max: number): Promise<{ bytes: Uint8Array; cut: boolean }> {
    if (!response.body) return { bytes: new Uint8Array(), cut: false };
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let cut = false;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (total + value.length > max) {
            chunks.push(value.subarray(0, max - total));
            total = max;
            cut = true;
            await reader.cancel().catch(() => {});
            break;
        }
        chunks.push(value);
        total += value.length;
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
    }
    return { bytes, cut };
}

/** A PDF's text, its pages apart by blank lines; '' when none can be read. */
async function pdfText(bytes: Uint8Array): Promise<string> {
    try {
        const { text } = await extractText(bytes, { mergePages: false });
        return text
            .map((page) => page.trim())
            .filter(Boolean)
            .join('\n\n')
            .trim();
    } catch {
        return '';
    }
}

function looksLikeHtml(bytes: Uint8Array): boolean {
    return /^\s*(<!doctype html|<html|<head|<body)/i.test(new TextDecoder().decode(bytes.subarray(0, 512)));
}

/** The charset from the Content-Type header, else (for HTML) a `<meta charset>`, else UTF-8. */
function decode(bytes: Uint8Array, contentType: string, html: boolean): string {
    let charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
    if (!charset && html) {
        const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
        charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
    }
    try {
        return new TextDecoder(charset ?? 'utf-8').decode(bytes);
    } catch {
        return new TextDecoder('utf-8').decode(bytes);
    }
}

//////////////// HTML to text ////////////////

// linkedom's DOM isn't typed as lib.dom's.
type DomNode = any;

const SKIP = new Set([
    'script',
    'style',
    'noscript',
    'template',
    'svg',
    'canvas',
    'iframe',
    'button',
    'select',
    'input',
    'textarea',
    'object',
    'embed',
    'video',
    'audio',
    'picture',
    'img',
    'map',
    'dialog'
]);
const BLOCK = new Set([
    'p',
    'div',
    'section',
    'article',
    'main',
    'header',
    'footer',
    'aside',
    'nav',
    'blockquote',
    'figure',
    'figcaption',
    'ul',
    'ol',
    'dl',
    'dt',
    'dd',
    'table',
    'caption',
    'form',
    'fieldset',
    'address',
    'details',
    'summary',
    'hr'
]);
/** Without Readability: the body less the obvious page furniture. */
const FURNITURE = 'script,style,noscript,template,svg,nav,header,footer,aside,form,iframe,[role=navigation],[role=banner],[role=contentinfo],[aria-hidden=true]';
/** Readability keeps one block; on a listing page (a news front page, search results) that drops most of it. */
const ARTICLE_SHARE = 0.35;

/** The readable part of an HTML page as text, with its links. */
export function extractHtml(html: string, baseUrl: string): { title?: string; text: string; links: PageLink[] } {
    const { document } = parseHTML(html);
    let title = clean(document.querySelector('title')?.textContent ?? '') || undefined;
    for (const element of [...document.querySelectorAll(FURNITURE)]) element.remove();
    let best = toText(document.body ?? document.documentElement, baseUrl);
    try {
        const article = new Readability(parseHTML(html).document as never, { charThreshold: 300 }).parse();
        if (article?.content) {
            const text = toText(parseHTML(`<!doctype html><html><body>${article.content}</body></html>`).document.body, baseUrl);
            if (text.text.length >= 200 && text.text.length >= ARTICLE_SHARE * best.text.length) {
                best = text;
                title = clean(article.title ?? '') || title;
            }
        }
    } catch {
        // The body's text, then.
    }
    return { ...(title ? { title } : {}), ...best };
}

interface Mode {
    /** Inside `<pre>`: the whitespace is kept. */
    pre: boolean;
    /** Inside a table cell or list item: paragraphs run on in one line. */
    inline: boolean;
}

function toText(root: DomNode, baseUrl: string): { text: string; links: PageLink[] } {
    const out: string[] = [];
    const links: PageLink[] = [];
    const seen = new Set<string>();
    const page = new URL(baseUrl);
    const breakOr = (mode: Mode, value: string) => out.push(mode.inline ? ' ' : value);

    const walk = (node: DomNode, mode: Mode): void => {
        for (const child of node?.childNodes ?? []) {
            if (child.nodeType === 3) {
                const text: string = child.textContent ?? '';
                out.push(mode.pre ? text : text.replace(/\s+/g, ' '));
                continue;
            }
            if (child.nodeType !== 1) continue;
            const tag = String(child.tagName).toLowerCase();
            if (SKIP.has(tag) || child.hasAttribute('hidden')) continue;
            // Footnote marks: [1], [note 2], [citation needed].
            if (tag === 'sup' && /^\s*\[[^\]]{1,20}\]\s*$/.test(child.textContent ?? '')) continue;
            if (/^h[1-6]$/.test(tag)) {
                breakOr(mode, `\n\n${'#'.repeat(Number(tag[1]))} `);
                walk(child, { ...mode, pre: false });
                breakOr(mode, '\n\n');
            } else if (tag === 'br') {
                out.push(mode.inline ? ' ' : '\n');
            } else if (tag === 'li') {
                out.push('\n- ');
                walk(child, { ...mode, inline: true });
            } else if (tag === 'pre') {
                breakOr(mode, '\n\n');
                walk(child, { ...mode, pre: true });
                breakOr(mode, '\n\n');
            } else if (tag === 'tr') {
                out.push('\n');
                walk(child, mode);
            } else if (tag === 'td' || tag === 'th') {
                const before = out.length;
                walk(child, { ...mode, inline: true });
                if (out.slice(before).join('').trim()) out.push(' | ');
                else out.length = before; // An empty cell adds nothing.
            } else if (tag === 'a') {
                const link = linkOf(child, page);
                if (link && !seen.has(link.url) && links.length < MAX_LINKS) {
                    seen.add(link.url);
                    links.push(link);
                }
                walk(child, mode);
            } else {
                const block = BLOCK.has(tag);
                if (block) breakOr(mode, '\n\n');
                walk(child, mode);
                if (block) breakOr(mode, '\n\n');
            }
        }
    };
    walk(root, { pre: false, inline: false });

    const text = out
        .join('')
        .split('\n')
        .map((line) =>
            line
                .replace(/\s*\|\s*$/, '')
                .replace(/[ \t]{2,}/g, ' ')
                .trim()
        )
        .filter((line, index, all) => !(line === '-' || (line === '' && all[index - 1] === '')))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return { text, links };
}

function linkOf(anchor: DomNode, page: URL): PageLink | undefined {
    const href = anchor.getAttribute('href');
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel):/i.test(href)) return undefined;
    let url: URL;
    try {
        url = new URL(href, page);
    } catch {
        return undefined;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    url.hash = '';
    if (url.href === page.href.replace(/#.*$/, '')) return undefined;
    const text = clean(anchor.textContent ?? '');
    if (!text) return undefined;
    return { text: text.length > 80 ? `${text.slice(0, 77)}…` : text, url: url.href };
}

function clean(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
}
