import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';

import { WEB_LABEL, type PluginLogger, type Tool } from '@jarvis/plugin';

import { Activity } from '../src/activity.ts';
import { Chromium } from '../src/chromium.ts';
import { Panel, type PanelMessage } from '../src/panel.ts';
import { BrowserProvider } from '../src/provider.ts';
import { BrowserSettingsSchema, type BrowserSettings } from '../src/types.ts';

// The browser's tools, in a real headless Chromium (docs/browser.md, Building it), against pages this test serves. The
// Chromium is the one playwright-core has already downloaded on this machine; without it these are skipped.

const available = fs.existsSync(chromium.executablePath());

const quiet: PluginLogger = { trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => quiet };

const PAGES: Record<string, string> = {
    '/': `<title>Built</title><body><script>document.body.innerHTML = '<h1>Built by script</h1><a href="/form">Form</a> <a href="/dialog">Dialog</a>';</script></body>`,
    '/form': `<title>Order</title>
        <form role="search" action="/done"><input type="search" aria-label="Search the shop" name="q"></form>
        <form action="/done">
            <label>Name <input name="n"></label>
            <label>Password <input type="password" name="p"></label>
            <label>Size <select name="s"><option>Small</option><option>Large</option></select></label>
            <button>Place order</button>
        </form>
        <button type="button">Show more</button>`,
    '/dialog': `<title>Dialog</title><button onclick="alert('Careful now')">Warn</button>`,
    '/long': `<title>Long</title>${Array.from({ length: 600 }, (_, index) => `<p>Paragraph ${index} about ${index === 420 ? 'the hidden treasure' : 'nothing much'}.</p>`).join('')}`
};

let server: http.Server;
let base = '';

function serve(): Promise<void> {
    server = http.createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://x');
        if (url.pathname === '/done') {
            response.setHeader('content-type', 'text/html');
            return response.end(`<title>Done</title><h1>Thanks ${(url.searchParams.get('n') ?? '').replace(/[<>&]/g, '')}, size ${url.searchParams.get('s') ?? ''}</h1>`);
        }
        if (url.pathname === '/sign-in') {
            response.setHeader('set-cookie', 'session=abc123; Max-Age=3600; Path=/');
            response.setHeader('content-type', 'text/html');
            return response.end('<title>Signed in</title><p>Welcome back.</p>');
        }
        const page = PAGES[url.pathname];
        response.statusCode = page ? 200 : 404;
        response.setHeader('content-type', 'text/html');
        response.end(page ?? 'Not found');
    });
    return new Promise((resolve) =>
        server.listen(0, '127.0.0.1', () => {
            base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
            resolve();
        })
    );
}

interface Setup {
    browser: Chromium;
    provider: BrowserProvider;
    dataDir: string;
    notified: string[];
    changes: { count: number };
    activity: Activity;
    published: string[];
}

function setup(change: Partial<BrowserSettings> = {}, dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-browser-')), extra: Partial<ConstructorParameters<typeof Chromium>[0]> = {}): Setup {
    const settings = BrowserSettingsSchema.parse({ window: 'hidden', private: true, ...change });
    const changes = { count: 0 };
    const browser = new Chromium({ logger: quiet, dataDir, settings: () => settings, changed: () => void changes.count++, install: async () => undefined, ...extra });
    const notified: string[] = [];
    const activity = new Activity();
    const published: string[] = [];
    const provider = new BrowserProvider({
        activity,
        publish: (name) => void published.push(name),
        logger: quiet,
        settings: () => settings,
        browser,
        notify: async (text) => void notified.push(text),
        resolve: async (host) => (host === 'intranet.example.com' ? ['10.0.0.5'] : ['93.184.215.14'])
    });
    return { browser, provider, dataDir, notified, changes, activity, published };
}

const signal = new AbortController().signal;

function tool(provider: BrowserProvider, name: string): Tool {
    return provider.tools().find((item) => item.name === name)!;
}

async function run(provider: BrowserProvider, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError?: boolean }> {
    return tool(provider, name).run(args, { signal });
}

