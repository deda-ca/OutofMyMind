import { watch } from 'vue';
import type { Id } from '@jarvis/api';
import { api } from './api/index.ts';
import { dictating } from './components/dictation.ts';
import { HandsFree } from './components/hands-free.ts';
import type { ReadKey } from './components/read-aloud.ts';
import { useConversations } from './conversations.ts';
import { useSpeech } from './speech.ts';

// Hands-free for the whole app (docs/hands-free.md): one session, turned on and off from the bubble or Conversations, and
// remembered in this browser. Requests go where the bubble sends: it registers how (`onHandsFree`), since it is on every
// screen. Jarvis is busy while a reply is written or anything is said, which the server is told.

/** Whether hands-free is on, remembered in this browser. */
const ON_KEY = 'jarvis.handsFree';

/** A short word said back ("Yes?"), to the reader: a `message:` key, so the bubble shows it and the floating player doesn't. */
const SAY_KEY: ReadKey = 'message:hands-free';

let shared: HandsFree | null = null;

/** What the bubble does with a request and a new conversation; nothing until it registers. */
const handlers: { request(text: string, recordings: Id[]): Promise<void>; newConversation(): void } = {
    request: async () => undefined,
    newConversation: () => undefined
};

/** The bubble: how a request is sent, and a new conversation started. */
export function onHandsFree(actions: { request(text: string, recordings: Id[]): Promise<void>; newConversation(): void }): void {
    handlers.request = actions.request;
    handlers.newConversation = actions.newConversation;
}

/** Says a short word in Jarvis's voice. */
async function say(text: string): Promise<void> {
    const { reader } = useSpeech();
    const feed = reader.follow({ key: SAY_KEY, title: text });
    try {
        reader.feed({ ...(await api.voice.speak(text)), text });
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
    const busy = () => conversations.state.sending || reader.key.value !== null;
    const session = new HandsFree(
        { open: () => api.listen.open() },
        {
            // Once sent (or not), the server hears how things stand: a request that failed at once never made it busy.
            request: (text, recordings) => void handlers.request(text, recordings).finally(() => session.setBusy(busy())),
            newConversation: () => handlers.newConversation(),
            say: (text) => void say(text)
        }
    );
    shared = session;
    // Busy while a reply is written, and while anything is said (its voice would be heard).
    watch(
        busy,
        (busy) => session.setBusy(busy),
        { immediate: true }
    );
    // A dictation takes the microphone; hands-free waits until it gives it back.
    watch(
        () => dictating.value > 0,
        (held) => session.hold(held),
        { immediate: true }
    );
    return session;
}

/** Turns hands-free on or off, and remembers it. */
export function setHandsFree(on: boolean): void {
    const session = useHandsFree();
    if (on) void session.start();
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
