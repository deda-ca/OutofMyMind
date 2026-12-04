// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import AndroidPage from '../src/pages/android/AndroidPage.vue';
import { applyMessage, connect, initialView, phaseOf, problemText, tapMessage, wordsOf } from '../src/pages/android/android-view.ts';
import { fakeBridge, parseMessage, shellBridge, type ShellState } from '../src/pages/android/bridge.ts';

// The `/android` page (docs/android.md, The page as built): its state from the shell's messages, what its buttons send,
// the note without a shell, and its route open without signing in.

function started() {
    const bridge = fakeBridge();
    const view = initialView(true);
    connect(view, bridge);
    return { bridge, view };
}

/** A whole `shell` message, as the shell sends it: every field, every time. */
function shell(fields: Partial<ShellState> = {}): ShellState {
    return {
        type: 'shell',
        connection: 'connected',
        awake: false,
        activity: 'idle',
        hearing: '',
        heard: '',
        reply: '',
        conversation: null,
        ask: null,
        problem: null,
        update: null,
        version: '2.1.0',
        ringing: null,
        ...fields
    };
}

const conversation = { id: 4, title: 'Groceries' };

describe('the page and the shell', () => {
    it('asks for the state on load, and waits for the shell', () => {
        const { bridge, view } = started();
        expect(bridge.sent).toEqual([{ type: 'state?' }]);
        expect(view.shell).toBe('waiting');
        expect(phaseOf(view)).toBe('connecting');
    });

    it('goes asleep → awake → hearing → heard → reply written → done, from the shell’s state', () => {
        const { bridge, view } = started();
        const said = { id: 1, role: 'user' as const, text: 'Hi', device: null };
        bridge.receive(shell({ conversation: { ...conversation, messages: [said] } }));
        expect(view.shell).toBe('here');
        expect(phaseOf(view)).toBe('asleep');
        expect(view.conversation?.title).toBe('Groceries');
        expect(view.version).toBe('2.1.0');

        // A tap is the press, whatever Jarvis is doing: the shell wakes, sleeps or stops it speaking.
        expect(tapMessage(view)).toEqual({ type: 'press' });
        bridge.receive(shell({ awake: true, activity: 'listening', conversation: { ...conversation, messages: [said] } }));
        expect(phaseOf(view)).toBe('listening');

        bridge.receive({ type: 'speech', on: true });
        bridge.receive(shell({ awake: true, activity: 'listening', hearing: 'add eggs', conversation: { ...conversation, messages: [said] } }));
        expect(view.speech).toBe(true);
        expect(wordsOf(view).hearing).toBe('add eggs');

        bridge.receive(shell({ awake: true, activity: 'thinking', heard: 'add eggs to the list', conversation: { ...conversation, messages: [said] } }));
        expect(wordsOf(view)).toEqual({ hearing: '', heard: 'add eggs to the list', reply: '' });
        expect(phaseOf(view)).toBe('thinking');

        bridge.receive(shell({ awake: true, activity: 'thinking', heard: 'add eggs to the list', reply: 'Added **eggs**.', conversation: { ...conversation, messages: [said] } }));
        expect(wordsOf(view).reply).toBe('Added **eggs**.');

        bridge.receive(shell({ awake: true, activity: 'speaking', heard: 'add eggs to the list', reply: 'Added **eggs**.', conversation: { ...conversation, messages: [said] } }));
        expect(phaseOf(view)).toBe('speaking');
        expect(tapMessage(view)).toEqual({ type: 'press' });

        // Done: the conversation has the request and the reply, so the words under the button give way to them.
        const messages = [
            said,
            { id: 2, role: 'user' as const, text: 'add eggs to the list', device: { name: 'Pixel 6' } },
            { id: 3, role: 'assistant' as const, text: 'Added **eggs**.', device: null }
        ];
        bridge.receive(shell({ awake: true, activity: 'listening', heard: 'add eggs to the list', reply: 'Added **eggs**.', conversation: { ...conversation, messages } }));
        expect(phaseOf(view)).toBe('listening');
        expect(view.conversation?.messages).toHaveLength(3);
        expect(wordsOf(view)).toEqual({ hearing: '', heard: '', reply: '' });

        bridge.receive({ type: 'asleep', why: 'dismissed' });
        bridge.receive(shell({ conversation: { ...conversation, messages } }));
        expect(phaseOf(view)).toBe('asleep');
        expect(view.speech).toBe(false);
    });

    it('replaces the state whole with each shell message', () => {
        const { bridge, view } = started();
        bridge.receive(shell({ awake: true, activity: 'thinking', reply: 'Half', ask: { id: 'call_1', text: 'Send it' }, update: '2.2.0', ringing: { id: 's:1:2', kind: 'timer', title: 'Tea' } }));
        expect(view.ask?.id).toBe('call_1');
        expect(view.update).toBe('2.2.0');
        bridge.receive(shell());
        expect(view.awake).toBe(false);
        expect(view.activity).toBe('idle');
        expect(view.reply).toBe('');
        expect(view.ask).toBeNull();
        expect(view.update).toBeNull();
        expect(view.ringing).toBeNull();
    });

    it('lets the shell win over the socket’s messages once it has spoken', () => {
        const { bridge, view } = started();
        bridge.receive(shell({ awake: true, activity: 'listening' }));
        // The socket's copies of what `shell` carries are left to it.
        bridge.receive({ type: 'reply', conversation: 4, text: 'Hello', done: false });
        bridge.receive({ type: 'say', begin: { seq: 1, text: 'Hello' } });
        bridge.receive({ type: 'ask', id: 'call_9', text: 'Delete it' });
        expect(view.reply).toBe('');
        expect(view.activity).toBe('listening');
        expect(view.ask).toBeNull();
        // What it doesn't carry is still taken.
        bridge.receive({ type: 'speech', on: true });
        bridge.receive({ type: 'welcome', device: { id: 1, name: 'Pixel 6' }, mode: 'button', awake: false, appVersion: null, conversation: null, messages: [] });
        expect(view.speech).toBe(true);
        expect(view.device).toBe('Pixel 6');
    });

    it('builds the state from the socket alone before the shell’s state comes', () => {
        const { bridge, view } = started();
        bridge.receive({ type: 'welcome', device: { id: 1, name: 'Pixel 6' }, mode: 'button', awake: false, appVersion: null, conversation, messages: [{ id: 1, role: 'user', text: 'Hi' }] });
        expect(phaseOf(view)).toBe('asleep');
        expect(view.conversation?.messages).toHaveLength(1);
        bridge.receive({ type: 'state', state: 'conversation', nameOnly: false, followUpEndsAt: null, mode: 'button', awake: true, key: '' });
        expect(phaseOf(view)).toBe('listening');
        bridge.receive({ type: 'hearing', text: 'add eggs' });
        bridge.receive({ type: 'heard', text: 'add eggs', use: 'request', recording: 9, speaker: null });
        expect(view.hearing).toBe('');
        expect(phaseOf(view)).toBe('thinking');
        bridge.receive({ type: 'reply', conversation: 4, text: 'Added.', done: false });
        bridge.receive({ type: 'say', begin: { seq: 1, text: 'Added.' } });
        expect(phaseOf(view)).toBe('speaking');
        bridge.receive({ type: 'reply', conversation: 4, text: 'Added.', done: true });
        bridge.receive({ type: 'playback', action: 'stop' });
        expect(phaseOf(view)).toBe('listening');
        bridge.receive({ type: 'ask', id: 'call_1', text: 'Send the mail to Bob' });
        bridge.receive({ type: 'answered', id: 'call_0', yes: true });
        expect(view.ask).not.toBeNull();
        bridge.receive({ type: 'answered', id: 'call_1', yes: true });
        expect(view.ask).toBeNull();
        bridge.receive({ type: 'warning', key: 'api.listen.phraseFailed', params: {} });
        expect(view.problem).toEqual({ key: 'api.listen.phraseFailed', params: {} });
    });

    it('keeps a warning’s params from the socket, under the shell’s state, and shows them filled in', () => {
        const { bridge, view } = started();
        bridge.receive(shell());
        bridge.receive({ type: 'warning', key: 'api.engine.notRunning', params: { name: 'audio.cpp' } });
        bridge.receive(shell({ problem: 'api.engine.notRunning' }));
        expect(view.problem).toEqual({ key: 'api.engine.notRunning', params: { name: 'audio.cpp' } });
        expect(problemText(view.problem!)).toBe('audio.cpp is not running. Start it on AI → Engines.');
        bridge.receive(shell());
        expect(view.problem).toBeNull();
    });

    it('shows a question until it is answered', () => {
        const { bridge, view } = started();
        bridge.receive(shell({ ask: { id: 'call_1', text: 'Send the mail to Bob' } }));
        expect(view.ask).toEqual({ id: 'call_1', text: 'Send the mail to Bob' });
        bridge.receive(shell());
        expect(view.ask).toBeNull();
    });

    it('follows the shell’s connection', () => {
        const { bridge, view } = started();
        bridge.receive(shell({ connection: 'connecting' }));
        expect(phaseOf(view)).toBe('connecting');
        expect(tapMessage(view)).toEqual({ type: 'press' });
        bridge.receive(shell({ connection: 'connected' }));
        expect(phaseOf(view)).toBe('asleep');
        bridge.receive(shell({ connection: 'removed', problem: 'This phone was removed from Jarvis: pair again' }));
        expect(phaseOf(view)).toBe('removed');
        expect(tapMessage(view)).toBeNull();
    });

    it('shows a problem by its key, or the shell’s words as they are', () => {
        expect(problemText('api.listen.phraseFailed')).not.toBe('api.listen.phraseFailed');
        expect(problemText('api.listen.phraseFailed')).toContain('couldn’t be made out');
        expect(problemText('The microphone was refused')).toBe('The microphone was refused');
        expect(problemText('api.no.suchKey')).toBe('api.no.suchKey');
    });

    it('ignores what isn’t a message', () => {
        expect(parseMessage('nonsense')).toBeNull();
        expect(parseMessage('{"no":"type"}')).toBeNull();
        expect(parseMessage('{"type":"hearing","text":"hi"}')).toEqual({ type: 'hearing', text: 'hi' });
        const view = initialView(true);
        applyMessage(view, { type: 'something-new' } as never);
        expect(view.shell).toBe('here');
    });
});