/** The ref of the element with this role and name, from a result. */
function refOf(text: string, role: string, name: string): string {
    const match = new RegExp(`${role} "${name}"[^\\n]*\\[ref=((?:f\\d+)?e\\d+)\\]`).exec(text);
    if (!match) throw new Error(`No ${role} "${name}" in:\n${text}`);
    return match[1]!;
}

describe.skipIf(!available)('the browser, in a real headless Chromium', { timeout: 60_000 }, () => {
    let main: Setup;

    beforeAll(async () => {
        await serve();
        main = setup();
    });

    afterAll(async () => {
        await main?.browser.close('the tests ended');
        server?.close();
    });

    it('opens a page built by JavaScript, and gives its elements with refs, wrapped as web text', async () => {
        expect(main.provider.actions().map((action) => action.id)).toEqual(['open']);
        const result = await run(main.provider, 'open', { url: `${base}/` });
        expect(result.isError).toBeFalsy();
        expect(result.text).toContain(WEB_LABEL);
        expect(result.text).toContain('Page: Built');
        expect(result.text).toMatch(/heading "Built by script" \[level=1\] \[ref=(?:f\d+)?e\d+\]/);
        expect(main.browser.status()).toMatchObject({ phase: 'open', shown: false, attached: false });
        expect(main.provider.actions().map((action) => action.id)).toEqual(['close']);
        expect(main.provider.notices().map((notice) => notice.key)).toEqual(['plugin.browser.openHidden']);
        expect(main.changes.count).toBeGreaterThan(0);
    });

    it('clicks by ref, types into fields, picks an option, and refuses a password field', async () => {
        const home = await run(main.provider, 'read');
        const clicked = await run(main.provider, 'click', { ref: refOf(home.text, 'link', 'Form') });
        expect(clicked.text).toContain('Clicked link “Form”.');
        expect(clicked.text).toContain('Page: Order');
        const name = refOf(clicked.text, 'textbox', 'Name');
        expect((await run(main.provider, 'type', { ref: name, text: 'Maria' })).text).toContain('Typed 5 characters into textbox “Name”.');
        expect((await run(main.provider, 'type', { ref: refOf(clicked.text, 'combobox', 'Size'), text: 'Large' })).text).toContain('Picked “Large” in combobox “Size”.');
        const password = await run(main.provider, 'type', { ref: refOf(clicked.text, 'textbox', 'Password'), text: 'hunter2' });
        expect(password).toMatchObject({ isError: true, text: expect.stringContaining('browser__handoff') });
        // A stale or unknown ref says to read again.
        expect(await run(main.provider, 'click', { ref: 'e999' })).toMatchObject({ isError: true, text: expect.stringContaining('read it again') });
    });

    it('asks before a click or a submit that sends, buys or posts, not before one that only looks', async () => {
        const page = await run(main.provider, 'read');
        const host = new URL(base).host;
        expect(await tool(main.provider, 'click').ask!({ ref: refOf(page.text, 'button', 'Place order') })).toBe(`Click button “Place order” on ${host}`);
        expect(await tool(main.provider, 'click').ask!({ ref: refOf(page.text, 'button', 'Show more') })).toBeNull();
        expect(await tool(main.provider, 'type').ask!({ ref: refOf(page.text, 'searchbox', 'Search the shop'), text: 'socks', submit: true })).toBeNull();
        expect(await tool(main.provider, 'type').ask!({ ref: refOf(page.text, 'textbox', 'Name'), text: 'Maria', submit: true })).toBe(`Type into textbox “Name” and send it (Enter) on ${host}`);
        expect(await tool(main.provider, 'type').ask!({ ref: refOf(page.text, 'textbox', 'Name'), text: 'Maria' })).toBeNull();
        // Enter in the order form's field may send it; in the search form it doesn't ask.
        await run(main.provider, 'type', { ref: refOf(page.text, 'textbox', 'Name'), text: 'Maria' });
        expect(await tool(main.provider, 'press').ask!({ key: 'Enter' })).toMatch(/^Press Enter in “n(ame)?”/i);
        expect(await tool(main.provider, 'press').ask!({ key: 'Tab' })).toBeNull();
        await run(main.provider, 'type', { ref: refOf(page.text, 'searchbox', 'Search the shop'), text: 'socks' });
        expect(await tool(main.provider, 'press').ask!({ key: 'Enter' })).toBeNull();
    });

    it('sends the form when the click runs, then goes back', async () => {
        const page = await run(main.provider, 'read');
        await run(main.provider, 'type', { ref: refOf(page.text, 'textbox', 'Name'), text: 'Maria' });
        await run(main.provider, 'type', { ref: refOf(page.text, 'combobox', 'Size'), text: 'Large' });
        const done = await run(main.provider, 'click', { ref: refOf(page.text, 'button', 'Place order') });
        expect(done.text).toContain('Thanks Maria, size Large');
        const back = await run(main.provider, 'back');
        expect(back.text).toContain('Went back.');
        expect(back.text).toContain('Page: Order');
    });

    it('dismisses a dialog and says so', async () => {
        await run(main.provider, 'open', { url: `${base}/dialog` });
        const page = await run(main.provider, 'read');
        const clicked = await run(main.provider, 'click', { ref: refOf(page.text, 'button', 'Warn') });
        expect(clicked.text).toContain('Dismissed a dialog (alert: Careful now)');
    });

    it('reads a long page as text in parts, or only the lines with what it looks for', async () => {
        await run(main.provider, 'open', { url: `${base}/long` });
        const first = await run(main.provider, 'read', { as: 'text' });
        expect(first.text).toContain('Paragraph 0 about nothing much.');
        expect(first.text).not.toContain('Paragraph 599');
        const start = Number(/start=(\d+)/.exec(first.text)![1]);
        const later = await run(main.provider, 'read', { as: 'text', start: start * 3 });
        expect(later.text).toMatch(/Paragraph \d+/);
        const found = await run(main.provider, 'read', { as: 'text', find: 'treasure' });
        expect(found.text).toContain('Lines with “treasure”: 1');
        expect(found.text).toContain('Paragraph 420 about the hidden treasure.');
        const elements = await run(main.provider, 'read', { find: 'treasure' });
        expect(elements.text).toMatch(/paragraph \[ref=(?:f\d+)?e\d+\]: Paragraph 420 about the hidden treasure\./);
    });

    it('opens, lists, switches and closes tabs, and closes only the ones it opened', async () => {
        await run(main.provider, 'open', { url: `${base}/form`, newTab: true });
        const list = await run(main.provider, 'tabs');
        expect(list.text).toMatch(/Tabs \(2\):\n1\. .*\/long\n2\. \[in use\] .*\/form \(opened by you\)/);
        expect(await run(main.provider, 'tabs', { action: 'close', tab: 1 })).toMatchObject({ isError: true, text: expect.stringContaining('wasn’t opened by you') });
        expect((await run(main.provider, 'tabs', { action: 'switch', tab: 1 })).text).toMatch(/1\. \[in use\] .*\/long/);
        expect((await run(main.provider, 'tabs', { action: 'close', tab: 2 })).text).toMatch(/Tabs \(1\):/);
    });

    it('refuses addresses on this machine or its network, and anything but web pages', async () => {
        const closed = setup({ private: false });
        for (const url of [`${base}/`, 'http://localhost:3000/', 'http://intranet.example.com/', 'http://[::1]/', 'http://router/']) {
            expect(await run(closed.provider, 'open', { url }), url).toMatchObject({ isError: true, text: expect.stringContaining('only public web pages') });
        }
        expect(await run(closed.provider, 'open', { url: 'file:///etc/passwd' })).toMatchObject({ isError: true, text: expect.stringContaining('Only web pages') });
        expect(await run(closed.provider, 'open', { url: 'javascript:alert(1)' })).toMatchObject({ isError: true });
        // Refused before the browser opened.
        expect(closed.browser.isOpen()).toBe(false);
    });

    it('hands over to the owner: a notification, and the model told to stop', async () => {
        const result = await run(main.provider, 'handoff', { reason: 'Sign in to the library' });
        expect(result.text).toContain('Tell them, and stop');
        expect(main.notified).toEqual([expect.stringContaining('Sign in to the library (127.0.0.1:')]);
        expect(main.published).toEqual(['handoff']);
        expect(main.activity.list().at(-1)!.text).toBe('Handed over to you: Sign in to the library');
    });

    it('opens a window Jarvis doesn’t drive for signing in; its tools wait until it is closed', async () => {
        const started: string[][] = [];
        // A stand-in for Chromium's window: a process that waits.
        const spawnWindow = (_executable: string, args: string[]) => {
            started.push(args);
            return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
        };
        const shown = setup({ window: 'auto' }, undefined, { hasScreen: () => true, spawnWindow });
        expect(shown.provider.actions().map((action) => action.id)).toEqual(['sign-in', 'open']);
        // No screen, no window to sign in in.
        expect(
            setup({ window: 'auto' }, undefined, { hasScreen: () => false })
                .provider.actions()
                .map((action) => action.id)
        ).toEqual(['open']);
        // Jarvis's own is closed first.
        await run(shown.provider, 'open', { url: `${base}/` });
        await shown.provider.act('sign-in');
        expect(shown.browser.isOpen()).toBe(false);
        expect(shown.browser.status().phase).toBe('signingIn');
        // The profile, and nothing that drives it: no pipe, no port.
        expect(started).toEqual([[`--user-data-dir=${path.join(shown.dataDir, 'profile')}`, '--no-first-run', '--no-default-browser-check']]);
        expect(shown.provider.notices().map((notice) => notice.key)).toEqual(['plugin.browser.signingIn']);
        expect(shown.provider.actions().map((action) => action.id)).toEqual(['close']);
        expect(await run(shown.provider, 'read')).toMatchObject({ isError: true, text: expect.stringContaining('open for the user to sign in') });
        await shown.provider.act('close');
        expect(shown.browser.status().phase).toBe('closed');
        // Then Jarvis opens it again, as before.
        expect((await run(shown.provider, 'open', { url: `${base}/` })).text).toContain('Built by script');
        await shown.browser.close('test');
    });

    it('tells sites it is driven unless plugins.browser.webdriver is off', async () => {
        const told = setup();
        await run(told.provider, 'open', { url: `${base}/` });
        expect(await told.browser.currentPage()!.evaluate(() => (globalThis as unknown as { navigator: { webdriver: boolean } }).navigator.webdriver)).toBe(true);
        await told.browser.close('test');
        const untold = setup({ webdriver: false });
        await run(untold.provider, 'open', { url: `${base}/` });
        expect(await untold.browser.currentPage()!.evaluate(() => (globalThis as unknown as { navigator: { webdriver: boolean } }).navigator.webdriver)).toBe(false);
        expect(untold.provider.notices().map((notice) => notice.key)).toContain('plugin.browser.webdriverOff');
        // Driven all the same.
        expect((await run(untold.provider, 'read')).text).toContain('Built by script');
        await untold.browser.close('test');
    });

    it('casts the tab in use to an open panel, and plays its clicks, text and keys back', async () => {
        const { browser, provider, activity } = setup();
        const panel = new Panel({ logger: quiet, browser, activity, fps: 10 });
        await run(provider, 'open', { url: `${base}/form` });
        const sent: (string | Uint8Array)[] = [];
        let say: (data: string) => void = () => undefined;
        let hangUp: () => void = () => undefined;
        panel.connect({
            send: (data) => void sent.push(data),
            close: () => hangUp(),
            onMessage: (listener) => (say = (data) => listener(data, false)),
            onClose: (listener) => (hangUp = listener),
            buffered: 0
        });
        const messages = () => sent.filter((item): item is string => typeof item === 'string').map((item) => JSON.parse(item) as PanelMessage);
        const state = () =>
            messages()
                .filter((item) => item.type === 'state')
                .at(-1) as Extract<PanelMessage, { type: 'state' }> | undefined;
        const until = async (check: () => boolean | Promise<boolean>) => {
            for (let tries = 0; tries < 100 && !(await check()); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
            expect(await check()).toBe(true);
        };
        // What Jarvis did, then the state with the page's size, and frames (JPEG).
        expect(messages()[0]).toEqual({ type: 'activity', items: [expect.objectContaining({ text: `Opened ${base}/form` })] });
        await until(() => sent.some((item) => typeof item !== 'string') && state()?.viewport !== null && state()?.viewport !== undefined);
        const frame = sent.find((item): item is Uint8Array => typeof item !== 'string')!;
        expect([frame[0], frame[1]]).toEqual([0xff, 0xd8]);
        expect(state()).toMatchObject({ phase: 'open', url: `${base}/form`, title: 'Order', tabs: 1 });
        // Click into Name at its place on the page, type, press Enter: the form is sent.
        const page = browser.currentPage()!;
        const box = (await page.getByRole('textbox', { name: 'Name' }).boundingBox())!;
        say(JSON.stringify({ type: 'click', x: box.x + 5, y: box.y + 5 }));
        await until(
            () =>
                page
                    .evaluate(() => (globalThis as unknown as { document: { activeElement: { getAttribute(name: string): string | null } } }).document.activeElement.getAttribute('name') === 'n')
                    .catch(() => false) as unknown as boolean
        );
        say(JSON.stringify({ type: 'text', text: 'Ann' }));
        await new Promise((resolve) => setTimeout(resolve, 300));
        say(JSON.stringify({ type: 'key', key: 'Enter' }));
        await until(() => state()?.title === 'Done');
        expect(state()!.url).toContain('n=Ann');
        // Nonsense is ignored.
        say('{"type":"key","key":"rm -rf"}');
        say('not json');
        // A tool's action reaches the panel's list.
        await run(provider, 'back');
        await until(() => messages().some((item) => item.type === 'activity' && item.items.at(-1)?.text === 'Went back'));
        hangUp();
        expect(panel.open).toBe(0);
        await panel.stop();
        await browser.close('test');
    });

    it('keeps the sign-ins in sign-ins.json, and puts them back into a new profile', async () => {
        const first = setup();
        await run(first.provider, 'open', { url: `${base}/sign-in` });
        await first.browser.close('test');
        expect(first.browser.status().phase).toBe('closed');
        const file = path.join(first.dataDir, 'sign-ins.json');
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).cookies).toEqual([expect.objectContaining({ name: 'session', value: 'abc123' })]);
        // A new machine: the backup's sign-ins.json, no profile.
        const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-browser-'));
        fs.copyFileSync(file, path.join(fresh, 'sign-ins.json'));
        const second = setup({}, fresh);
        const context = await second.browser.open();
        expect((await context.cookies(base)).map((cookie) => `${cookie.name}=${cookie.value}`)).toEqual(['session=abc123']);
        await second.browser.close('test');
    });
});

