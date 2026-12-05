import z from 'zod';
import type { Page } from 'playwright-core';

import type { PluginLogger, PluginSocket } from '@jarvis/plugin';

import type { Activity, ActivityItem } from './activity.ts';
import type { BrowserPhase, Chromium } from './chromium.ts';

// The Browser panel's server side (docs/browser.md, Seeing it from the browser you are in): the tab in use as JPEG
// frames to the screens that have the panel open, and their clicks, scrolls, keys and text played back into it. Frames
// are made only while a panel is open.

/** What a screen sends: the owner using the browser through the panel. Coordinates are the page's, in CSS pixels. */
export const PanelInputSchema = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('click'),
        x: z.number().min(0).max(20_000),
        y: z.number().min(0).max(20_000),
        button: z.enum(['left', 'right', 'middle']).optional(),
        count: z.int().min(1).max(3).optional()
    }),
    z.object({ type: z.literal('wheel'), x: z.number().min(0).max(20_000), y: z.number().min(0).max(20_000), dx: z.number().min(-10_000).max(10_000), dy: z.number().min(-10_000).max(10_000) }),
    z.object({ type: z.literal('key'), key: z.string().regex(/^(?:(?:Control|Shift|Alt|Meta)\+){0,3}[A-Za-z0-9]{1,12}$/) }),
    z.object({ type: z.literal('text'), text: z.string().min(1).max(2000) }),
    z.object({ type: z.literal('navigate'), url: z.string().trim().min(1).max(2000) }),
    z.object({ type: z.literal('back') }),
    z.object({ type: z.literal('open') })
]);

export type PanelInput = z.infer<typeof PanelInputSchema>;

/** What the panel is told besides the frames (binary JPEG): where the browser is, and what Jarvis did. */
export type PanelMessage =
    { type: 'state'; phase: BrowserPhase; url: string | null; title: string | null; viewport: { width: number; height: number } | null; tabs: number } | { type: 'activity'; items: ActivityItem[] };

export interface PanelOptions {
    logger: PluginLogger;
    browser: Chromium;
    activity: Activity;
    /** Frames a second, at most. */
    fps?: number;
}

/** Bytes waiting on a screen's socket above which it is sent no frames until it catches up (a slow phone). */
const BACKLOG_MAX = 2 * 1024 * 1024;
/** How often the tab in use, its address and title are checked while a panel is open. */
const SYNC_MS = 1000;
const NAVIGATION_TIMEOUT_MS = 30_000;

export class Panel {
    private readonly options: PanelOptions;
    private readonly logger: PluginLogger;
    private readonly sockets = new Set<PluginSocket>();
    /** The page being cast, and its size as the frames say. */
    private casting: Page | null = null;
    private viewport: { width: number; height: number } | null = null;
    private lastState = '';
    private stopFollowing: (() => void) | null = null;
    private syncing: Promise<void> = Promise.resolve();

    constructor(options: PanelOptions) {
        this.options = options;
        this.logger = options.logger;
    }

    /** A screen opened the panel: it is told the state and what Jarvis did, then gets frames. */
    public connect(socket: PluginSocket): void {
        this.sockets.add(socket);
        this.logger.debug({ panels: this.sockets.size }, 'Browser panel opened.');
        socket.onMessage((data, binary) => {
            if (!binary) void this.input(String(data));
        });
        socket.onClose(() => {
            this.sockets.delete(socket);
            this.logger.debug({ panels: this.sockets.size }, 'Browser panel closed.');
            if (this.sockets.size === 0) void this.unfollow();
        });
        socket.send(JSON.stringify({ type: 'activity', items: this.options.activity.list() } satisfies PanelMessage));
        this.lastState = '';
        if (this.sockets.size === 1) this.follow();
        else this.sync();
    }

    /** Jarvis is stopping: the panels are closed. */
    public async stop(): Promise<void> {
        for (const socket of this.sockets) socket.close();
        this.sockets.clear();
        await this.unfollow();
    }

    /** How many screens have it open (tests). */
    public get open(): number {
        return this.sockets.size;
    }

    //////////////// Following the browser ////////////////

