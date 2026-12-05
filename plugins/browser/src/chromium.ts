import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';

import type { PluginLogger } from '@jarvis/plugin';

import type { BrowserSettings } from './types.ts';

// Jarvis's own Chromium (docs/browser.md): downloaded by playwright-core into the plugin's data folder, started with its
// own profile, and driven over a pipe, so no other program on this machine can drive it. With `keepOpen` it is started
// detached instead, on a port on 127.0.0.1, and attached to, so it outlives Jarvis.
//
// `PLAYWRIGHT_BROWSERS_PATH` is set (to `<data>/chromium`) before playwright-core is first imported: it reads it then.

/**
 * Where the browser is: closed, being downloaded or started, open (Jarvis driving it), open for the owner to sign in
 * (Jarvis not driving it), or failed (`error` says why).
 */
export type BrowserPhase = 'closed' | 'downloading' | 'starting' | 'open' | 'signingIn' | 'failed';

export interface BrowserState {
    phase: BrowserPhase;
    /** The download's progress, 0–100, while downloading. */
    percent: number | null;
    error: string | null;
    /** It failed to start for lack of system libraries (Linux): the command to install them is in the notice. */
    missingLibraries: boolean;
    /** Open: whether its window shows. */
    shown: boolean | null;
    /** Open: attached to one started detached (`keepOpen`). */
    attached: boolean;
}

/** Downloads Chromium, saying how far along it is (0–100). Throws with playwright's words when it fails. */
export type Install = (onProgress: (percent: number) => void) => Promise<void>;

export interface ChromiumOptions {
    logger: PluginLogger;
    /** The plugin's data folder: `chromium/`, `profile/`, `sign-ins.json` and `cdp.json` are in it. */
    dataDir: string;
    settings: () => BrowserSettings;
    /** Its state changed: the Tools screen loads again. */
    changed: () => void;
    /** Its own download (tests). Default: playwright-core's installer, run as a process. */
    install?: Install;
    /** Whether there is a screen to show a window on. Default: a desktop session (Linux), always (macOS, Windows). */
    hasScreen?: () => boolean;
    /** Starts the window to sign in in (tests). Default: Chromium itself, with the profile. */
    spawnWindow?: (executable: string, args: string[]) => ChildProcess;
}

/** The command that installs the libraries Chromium needs on Linux (Jarvis never runs sudo). */
export const INSTALL_DEPS_COMMAND = 'sudo npx playwright install-deps chromium';

/** How long a start may take, and an attach to one left open. */
const START_TIMEOUT_MS = 30_000;
const ATTACH_TIMEOUT_MS = 3_000;

/** Chromium's flags, besides playwright's: an ordinary browser, without first-run screens. */
const ARGS = ['--no-first-run', '--no-default-browser-check'];

/** `plugins.browser.webdriver` off: Chromium doesn't set `navigator.webdriver` while it is driven. */
const NO_WEBDRIVER = '--disable-blink-features=AutomationControlled';

/** The flags for a browser Jarvis drives: `webdriver` off adds the one that keeps `navigator.webdriver` false. */
function drivenArgs(settings: BrowserSettings): string[] {
    return settings.webdriver ? ARGS : [...ARGS, NO_WEBDRIVER];
}

/** The page the browser is on, a dialog it dismissed, and the pages Jarvis opened. */
interface Tabs {
    current: Page | null;
    /** Tabs Jarvis opened itself: only those may it close. */
    opened: WeakSet<Page>;
    /** Dialogs dismissed on each page since the last result (alert, confirm). */
    dialogs: WeakMap<Page, string[]>;
}

export class Chromium {
    private readonly options: ChromiumOptions;
    private readonly logger: PluginLogger;
    private readonly folders: { chromium: string; profile: string; signIns: string; cdp: string };
    private state: BrowserState = { phase: 'closed', percent: null, error: null, missingLibraries: false, shown: null, attached: false };
    private context: BrowserContext | null = null;
    /** Attached (`keepOpen`): the browser it is in. */
    private attachedTo: Browser | null = null;
    private opening: Promise<BrowserContext> | null = null;
    private installing: Promise<void> | null = null;
    private closing = false;
    /** Who else follows its state (the panel), besides `options.changed`. */
    private readonly listeners = new Set<() => void>();
    /** The window open for the owner to sign in, which Jarvis isn't driving. */
    private signInWindow: ChildProcess | null = null;
    readonly tabs: Tabs = { current: null, opened: new WeakSet(), dialogs: new WeakMap() };