describe('the bridge', () => {
    it('posts JSON to the shell and reads its messages', () => {
        const posted: string[] = [];
        const jarvis = { postMessage: (data: string) => void posted.push(data), onmessage: null as ((event: { data: unknown }) => void) | null };
        const bridge = shellBridge({ jarvis });
        expect(bridge).not.toBeNull();
        const received: unknown[] = [];
        const stop = bridge!.listen((message) => received.push(message));
        bridge!.send({ type: 'answer', id: 'call_1', yes: false });
        expect(posted).toEqual(['{"type":"answer","id":"call_1","yes":false}']);
        jarvis.onmessage?.({ data: '{"type":"speech","on":true}' });
        jarvis.onmessage?.({ data: 'garbage' });
        expect(received).toEqual([{ type: 'speech', on: true }]);
        stop();
        expect(jarvis.onmessage).toBeNull();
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
        vi.unstubAllGlobals();
    });

    function mount() {
        host = document.createElement('div');
        document.body.append(host);
        app = createApp(AndroidPage);
        app.mount(host);
        return host;
    }

    function inApp() {
        const posted: string[] = [];
        const jarvis = { postMessage: (data: string) => void posted.push(data), onmessage: null as ((event: { data: unknown }) => void) | null };
        (window as { jarvis?: unknown }).jarvis = jarvis;
        const root = mount();
        const receive = async (message: unknown) => {
            jarvis.onmessage?.({ data: JSON.stringify(message) });
            await nextTick();
        };
        const button = (text: string) => [...root.querySelectorAll('button')].find((each) => each.textContent?.trim() === text);
        return { posted, root, receive, button };
    }

    it('says to open it in the app without a shell', () => {
        const root = mount();
        expect(root.textContent).toContain('Open this page in the Jarvis app on your phone.');
        expect(root.querySelector('.android-button')).toBeNull();
    });

    it('shows the button and sends what it is pressed for, in the app', async () => {
        const { posted, root, receive, button } = inApp();
        expect(posted).toEqual(['{"type":"state?"}']);
        await receive(shell());
        expect(root.textContent).toContain('Asleep: tap or double-press your headset');
        root.querySelector<HTMLButtonElement>('.android-button')!.click();
        expect(posted.at(-1)).toBe('{"type":"press"}');
        await receive(shell({ ask: { id: 'call_2', text: 'Delete the list' } }));
        button('Yes')!.click();
        expect(posted.at(-1)).toBe('{"type":"answer","id":"call_2","yes":true}');
    });

    it('shows the workspace images the server pushed, in a message and in the reply, without fetching them', async () => {
        let made = 0;
        const revoked: string[] = [];
        vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => `blob:${++made}`), revokeObjectURL: vi.fn((url: string) => void revoked.push(url)) });
        const fetched = vi.fn();
        vi.stubGlobal('fetch', fetched);
        const { root, receive } = inApp();
        const messages = [{ id: 3, role: 'assistant' as const, text: 'Saved: ![Soup](recipes/images/soup.jpg) ![Cat](cat.png)', device: null }];
        await receive(shell({ conversation: { ...conversation, messages }, reply: 'Here again: ![Soup](/recipes/images/soup.jpg)' }));
        await nextTick();
        // Waiting for the server: placeholders, no image yet.
        expect(root.querySelectorAll('.md-image.is-waiting')).toHaveLength(3);
        expect(root.querySelector('img')).toBeNull();

        await receive({ type: 'image', path: 'recipes/images/soup.jpg', mime: 'image/jpeg', data: btoa('\xff\xd8\xff') });
        const shown = [...root.querySelectorAll<HTMLImageElement>('.md-image img')];
        expect(shown.map((image) => image.getAttribute('src'))).toEqual(['blob:1', 'blob:1']);
        expect(shown[0]!.alt).toBe('Soup');
        // One that can't be sent: the missing mark with its path.
        await receive({ type: 'image', path: 'cat.png', missing: true });
        const missing = root.querySelector<HTMLElement>('.md-image.is-missing')!;
        expect(missing.getAttribute('aria-label')).toBe('Cat');
        expect(missing.title).toContain('cat.png');
        // Sent again (the file changed): the new one everywhere, the old one freed.
        await receive({ type: 'image', path: 'recipes/images/soup.jpg', mime: 'image/jpeg', data: btoa('new') });
        expect([...root.querySelectorAll('.md-image img')].map((image) => image.getAttribute('src'))).toEqual(['blob:2', 'blob:2']);
        expect(revoked).toEqual(['blob:1']);
        expect(fetched).not.toHaveBeenCalled();
        app?.unmount();
        app = null;
        expect(revoked).toEqual(['blob:1', 'blob:2']);
    });

    it('stops and snoozes a ringing alarm', async () => {
        const { posted, root, receive, button } = inApp();
        await receive(shell({ ringing: { id: 's:7:1700000000000', kind: 'alarm', title: 'Wake up' } }));
        expect(root.textContent).toContain('Wake up');
        button('Snooze')!.click();
        expect(posted.at(-1)).toBe('{"type":"alert","id":"s:7:1700000000000","action":"snooze"}');
        button('Stop')!.click();
        expect(posted.at(-1)).toBe('{"type":"alert","id":"s:7:1700000000000","action":"stop"}');
        await receive(shell());
        expect(button('Snooze')).toBeUndefined();
    });

    it('shows the phone a message was said on, and a problem', async () => {
        const { root, receive } = inApp();
        const messages = [
            { id: 1, role: 'user' as const, text: 'From the desk', device: null },
            { id: 2, role: 'user' as const, text: 'From the phone', device: { name: 'Pixel 6' } }
        ];
        await receive(shell({ conversation: { ...conversation, messages }, problem: 'The microphone was refused' }));
        expect(root.querySelectorAll('.android-device')).toHaveLength(1);
        expect(root.querySelector('.android-device')?.textContent).toContain('📱 Pixel 6');
        expect(root.textContent).toContain('The microphone was refused');
        await receive(shell({ problem: 'api.listen.phraseFailed' }));
        expect(root.textContent).not.toContain('api.listen.phraseFailed');
        // Kept until dismissed, even once the shell clears it.
        await receive(shell());
        expect(root.textContent).toContain('couldn’t be made out');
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
