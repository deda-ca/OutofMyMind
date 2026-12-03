import { describe, expect, it } from 'vitest';

import { isPrivateAddress } from '@jarvis/module';
import { PageFetcher, WebError, extractHtml, publicFetch, type PageFetch } from '../src/page.ts';

// Reading a page (docs/web.md, Reading a page): only public addresses, every redirect checked; HTML through reader view,
// PDFs and text; the limits. No test reaches the internet: `fetch` and the DNS lookup are stand-ins.

/** A stand-in `fetch` answering by address; what it was asked is kept. */
function stubFetch(pages: Record<string, () => Response>): PageFetch & { asked: string[] } {
    const asked: string[] = [];
    const fetcher = async (url: string) => {
        asked.push(url);
        const page = pages[url];
        if (!page) throw new Error(`Not stubbed: ${url}`);
        return page();
    };
    return Object.assign(fetcher, { asked });
}

const html =
    (body: string, headers: Record<string, string> = {}) =>
    () =>
        new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
/** Every host resolves to a public address, except those given. */
const resolve =
    (special: Record<string, string[]> = {}) =>
    async (host: string) =>
        special[host] ?? ['93.184.216.34'];

const ARTICLE = `<!doctype html><html><head><title>Heat pumps in the cold</title></head><body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article><h1>Heat pumps in the cold</h1>
${Array.from({ length: 8 }, (_, i) => `<p>Paragraph ${i + 1}: a cold-climate heat pump keeps working well below freezing, and this sentence is long enough to count as an article.</p>`).join('\n')}
<ul><li>Down to -25 °C</li><li>Quieter than before</li></ul>
<p>See <a href="https://example.org/report">the full report</a>.</p>
</article><footer>Copyright</footer></body></html>`;