    constructor(options: ChromiumOptions) {
        this.options = options;
        this.logger = options.logger;
        const dir = options.dataDir;
        this.folders = { chromium: path.join(dir, 'chromium'), profile: path.join(dir, 'profile'), signIns: path.join(dir, 'sign-ins.json'), cdp: path.join(dir, 'cdp.json') };
    }

    public status(): BrowserState {
        return { ...this.state };
    }

    /** Calls `listener` when its state changes (opened, closed, …); returns how to stop. */
    public onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    public isOpen(): boolean {
        return this.context !== null;
    }

    /** Whether a window can be shown here: Sign in needs one. */
    public canShow(): boolean {
        const window = this.options.settings().window;
        return window === 'shown' || (window === 'auto' && (this.options.hasScreen ?? hasScreen)());
    }

    /**
     * Opens the browser for the owner to sign in, with Jarvis not driving it (Sign in on the Tools screen): Chromium on
     * its own, with the profile, no pipe and no port. A browser Jarvis drives says so to sites (`navigator.webdriver`),
     * and some (Google) refuse to sign in there. Jarvis's own is closed first; its tools wait until this window is
     * closed, then use the profile, signed in.
     *
     * `url`: the page it opens on (Google's consent page, connecting an account: docs/accounts.md), in Jarvis's own
     * profile, so where it is signed in to Google there is nothing to type. Already open, the page opens in it.
     * Returns how to close the window this opened (nothing, when it was open already).
     */
    public async signIn(options: { url?: string } = {}): Promise<{ close(): Promise<void> }> {
        const pages = options.url ? [options.url] : [];
        const start = this.options.spawnWindow ?? ((executable, list) => spawn(executable, list, { stdio: 'ignore' }));
        const profile = `--user-data-dir=${this.folders.profile}`;
        if (this.signInWindow) {
            // Chromium started again with the same profile hands the page to the one running, and exits.
            if (pages.length) start(chromium.executablePath(), [profile, ...ARGS, ...pages]).on('error', () => undefined);
            return { close: async () => undefined };
        }
        await this.install();
        if (this.context) await this.close('to open it for you to sign in');
        const child = start(chromium.executablePath(), [profile, ...ARGS, ...pages]);
        this.signInWindow = child;
        this.set({ phase: 'signingIn', error: null, missingLibraries: false });
        this.logger.info({ pid: child.pid, page: options.url ? new URL(options.url).origin : null }, 'Browser opened for you to sign in, without Jarvis driving it.');
        child.on('error', (error) => {
            if (this.signInWindow !== child) return;
            this.signInWindow = null;
            this.logger.error({ error: error.message }, `The browser couldn’t open for you to sign in: ${error.message}`);
            this.set({ phase: 'failed', error: firstLine(error.message) });
        });
        child.on('exit', () => {
            if (this.signInWindow !== child) return;
            this.signInWindow = null;
            this.logger.info('The browser you signed in with was closed; Jarvis uses the profile from now on.');
            this.set({ phase: 'closed' });
        });
        // Only this window: if it was closed and another opened since, that one stays.
        return { close: async () => (this.signInWindow === child ? this.closeSignIn('the sign-in it was opened for is done') : undefined) };
    }

    /** Downloads Chromium unless it is there. One download at a time; a failure is in the state, and thrown. */
    public install(): Promise<void> {
        this.installing ??= this.download().finally(() => (this.installing = null));
        return this.installing;
    }

    /** The open browser, opened (downloaded first) when it isn't. */
    public open(): Promise<BrowserContext> {
        if (this.context) return Promise.resolve(this.context);
        this.opening ??= this.start().finally(() => (this.opening = null));
        return this.opening;
    }

    /** The tab in use, the browser opened when it isn't. */
    public async page(): Promise<Page> {
        const context = await this.open();
        const current = this.tabs.current;
        if (current && !current.isClosed()) return current;
        const page = context.pages().at(-1) ?? (await context.newPage());
        this.tabs.current = page;
        return page;
    }

