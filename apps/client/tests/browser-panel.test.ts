// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import BrowserPanel from '@jarvis/plugin-browser/client';

// The Browser panel (docs/browser.md, Seeing it from the browser you are in), with a fake socket: frames shown, clicks
// placed on the page at its own size, keys and text sent, and Open when the browser is closed.

let app: App | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
    // jsdom has no object URLs.
    URL.createObjectURL = vi.fn(() => 'blob:frame');
    URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
    app?.unmount();
    host?.remove();
    app = host = null;
});

interface FakeSocket {
    readyState: number;
    sent: Record<string, unknown>[];
    send(data: string): void;
    close(): void;
    onopen: (() => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onclose: (() => void) | null;
}

async function mount(): Promise<{ socket: FakeSocket; root: HTMLElement; tell: (message: Record<string, unknown>) => Promise<void> }> {
    const socket: FakeSocket = {
        readyState: WebSocket.OPEN,
        sent: [],
        send: (data) => void socket.sent.push(JSON.parse(data) as Record<string, unknown>),
        close: () => undefined,
        onopen: null,
        onmessage: null,
        onclose: null
    };
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(BrowserPanel, { t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key), connect: async () => socket as unknown as WebSocket });
    app.mount(host);
    await nextTick();
    await nextTick();
    socket.onopen!();
    const tell = async (message: Record<string, unknown>) => {
        socket.onmessage!({ data: JSON.stringify(message) });
        await nextTick();
    };
    return { socket, root: host, tell };
}

describe('the Browser panel', () => {
    it('shows the page as it comes, and sends clicks at the page’s own size, keys and text', async () => {
        const { socket, root, tell } = await mount();
        await tell({ type: 'activity', items: [{ at: '2026-12-03T12:00:00.000Z', text: 'Opened https://example.com/' }] });
        await tell({ type: 'state', phase: 'open', url: 'https://example.com/', title: 'Example', viewport: { width: 1000, height: 500 }, tabs: 1 });
        // No frame yet: nothing to click on.
        expect(root.querySelector('img')).toBeNull();
        socket.onmessage!({ data: new ArrayBuffer(4) });
        await nextTick();
        const image = root.querySelector('img')!;
        expect(image.getAttribute('src')).toBe('blob:frame');
        expect((root.querySelector('input[inputmode=url]') as HTMLInputElement).value).toBe('https://example.com/');
        expect(root.textContent).toContain('Opened https://example.com/');
        // Shown at 100×50: a click at its middle is the page's middle.
        image.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 50, right: 100, bottom: 50, x: 0, y: 0, toJSON: () => ({}) });
        image.dispatchEvent(new MouseEvent('click', { clientX: 50, clientY: 25, bubbles: true, detail: 1 }));
        expect(socket.sent.at(-1)).toEqual({ type: 'click', x: 500, y: 250, button: 'left', count: 1 });
        const screen = root.querySelector('.browser-screen')!;
        const press = (init: KeyboardEventInit) => screen.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
        press({ key: 'a' });
        expect(socket.sent.at(-1)).toEqual({ type: 'text', text: 'a' });
        press({ key: 'Enter' });
        expect(socket.sent.at(-1)).toEqual({ type: 'key', key: 'Enter' });
        press({ key: 'a', ctrlKey: true });
        expect(socket.sent.at(-1)).toEqual({ type: 'key', key: 'Control+a' });
        const sentBefore = socket.sent.length;
        press({ key: 'Shift' });
        expect(socket.sent.length).toBe(sentBefore);
    });

    it('offers Open while the browser is closed, and says when it is open for signing in', async () => {
        const { socket, root, tell } = await mount();
        await tell({ type: 'state', phase: 'closed', url: null, title: null, viewport: null, tabs: 0 });
        expect(root.textContent).toContain('plugin.browser.panelClosed');
        const open = [...root.querySelectorAll('button')].find((button) => button.textContent?.includes('plugin.browser.open'))!;
        open.click();
        expect(socket.sent.at(-1)).toEqual({ type: 'open' });
        await tell({ type: 'state', phase: 'signingIn', url: null, title: null, viewport: null, tabs: 0 });
        expect(root.textContent).toContain('plugin.browser.signingIn');
    });
});