describe('Which addresses are refused', () => {
    it('knows the private ranges, IPv4 and IPv6', () => {
        for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.10', '169.254.169.254', '100.100.1.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:192.168.0.1'])
            expect(isPrivateAddress(ip), ip).toBe(true);
        for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(isPrivateAddress(ip), ip).toBe(false);
        expect(isPrivateAddress('not an ip')).toBe(true);
    });

    it('refuses local names, private addresses, other schemes and credentials before fetching', async () => {
        const fetcher = new PageFetcher({ fetch: stubFetch({}), resolve: resolve({ 'sneaky.example.com': ['93.184.216.34', '10.0.0.5'] }) });
        const refused = async (url: string) => {
            const error = await fetcher.check(url).catch((caught: unknown) => caught);
            expect(error, url).toBeInstanceOf(WebError);
            return error as WebError;
        };
        for (const url of ['http://localhost:6080/api', 'http://127.0.0.1/', 'http://[::1]/', 'http://router/', 'http://printer.local/', 'http://nas.lan/', 'http://sneaky.example.com/'])
            expect((await refused(url)).private, url).toBe(true);
        expect((await refused('file:///etc/passwd')).message).toMatch(/Only http and https/);
        expect((await refused('https://user:pass@example.com/')).message).toMatch(/user name or password/);
        expect((await refused('not a url')).message).toMatch(/isn't a web address/);
        await expect(fetcher.check('https://example.com/page')).resolves.toBeInstanceOf(URL);
    });

    it('checks every redirect, and stops after five', async () => {
        const toLan = stubFetch({ 'https://example.com/go': () => new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/admin' } }) });
        const error = await new PageFetcher({ fetch: toLan, resolve: resolve() }).get('https://example.com/go').catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(WebError);
        expect((error as WebError).private).toBe(true);
        expect(toLan.asked).toEqual(['https://example.com/go']);

        const loop = stubFetch({ 'https://example.com/a': () => new Response(null, { status: 301, headers: { location: '/a' } }) });
        await expect(new PageFetcher({ fetch: loop, resolve: resolve() }).get('https://example.com/a')).rejects.toThrow(/redirected too many times/);
    });

    it('refuses a private address again when connecting, whatever the first lookup said', async () => {
        // `localhost` resolves to 127.0.0.1 on this machine, without a network: the connection's own lookup refuses it. (Not port 1: fetch refuses it first.)
        const error = (await publicFetch('http://localhost:45678/', { redirect: 'manual', signal: AbortSignal.timeout(5000), headers: {} }).catch((caught: unknown) => caught)) as Error & {
            cause?: { code?: string };
        };
        expect(error.cause?.code).toBe('EPRIVATE');
    });
});

describe('Reading a page', () => {
    it('keeps the article as text, with headings, lists and links', async () => {
        const fetcher = new PageFetcher({ fetch: stubFetch({ 'https://example.com/heat': html(ARTICLE) }), resolve: resolve() });
        const page = await fetcher.get('https://example.com/heat');
        expect(page.kind).toBe('html');
        expect(page.title).toBe('Heat pumps in the cold');
        expect(page.text).toContain('Paragraph 1: a cold-climate heat pump');
        expect(page.text).toContain('- Down to -25 °C');
        expect(page.text).not.toContain('Copyright');
        expect(page.links).toContainEqual({ text: 'the full report', url: 'https://example.org/report' });
    });

    it('follows a redirect to a public page and says where it ended', async () => {
        const fetcher = new PageFetcher({
            fetch: stubFetch({ 'https://example.com/old': () => new Response(null, { status: 301, headers: { location: 'https://example.com/heat' } }), 'https://example.com/heat': html(ARTICLE) }),
            resolve: resolve()
        });
        expect((await fetcher.get('https://example.com/old')).url).toBe('https://example.com/heat');
    });

    it('says why a page cannot be read', async () => {
        const fetcher = new PageFetcher({
            fetch: stubFetch({
                'https://example.com/gone': () => new Response('', { status: 404 }),
                'https://example.com/private': () => new Response('', { status: 403 }),
                'https://example.com/busy': () => new Response('', { status: 429 }),
                'https://example.com/photo.jpg': () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })
            }),
            resolve: resolve()
        });
        await expect(fetcher.get('https://example.com/gone')).rejects.toThrow(/no such page/);
        await expect(fetcher.get('https://example.com/private')).rejects.toThrow(/sign-in/);
        await expect(fetcher.get('https://example.com/busy')).rejects.toThrow(/too many requests/);
        await expect(fetcher.get('https://example.com/photo.jpg')).rejects.toThrow(/image\/jpeg file/);
    });

    it('passes text and JSON through, and cuts at the size limit', async () => {
        const fetcher = new PageFetcher({
            fetch: stubFetch({
                'https://example.com/data.json': () => new Response('{"a": 1}', { headers: { 'content-type': 'application/json' } }),
                'https://example.com/big.txt': () => new Response('x'.repeat(5000), { headers: { 'content-type': 'text/plain' } })
            }),
            resolve: resolve(),
            maxBytes: 1024 * 1024
        });
        expect(await fetcher.get('https://example.com/data.json')).toMatchObject({ kind: 'text', text: '{"a": 1}' });
        const small = new PageFetcher({
            fetch: stubFetch({ 'https://example.com/big.txt': () => new Response('x'.repeat(5000), { headers: { 'content-type': 'text/plain' } }) }),
            resolve: resolve(),
            maxBytes: 1000
        });
        const page = await small.get('https://example.com/big.txt');
        expect(page.text).toHaveLength(1000);
        expect(page.note).toMatch(/Only the first/);
    });

    it('says when a page is built by JavaScript', async () => {
        const app = `<!doctype html><html><head><title>App</title><script src="/app.js"></script>${'<script>var x = 1;</script>'.repeat(50)}</head><body><div id="root"></div></body></html>`;
        const fetcher = new PageFetcher({ fetch: stubFetch({ 'https://example.com/app': html(app) }), resolve: resolve() });
        expect((await fetcher.get('https://example.com/app')).note).toMatch(/JavaScript/);
    });

    it('reads a PDF’s text', async () => {
        const fetcher = new PageFetcher({
            fetch: stubFetch({ 'https://example.com/report.pdf': () => new Response(tinyPdf('Heat pump report 2026'), { headers: { 'content-type': 'application/pdf' } }) }),
            resolve: resolve()
        });
        const page = await fetcher.get('https://example.com/report.pdf');
        expect(page.kind).toBe('pdf');
        expect(page.text).toContain('Heat pump report 2026');
    });

    it('keeps the body when there is no article', () => {
        const page = extractHtml(
            '<html><head><title>Hours</title></head><body><table><tr><td>Mon</td><td>9–5</td></tr><tr><td>Sat</td><td>Closed</td></tr></table></body></html>',
            'https://example.com/'
        );
        expect(page.title).toBe('Hours');
        expect(page.text).toBe('Mon | 9–5\nSat | Closed');
    });
});

/** A one-page PDF with one line of text, its cross-reference table worked out. */
function tinyPdf(text: string): Uint8Array {
    const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    ];
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((body, index) => {
        offsets.push(pdf.length);
        pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new TextEncoder().encode(pdf);
}
