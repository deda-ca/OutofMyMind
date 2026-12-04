// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import AndroidPage from '../src/pages/android/AndroidPage.vue';
import { applyMessage, connect, initialView, phaseOf, tapMessage, WARNING_LIMIT } from '../src/pages/android/android-view.ts';
import { fakeBridge, parseMessage, shellBridge } from '../src/pages/android/bridge.ts';

// The `/android` page (docs/android.md, The screen and the bridge): its state from the shell's messages, what its
// buttons send, the note without a shell, and its route open without signing in.

function started() {
    const bridge = fakeBridge();
    const view = initialView(true);
    connect(view, bridge);
    return { bridge, view };
}

const conversation = { id: 4, title: 'Groceries' };

describe('the page and the shell', () => {
    it('asks for the state on load, and waits for the shell', () => {
        const { bridge, view } = started();
        expect(bridge.sent).toEqual([{ type: 'state?' }]);
        expect(view.shell).toBe('waiting');
        expect(phaseOf(view)).toBe('connecting');
    });

    it('goes asleep → awake → hearing → heard → reply written → done', () => {
        const { bridge, view } = started();
        bridge.receive({ type: 'shell', connection: 'connected', awake: false, activity: 'idle', version: '2.1.0' });
        bridge.receive({ type: 'welcome', device: { id: 1, name: 'Pixel 6' }, mode: 'button', awake: false, appVersion: null, conversation, messages: [{ id: 1, role: 'user', text: 'Hi' }] });
        expect(view.shell).toBe('here');
        expect(phaseOf(view)).toBe('asleep');
        expect(view.title).toBe('Groceries');
        expect(view.messages).toHaveLength(1);
        expect(view.device).toBe('Pixel 6');
        expect(view.version).toBe('2.1.0');

        // A tap wakes it (the shell decides); the server's state follows.
        expect(tapMessage(view)).toEqual({ type: 'press' });
        bridge.receive({ type: 'state', state: 'conversation', nameOnly: false, followUpEndsAt: null, mode: 'button', awake: true, key: '' });
        expect(phaseOf(view)).toBe('listening');

        bridge.receive({ type: 'speech', on: true });
        bridge.receive({ type: 'hearing', text: 'add eggs' });
        expect(view.speech).toBe(true);
        expect(view.hearing).toBe('add eggs');

        bridge.receive({ type: 'heard', text: 'add eggs to the list', use: 'request', recording: 9, speaker: null });
        expect(view.hearing).toBe('');
        expect(view.heard).toBe('add eggs to the list');
        expect(phaseOf(view)).toBe('thinking');

        bridge.receive({ type: 'reply', conversation: 4, text: 'Added', done: false });
        bridge.receive({ type: 'reply', conversation: 4, text: 'Added **eggs**.', done: false });
        expect(view.reply).toBe('Added **eggs**.');
        expect(phaseOf(view)).toBe('thinking');

        bridge.receive({ type: 'say', begin: { seq: 1, text: 'Added eggs.' } });
        expect(phaseOf(view)).toBe('speaking');
        // A tap while it speaks stops it.
        expect(tapMessage(view)).toEqual({ type: 'control', action: 'stop' });

        bridge.receive({ type: 'reply', conversation: 4, text: 'Added **eggs**.', done: true });
        expect(view.replyDone).toBe(true);
        bridge.receive({ type: 'shell', activity: 'listening' });
        expect(phaseOf(view)).toBe('listening');

        // The next conversation has the reply: the words heard and the reply give way to it.
        bridge.receive({
            type: 'conversation',
            conversation,
            messages: [
                { id: 1, role: 'user', text: 'Hi' },
                { id: 2, role: 'user', text: 'add eggs to the list' },
                { id: 3, role: 'assistant', text: 'Added **eggs**.' }
            ]
        });
        expect(view.messages).toHaveLength(3);
        expect(view.reply).toBe('');
        expect(view.heard).toBe('');

        bridge.receive({ type: 'asleep', why: 'dismissed' });
        expect(phaseOf(view)).toBe('asleep');
        expect(view.speech).toBe(false);
    });

    it('settles to listening when the reply is done without being said', () => {
        const { bridge, view } = started();
        bridge.receive({ type: 'shell', connection: 'connected', awake: true, activity: 'listening' });
        bridge.receive({ type: 'heard', text: 'what time is it', use: 'request', recording: null, speaker: null });
        bridge.receive({ type: 'reply', conversation: 4, text: 'Noon.', done: true });
        expect(phaseOf(view)).toBe('listening');
    });

    it('keeps the words of a command out of the request', () => {
        const { bridge, view } = started();
        bridge.receive({ type: 'shell', connection: 'connected', awake: true });
        bridge.receive({ type: 'hearing', text: 'stop' });
        bridge.receive({ type: 'heard', text: 'stop', use: 'command', recording: null, speaker: null });
        expect(view.hearing).toBe('');
        expect(view.heard).toBe('');
    });

    it('shows a question until it is answered, and sends the answer', () => {
        const { bridge, view } = started();
        bridge.receive({ type: 'ask', id: 'call_1', text: 'Send the mail to Bob' });
        expect(view.ask).toEqual({ id: 'call_1', text: 'Send the mail to Bob' });
        // Another question's answer doesn't take it down.
        bridge.receive({ type: 'answered', id: 'call_0', yes: true });
        expect(view.ask).not.toBeNull();
        bridge.receive({ type: 'answered', id: 'call_1', yes: true });
        expect(view.ask).toBeNull();
    });

    it('follows the shell’s connection', () => {
        const { bridge, view } = started();
        bridge.receive({ type: 'shell', connection: 'connecting', awake: false });
        expect(phaseOf(view)).toBe('connecting');
        expect(tapMessage(view)).toEqual({ type: 'press' });
        bridge.receive({ type: 'shell', connection: 'connected' });
        expect(phaseOf(view)).toBe('asleep');
        bridge.receive({ type: 'shell', connection: 'removed' });
        expect(phaseOf(view)).toBe('removed');
        expect(tapMessage(view)).toBeNull();
    });

    it('takes the shell’s update, version, ringing and conversation', () => {
        const { bridge, view } = started();
        bridge.receive({
            type: 'shell',
            update: '2.2.0',
            ringing: { id: 'a1', kind: 'alarm', title: 'Wake up' },
            conversation: { name: 'Plans', messages: [{ id: 5, role: 'assistant', text: 'Hello' }] }
        });
        expect(view.update).toBe('2.2.0');
        expect(view.ringing?.title).toBe('Wake up');
        expect(view.title).toBe('Plans');
        expect(view.messages).toHaveLength(1);
        bridge.receive({ type: 'shell', update: true, ringing: null });
        expect(view.update).toBe('');
        expect(view.ringing).toBeNull();
        bridge.receive({ type: 'shell', update: null });
        expect(view.update).toBeNull();
    });

    it('keeps the last few warnings', () => {
        const view = initialView(true);
        for (let index = 0; index < 5; index++) applyMessage(view, { type: 'warning', key: 'api.listen.phraseFailed', params: { reason: String(index) } });
        expect(view.warnings).toHaveLength(WARNING_LIMIT);
        expect(view.warnings.at(-1)?.params).toEqual({ reason: '4' });
    });

    it('ignores what isn’t a message', () => {
        expect(parseMessage('nonsense')).toBeNull();
        expect(parseMessage('{"no":"type"}')).toBeNull();
        expect(parseMessage('{"type":"hearing","text":"hi"}')).toEqual({ type: 'hearing', text: 'hi' });
    });
});