    private follow(): void {
        const offChange = this.options.browser.onChange(() => this.sync());
        const offActivity = this.options.activity.onAdd((items) => this.broadcast({ type: 'activity', items }));
        const timer = setInterval(() => this.sync(), SYNC_MS);
        this.stopFollowing = () => {
            offChange();
            offActivity();
            clearInterval(timer);
        };
        this.sync();
    }

    private async unfollow(): Promise<void> {
        this.stopFollowing?.();
        this.stopFollowing = null;
        await this.syncing;
        await this.uncast();
    }

    /** The tab in use cast (another one: the cast moves), and the state sent when it changed. One at a time. */
    private sync(): void {
        this.syncing = this.syncing.then(async () => {
            if (this.sockets.size === 0) return;
            const page = this.options.browser.currentPage();
            if (page !== this.casting) {
                await this.uncast();
                if (page) await this.cast(page);
            }
            await this.sendState(page);
        });
    }

    private async cast(page: Page): Promise<void> {
        this.casting = page;
        try {
            await page.screencast.start({
                quality: 60,
                fps: this.options.fps ?? 5,
                onFrame: ({ data, viewportWidth, viewportHeight }) => {
                    if (this.viewport?.width !== viewportWidth || this.viewport?.height !== viewportHeight) {
                        this.viewport = { width: viewportWidth, height: viewportHeight };
                        this.sync();
                    }
                    for (const socket of this.sockets) if (socket.buffered < BACKLOG_MAX) socket.send(data);
                }
            });
        } catch (error) {
            this.logger.debug({ error: (error as Error).message }, 'The tab couldn’t be cast to the Browser panel.');
            this.casting = null;
        }
    }

    private async uncast(): Promise<void> {
        const page = this.casting;
        this.casting = null;
        this.viewport = null;
        if (page && !page.isClosed()) await page.screencast.stop().catch(() => undefined);
    }

    private async sendState(page: Page | null): Promise<void> {
        const state: PanelMessage = {
            type: 'state',
            phase: this.options.browser.status().phase,
            url: page?.url() ?? null,
            title: page ? await page.title().catch(() => null) : null,
            viewport: page ? this.viewport : null,
            tabs: this.options.browser.pages().length
        };
        const text = JSON.stringify(state);
        if (text === this.lastState) return;
        this.lastState = text;
        for (const socket of this.sockets) socket.send(text);
    }

    private broadcast(message: PanelMessage): void {
        const text = JSON.stringify(message);
        for (const socket of this.sockets) socket.send(text);
    }

    //////////////// The owner's input ////////////////

    /** A click, scroll, key or text from a panel, played into the tab in use. Logged without what was typed. */
    private async input(raw: string): Promise<void> {
        let input: PanelInput;
        try {
            input = PanelInputSchema.parse(JSON.parse(raw));
        } catch {
            return;
        }
        const browser = this.options.browser;
        try {
            if (input.type === 'open') {
                await browser.page();
                return this.sync();
            }
            const page = browser.currentPage();
            if (!page) return;
            switch (input.type) {
                case 'click':
                    await page.mouse.click(input.x, input.y, { button: input.button ?? 'left', clickCount: input.count ?? 1 });
                    break;
                case 'wheel':
                    await page.mouse.move(input.x, input.y);
                    await page.mouse.wheel(input.dx, input.dy);
                    break;
                case 'key':
                    await page.keyboard.press(input.key);
                    break;
                case 'text':
                    await page.keyboard.insertText(input.text);
                    break;
                case 'navigate': {
                    // Yours to go anywhere, as in the window: the address check is for the model.
                    const url = /^[a-z][a-z0-9+.-]*:/i.test(input.url) ? input.url : `https://${input.url}`;
                    if (!/^https?:/i.test(url)) return;
                    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
                    break;
                }
                case 'back':
                    await page.goBack({ timeout: NAVIGATION_TIMEOUT_MS });
                    break;
            }
            this.logger.debug(
                { input: input.type, ...(input.type === 'text' ? { chars: input.text.length } : {}), ...(input.type === 'key' ? { key: input.key } : {}) },
                'You used the browser from the panel.'
            );
        } catch (error) {
            this.logger.debug({ input: input.type, error: (error as Error).message }, 'The panel’s input couldn’t be played.');
        }
        this.sync();
    }
}