describe('the Sign in window on a page (docs/accounts.md)', () => {
    it('opens on the page with Jarvis’s own profile; open already, hands it the page; closes only the window it opened', async () => {
        const started: string[][] = [];
        const children: ChildProcess[] = [];
        const spawnWindow = (_executable: string, args: string[]) => {
            started.push(args);
            const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
            children.push(child);
            return child;
        };
        const { browser, dataDir } = setup({ window: 'auto' }, undefined, { hasScreen: () => true, spawnWindow });
        const page = 'https://accounts.google.com/o/oauth2/v2/auth?state=x';
        const opened = await browser.signIn({ url: page });
        const profile = `--user-data-dir=${path.join(dataDir, 'profile')}`;
        // The profile (not a private window), nothing driving it, and the page last.
        expect(started).toEqual([[profile, '--no-first-run', '--no-default-browser-check', page]]);
        expect(browser.status().phase).toBe('signingIn');
        // Open already: Chromium started again with the profile hands the page to it; closing that closes nothing.
        const again = await browser.signIn({ url: `${page}2` });
        expect(started[1]).toEqual([profile, '--no-first-run', '--no-default-browser-check', `${page}2`]);
        await again.close();
        expect(browser.status().phase).toBe('signingIn');
        await opened.close();
        expect(browser.status().phase).toBe('closed');
        for (const child of children) child.kill();
    });
});