    /** The tab in use, or null when the browser isn't open (asking before acting looks without opening it). */
    public currentPage(): Page | null {
        const current = this.tabs.current;
        return this.context && current && !current.isClosed() ? current : null;
    }

    /** Its tabs, in order. */
    public pages(): Page[] {
        return this.context?.pages() ?? [];
    }

    /** A new tab, made the one in use; Jarvis may close it. */
    public async newTab(): Promise<Page> {
        const context = await this.open();
        const page = await context.newPage();
        this.tabs.opened.add(page);
        this.tabs.current = page;
        return page;
    }

    /** The dialogs dismissed on a page since this was last asked. */
    public takeDialogs(page: Page): string[] {
        const list = this.tabs.dialogs.get(page) ?? [];
        this.tabs.dialogs.set(page, []);
        return list;
    }

    /** Closes the browser (Close on the Tools screen): its sign-ins saved first. One left open (`keepOpen`) is closed too. */
    public async close(reason: string): Promise<void> {
        if (this.signInWindow) return this.closeSignIn(reason);
        const context = this.context;
        if (!context) return;
        this.closing = true;
        try {
            await this.saveSignIns();
            if (this.attachedTo) {
                // Closed for real: Browser.close over the protocol, not only a disconnect.
                const session = await this.attachedTo.newBrowserCDPSession();
                await session.send('Browser.close').catch(() => undefined);
                await fs.rm(this.folders.cdp, { force: true });
            } else await context.close();
        } finally {
            this.forget();
            this.closing = false;
        }
        this.logger.info({ reason }, 'Browser closed.');
        this.set({ phase: 'closed' });
    }

    /**
     * Jarvis is stopping: the browser closes with it, its sign-ins saved, unless `keepOpen` (then only Jarvis lets go
     * of it, and attaches again when it starts).
     */
    public async stop(): Promise<void> {
        if (this.signInWindow) {
            if (this.options.settings().keepOpen) this.signInWindow.unref();
            else await this.closeSignIn('Jarvis is stopping');
            return;
        }
        if (!this.context) return;
        if (this.attachedTo && this.options.settings().keepOpen) {
            await this.saveSignIns().catch((error: unknown) => this.logger.warn({ error }, 'The sign-ins couldn’t be saved.'));
            this.closing = true;
            // Disconnecting from a browser connected over the protocol leaves it running.
            await this.attachedTo.close().catch(() => undefined);
            this.forget();
            this.closing = false;
            this.logger.info('Jarvis let go of the browser; it stays open (plugins.browser.keepOpen).');
            return;
        }
        await this.close('Jarvis is stopping');
    }

    /** Closes the window open for signing in (Close, or Jarvis stopping). */
    private async closeSignIn(reason: string): Promise<void> {
        const child = this.signInWindow;
        if (!child) return;
        this.signInWindow = null;
        const exited = new Promise<void>((resolve) => (child.exitCode !== null ? resolve() : child.once('exit', () => resolve())));
        child.kill('SIGTERM');
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
        this.logger.info({ reason }, 'The browser open for you to sign in was closed.');
        this.set({ phase: 'closed' });
    }

    /**
     * Writes the sign-ins (cookies, local storage, IndexedDB) to `sign-ins.json`, mode 600, for the backups
     * (docs/browser.md, Backups). Nothing when the browser isn't open: the file from its last close stands.
     */
    public async saveSignIns(): Promise<void> {
        const context = this.context;
        if (!context) return;
        const state = await context.storageState({ indexedDB: true });
        const temporary = `${this.folders.signIns}.tmp`;
        await fs.writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
        await fs.rename(temporary, this.folders.signIns);
        this.logger.debug({ cookies: state.cookies.length, origins: state.origins.length }, 'Sign-ins saved.');
    }

    //////////////// Downloading ////////////////

