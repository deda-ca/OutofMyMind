import { watch } from 'vue';
import type { HeardLine, Id, ListenMode, ListenPlayback, MessageSpeaker, MessageVoice, PlaybackAction } from '@jarvis/api';
import { api } from './api/index.ts';
import { dictating } from './components/dictation.ts';
import { HandsFree, loadMode, mouseButtonKey, saveMode } from './components/hands-free.ts';
import type { ReadKey } from './components/read-aloud.ts';
import { useConversations } from './conversations.ts';
import { useSpeech } from './speech.ts';

// Hands-free for the whole app (docs/hands-free.md): one session, turned on and off from the bubble or Conversations, and
// remembered in this browser. Requests go where the bubble sends: it registers how (`onHandsFree`), since it is on every
// screen. The server is told what the app is doing (a reply being written, anything being said, or held) and each
// sentence said, and what it decides is done to the app's one reader: turned down, paused, stopped, said again.
// The mode (docs/hands-free.md, Modes) chosen on the bubble is remembered here too, and the key (`listen.key`) is the
// button while a Jarvis page has the focus.

/** Whether hands-free is on, remembered in this browser. */
const ON_KEY = 'jarvis.handsFree';

/** The browser's storage, or null where it is blocked. */
function storage(): Storage | null {
    try {
        return localStorage;
    } catch {
        return null;
    }
}

/** A short word said back ("Yes?"), to the reader: a `message:` key, so the bubble shows it as itself speaking, not as a reading. */
const SAY_KEY: ReadKey = 'message:hands-free';

/** The longest a stopped reply is waited for before a new request is sent anyway. */
const STOP_WAIT_MS = 10_000;

let shared: HandsFree | null = null;

/** What the bubble does: send a request, start a new conversation, say the last reply again. Nothing until it registers. */
interface BubbleActions {
    request(text: string, recordings: Id[], about: { speaker?: MessageSpeaker; voice?: MessageVoice; heard: HeardLine[] }): Promise<void>;
    newConversation(): void;
    repeat(): Promise<void>;
}

const handlers: BubbleActions = {
    request: async () => undefined,
    newConversation: () => undefined,
    repeat: async () => undefined
};

/** The bubble: how a request is sent, a new conversation started, and the last reply said again. */
export function onHandsFree(actions: BubbleActions): void {
    Object.assign(handlers, actions);
}

/** Says a short word in Jarvis's voice. */
async function say(text: string): Promise<void> {
    const { reader } = useSpeech();
    const feed = reader.follow({ key: SAY_KEY, title: text });
    try {
        // Said often: kept in the speech cache, so it comes at once.
        reader.feed({ ...(await api.voice.speakCached(text)), text });
    } catch {
        // Not said: the state shows anyway.
    } finally {
        feed.end();
    }
}

/** The app's hands-free session, made the first time it is asked for. */
export function useHandsFree(): HandsFree {
    if (shared) return shared;
    const { reader } = useSpeech();
    const conversations = useConversations();
    const playback = (): ListenPlayback => (reader.paused.value ? 'paused' : reader.sounding() ? 'playing' : 'idle');
    /** A stop under way (the reply being written ends): a request waits for it. */
    let stopping: Promise<void> = Promise.resolve();

    /** Stops what is said and the reply being written, and waits until the reply has ended. */
    async function stopAll(): Promise<void> {
        reader.stop();
        conversations.stopReplay();
        if (!conversations.state.sending) return;
        await conversations.stop();
        const ended = Date.now() + STOP_WAIT_MS;
        while (conversations.state.sending && Date.now() < ended) await new Promise((resolve) => setTimeout(resolve, 50));
    }

    function act(action: PlaybackAction): void {
        // Faded out quickly and held.
        if (action === 'pause') return reader.pause();
        if (action === 'resume') reader.resume();
        else if (action === 'stop') stopping = stopAll();
        else if (action === 'repeat') void stopAll().then(() => handlers.repeat());
    }

    const session = new HandsFree(
        { open: () => api.listen.open() },
        {
            // After what it interrupted has stopped; once sent (or not), the server hears how things stand.
            request: (text, recordings, about) => void stopping.then(() => handlers.request(text, recordings, about)).finally(() => session.setActivity(conversations.state.sending, playback())),
            newConversation: () => handlers.newConversation(),
            say: (text) => void say(text),
            playback: act
        }
    );
    shared = session;
    // This device's mode, if it chose one: it overrides `listen.mode`.
    const mode = loadMode(storage());
    if (mode) session.setMode(mode);
    // The key is the button while a page of Jarvis has the focus (not in a text box); held, it is let go if the page loses the focus.
    window.addEventListener('keydown', (event) => {
        if (session.keyEvent(event, true)) event.preventDefault();
    });
    window.addEventListener('keyup', (event) => {
        if (session.keyEvent(event, false)) event.preventDefault();
    });
    // A mouse button can be the key too ("MouseMiddle"); taken, its default (the wheel's scrolling) is stopped.
    for (const [type, down] of [
        ['mousedown', true],
        ['mouseup', false]
    ] as const) {
        window.addEventListener(type, (event) => {
            const button = mouseButtonKey(event);
            if (button && session.keyEvent(button, down)) event.preventDefault();
        });
    }
    window.addEventListener('blur', () => session.blur());
    // What the app is doing: the server acts on what it hears by it.
    watch(
        () => [conversations.state.sending, playback()] as const,
        ([writing, now]) => session.setActivity(writing, now),
        { immediate: true }
    );
    // Each sentence said, so the server knows its echo; a message's (a reply, Jarvis's own words) is a line of the transcript too.
    watch(
        () => reader.queued.value,
        (queued) => queued && session.saying(queued.text, String(queued.key).startsWith('message:'))
    );
    // A dictation takes the microphone; hands-free waits until it gives it back.
    watch(
        () => dictating.value > 0,
        (held) => session.hold(held),
        { immediate: true }
    );
    return session;
}

/** This device's mode (the bubble's menu): remembered here, and told to the server. */
export function setListenMode(mode: ListenMode): void {
    saveMode(storage(), mode);
    useHandsFree().setMode(mode);
}

/** Turns hands-free on or off, and remembers it. `wake`: in `button` mode, awake at once (the click was the press). */
export function setHandsFree(on: boolean, options: { wake?: boolean } = {}): void {
    const session = useHandsFree();
    if (on) void session.start(options);
    else session.stop();
    try {
        localStorage.setItem(ON_KEY, on ? 'on' : 'off');
    } catch {
        // Kept until reload.
    }
}

/** On start: back on if it was on in this browser (it waits for a click before it hears, as browsers ask). */
export function restoreHandsFree(): void {
    let on = false;
    try {
        on = localStorage.getItem(ON_KEY) === 'on';
    } catch {
        // No storage: off.
    }
    if (on) void useHandsFree().start();
}