describe('the bridge', () => {
    it('posts JSON to the shell and reads its messages', () => {
        const posted: string[] = [];
        const shell = { postMessage: (data: string) => void posted.push(data), onmessage: null as ((event: { data: unknown }) => void) | null };
        const bridge = shellBridge({ jarvis: shell });
        expect(bridge).not.toBeNull();
        const received: unknown[] = [];
        const stop = bridge!.listen((message) => received.push(message));
        bridge!.send({ type: 'answer', id: 'call_1', yes: false });
        expect(posted).toEqual(['{"type":"answer","id":"call_1","yes":false}']);
        shell.onmessage?.({ data: '{"type":"speech","on":true}' });
        shell.onmessage?.({ data: 'garbage' });
        expect(received).toEqual([{ type: 'speech', on: true }]);
        stop();
        expect(shell.onmessage).toBeNull();
    });

    it('is none in a normal browser', () => {
        expect(shellBridge({})).toBeNull();
        const view = initialView(false);
        connect(view, null);
        expect(view.shell).toBe('none');
    });
});

describe('the page', () => {
    let app: App | null = null;
    let host: HTMLElement | null = null;

    afterEach(() => {
        app?.unmount();
        host?.remove();
        app = host = null;
        delete (window as { jarvis?: unknown }).jarvis;
    });

    function mount() {
        host = document.createElement('div');
        document.body.append(host);
        app = createApp(AndroidPage);
        app.mount(host);
        return host;
    }

    it('says to open it in the app without a shell', () => {
        const root = mount();
        expect(root.textContent).toContain('Open this page in the Jarvis app on your phone.');
        expect(root.querySelector('.android-button')).toBeNull();
    });

    it('shows the button and sends what it is pressed for, in the app', async () => {
        const posted: string[] = [];
        const shell = { postMessage: (data: string) => void posted.push(data), onmessage: null as ((event: { data: unknown }) => void) | null };
        (window as { jarvis?: unknown }).jarvis = shell;
        const root = mount();
        expect(posted).toEqual(['{"type":"state?"}']);
        shell.onmessage?.({ data: JSON.stringify({ type: 'shell', connection: 'connected', awake: false, activity: 'idle' }) });
        await nextTick();
        expect(root.textContent).toContain('Asleep: tap or double-press your headset');
        root.querySelector<HTMLButtonElement>('.android-button')!.click();
        expect(posted.at(-1)).toBe('{"type":"press"}');
        shell.onmessage?.({ data: JSON.stringify({ type: 'ask', id: 'call_2', text: 'Delete the list' }) });
        await nextTick();
        const yes = [...root.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Yes');
        yes!.click();
        expect(posted.at(-1)).toBe('{"type":"answer","id":"call_2","yes":true}');
    });
});

describe('the route', () => {
    it('needs no sign-in and has no app layout', async () => {
        const { router } = await import('../src/router.ts');
        const route = router.resolve('/android');
        expect(route.name).toBe('android');
        expect(route.matched).toHaveLength(1);
        expect(route.matched.some((record) => record.meta.signedIn)).toBe(false);
    });

    it('opens without asking the server who is signed in', async () => {
        const { router } = await import('../src/router.ts');
        const calls: unknown[] = [];
        const fetch = globalThis.fetch;
        globalThis.fetch = ((...args: unknown[]) => {
            calls.push(args);
            return Promise.reject(new Error('no server'));
        }) as typeof globalThis.fetch;
        try {
            await router.push('/android');
            expect(router.currentRoute.value.name).toBe('android');
            expect(calls).toEqual([]);
        } finally {
            globalThis.fetch = fetch;
        }
    });
});