    private async download(): Promise<void> {
        if (await exists(chromium.executablePath())) return;
        const started = Date.now();
        this.logger.info({ folder: this.folders.chromium }, 'Downloading Chromium…');
        this.set({ phase: 'downloading', percent: 0, error: null });
        let shown = -1;
        try {
            await (this.options.install ?? playwrightInstall(this.folders.chromium))((percent) => {
                // The screens reload on each change: every 5%.
                if (percent - shown < 5 && percent !== 100) return;
                shown = percent;
                this.set({ percent });
            });
            if (!(await exists(chromium.executablePath()))) throw new Error('The download ended, but Chromium isn’t there.');
        } catch (error) {
            const message = (error as Error).message;
            this.logger.error({ error: message }, `Chromium couldn’t be downloaded: ${message}`);
            this.set({ phase: 'failed', percent: null, error: message });
            throw error;
        }
        this.logger.info({ path: chromium.executablePath(), ms: Date.now() - started }, 'Chromium downloaded.');
        this.set({ phase: 'closed', percent: null });
    }

    //////////////// Starting ////////////////

    private async start(): Promise<BrowserContext> {
        if (this.signInWindow) throw new Error('The browser is open for the user to sign in, without Jarvis. Wait until they close its window, then try again.');
        await this.install();
        const settings = this.options.settings();
        const shown = settings.window === 'shown' || (settings.window === 'auto' && (this.options.hasScreen ?? hasScreen)());
        this.set({ phase: 'starting', error: null, missingLibraries: false });
        try {
            const fresh = !(await exists(path.join(this.folders.profile, 'Default')));
            const context = settings.keepOpen ? await this.attach(shown, settings) : await this.launch(shown, settings);
            this.context = context;
            if (fresh) await this.restoreSignIns(context);
            this.watch(context);
            this.set({ phase: 'open', shown, attached: this.attachedTo !== null });
            this.logger.info({ shown, keepOpen: settings.keepOpen, webdriver: settings.webdriver, attached: this.attachedTo !== null }, `Browser open${shown ? '' : ', without a window'}.`);
            return context;
        } catch (error) {
            this.forget();
            const message = (error as Error).message;
            const missing = /missing (system )?dependencies|shared librar/i.test(message);
            if (missing) this.logger.warn({ command: INSTALL_DEPS_COMMAND }, `Chromium can’t start: this machine lacks libraries it needs. Run ${INSTALL_DEPS_COMMAND}.`);
            else this.logger.error({ error: message }, `The browser couldn’t start: ${message}`);
            this.set({ phase: 'failed', error: firstLine(message), missingLibraries: missing });
            throw error;
        }
    }

    /** Its own process, on a pipe: no port, so no other program can drive it. */
    private launch(shown: boolean, settings: BrowserSettings): Promise<BrowserContext> {
        return chromium.launchPersistentContext(this.folders.profile, {
            headless: !shown,
            // The full Chromium in either case (Chrome's new headless mode), not the headless shell: one download.
            channel: 'chromium',
            // No "controlled by automated test software" bar: an ordinary browser you can use too.
            ignoreDefaultArgs: ['--enable-automation'],
            args: drivenArgs(settings),
            // The window's own size, not a fixed viewport.
            viewport: shown ? null : { width: 1280, height: 900 },
            acceptDownloads: false,
            timeout: START_TIMEOUT_MS
        });
    }

    /** `keepOpen`: the one left open, attached to; else one started detached, on a port, and attached to. */
    private async attach(shown: boolean, settings: BrowserSettings): Promise<BrowserContext> {
        const known = await readJson<{ port: number }>(this.folders.cdp);
        if (known) {
            const browser = await chromium.connectOverCDP(`http://127.0.0.1:${known.port}`, { timeout: ATTACH_TIMEOUT_MS }).catch(() => null);
            if (browser) {
                this.logger.info({ port: known.port }, 'Attached to the browser left open.');
                return this.attached(browser);
            }
        }
        const port = await freePort();
        const child = spawn(
            chromium.executablePath(),
            [`--user-data-dir=${this.folders.profile}`, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', ...drivenArgs(settings), ...(shown ? [] : ['--headless=new'])],
            { detached: true, stdio: 'ignore' }
        );
        child.unref();
        await fs.writeFile(this.folders.cdp, JSON.stringify({ port, pid: child.pid }), { mode: 0o600 });
        this.logger.info({ port, pid: child.pid }, 'Browser started to stay open (plugins.browser.keepOpen), on a port on 127.0.0.1.');
        const until = Date.now() + START_TIMEOUT_MS;
        for (;;) {
            const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: ATTACH_TIMEOUT_MS }).catch((error: Error) => error);
            if (!(browser instanceof Error)) return this.attached(browser);
            if (Date.now() > until) throw browser;
            await new Promise((resolve) => setTimeout(resolve, 300));
        }
    }

    private attached(browser: Browser): BrowserContext {
        this.attachedTo = browser;
        const context = browser.contexts()[0];
        if (!context) throw new Error('The browser left open has no profile window.');
        return context;
    }

    /** A new profile (a new machine, restored from a backup): the sign-ins saved last are put back. */
    private async restoreSignIns(context: BrowserContext): Promise<void> {
        const saved = await readJson<Parameters<BrowserContext['setStorageState']>[0]>(this.folders.signIns);
        if (!saved) return;
        await context.setStorageState(saved);
        this.logger.info('A new profile: the saved sign-ins were put back.');
    }

    /** Dialogs dismissed (and kept for the result), downloads refused, and the browser closed by you seen. */
    private watch(context: BrowserContext): void {
        const watchPage = (page: Page) => {
            page.on('dialog', (dialog) => {
                const list = this.tabs.dialogs.get(page) ?? [];
                list.push(`${dialog.type()}: ${dialog.message()}`.slice(0, 300));
                this.tabs.dialogs.set(page, list);
                this.logger.debug({ type: dialog.type(), url: page.url() }, 'Dialog dismissed.');
                dialog.dismiss().catch(() => undefined);
            });
        };
        for (const page of context.pages()) watchPage(page);
        context.on('page', watchPage);
        // Only the browser in use: a close Jarvis asked for has already let go of it.
        context.on('close', () => {
            if (this.closing || this.context !== context) return;
            this.logger.info('The browser was closed (by you, or it crashed).');
            this.forget();
            this.set({ phase: 'closed' });
        });
        const attached = this.attachedTo;
        attached?.on('disconnected', () => {
            if (this.closing || this.attachedTo !== attached) return;
            this.logger.info('The browser left open was closed.');
            this.forget();
            this.set({ phase: 'closed' });
        });
    }

    private forget(): void {
        this.context = null;
        this.attachedTo = null;
        this.tabs.current = null;
        this.set({ shown: null, attached: false });
    }

    private set(change: Partial<BrowserState>): void {
        this.state = { ...this.state, ...change };
        this.options.changed();
        for (const listener of this.listeners) listener();
    }
}

/** playwright-core's installer, run as a process: `install chromium --no-shell` into `folder`, its percentages read. */
function playwrightInstall(folder: string): Install {
    return (onProgress) =>
        new Promise((resolve, reject) => {
            const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')), 'cli.js');
            const child = spawn(process.execPath, [cli, 'install', 'chromium', '--no-shell'], { env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: folder }, stdio: ['ignore', 'pipe', 'pipe'] });
            let output = '';
            const read = (chunk: Buffer) => {
                const text = chunk.toString();
                output = (output + text).slice(-2000);
                const percents = [...text.matchAll(/(\d{1,3})%/g)].map((match) => Number(match[1]));
                if (percents.length) onProgress(Math.min(100, percents.at(-1)!));
            };
            child.stdout.on('data', read);
            child.stderr.on('data', read);
            child.on('error', reject);
            child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(lastLines(output) || `the installer exited with ${code}`))));
        });
}

/** A desktop session to show a window in: always on macOS and Windows; on Linux, X or Wayland. */
function hasScreen(): boolean {
    if (process.platform !== 'linux') return true;
    return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

async function exists(file: string): Promise<boolean> {
    return fs.access(file).then(
        () => true,
        () => false
    );
}

async function readJson<T>(file: string): Promise<T | null> {
    try {
        return JSON.parse(await fs.readFile(file, 'utf8')) as T;
    } catch {
        return null;
    }
}

/** A free port on 127.0.0.1. */
function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as net.AddressInfo).port;
            server.close(() => resolve(port));
        });
    });
}

function firstLine(text: string): string {
    return (text.split('\n').find((line) => line.trim()) ?? text).trim().slice(0, 300);
}

function lastLines(text: string): string {
    return text.trim().split('\n').slice(-3).join(' ').trim();
}
