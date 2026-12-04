import { watch } from 'vue';
import type { Id } from '@jarvis/api';
import { api } from './api/index.ts';
import type { ReadKey } from './components/read-aloud.ts';
import { useSpeech } from './speech.ts';
import { createConversationStore, messageKey, type ConversationStore } from './pages/assistant/common/conversation.ts';
import { WaitingLines } from './components/waiting-lines.ts';
import { thinkingLines, waitingLine } from './waiting.ts';
import { onLastConversationEvent, onReplyEvent } from './alerts.ts';
import { bubbleFollows } from './last-conversation.ts';

// The conversation with Jarvis, for the whole app: one store, used by Conversations and by the bubble (docs/bubble.md),
// so the bubble talks into the conversation open there, and a reply goes on being written, and said, while another page
// is open. Spoken replies play sentence by sentence as they arrive, by the app's reader (`speech.ts`): the reply being
// written is "live" to the reader until it is saved with its id.
//
// The conversation opened last is kept by the server, shared by every screen and device (docs/conversations.md, The last
// conversation opened): opening one here, or New, tells the server; a change made elsewhere (another screen, the phone)
// comes back on the event stream, and the app follows it by `followLast`'s rule.

/** The reply being written, to the reader, until it is saved with its id. */
export const LIVE: ReadKey = messageKey('live');

/**
 * Waiting lines: while a spoken reply (one the reader follows) hasn't started, lines are said into it, naming the tool it
 * waits on; the thinking lines are said ahead into the speech cache whenever the voice or the speech model changes.
 */
function startWaitingLines(store: ConversationStore): void {
    const { reader, voice } = useSpeech();
    const following = () => reader.following() && reader.key.value === LIVE;
    const lines = new WaitingLines({
        times: () => voice.state.wait,
        line: waitingLine,
        open: following,
        sounding: () => reader.sounding(),
        say: async (text, current) => {
            const spoken = await api.voice.speakCached(text);
            if (current()) reader.interject(LIVE, { ...spoken, text });
        }
    });
    waiting = lines;
    watch(
        () => store.state.sending,
        (sending) => (sending && following() ? lines.start() : lines.end())
    );
    watch(
        () => store.state.streamingTools.map((call) => `${call.round}:${call.id}:${call.status}`).join('|'),
        () => lines.tools(store.state.streamingTools)
    );
    let prepare: ReturnType<typeof setTimeout> | null = null;
    watch(
        () => [voice.speaker(), voice.state.voice, voice.state.loaded],
        () => {
            if (prepare) clearTimeout(prepare);
            if (!voice.state.loaded || !voice.speaker()) return;
            prepare = setTimeout(() => void api.voice.prepare(thinkingLines()).catch(() => undefined), PREPARE_AFTER_MS);
        },
        { immediate: true }
    );
}

/** The speaker button's choice (replies spoken or not), remembered in this browser. */
const SPEAK_KEY = 'jarvis.speak';

/** Where this browser remembered the conversation open last before the server kept it: read once, moved to the server, removed. */
const LEGACY_LAST_KEY = 'jarvis.conversation';

/** The conversation opened last, as the server last said or was told; undefined until asked. */
let serverLast: Id | null | undefined;
/** While Conversations is open, it decides whether a change made elsewhere moves it (`followLastConversation`). */
let pageFollower: ((previous: Id | null, next: Id | null) => void) | null = null;

let shared: ConversationStore | null = null;
/** Said while a spoken reply hasn't started (docs/voices.md, Waiting lines). */
let waiting: WaitingLines | null = null;
/** How long after the voice or the speech model changes the thinking lines are said ahead (the change is saved first). */
const PREPARE_AFTER_MS = 3000;
/** A conversation was opened (or New pressed) since the app started: the store's open conversation is the one to use. */
let opened = false;

/** The app's conversation store, made the first time it is asked for. */
export function useConversations(): ConversationStore {
    if (shared) return shared;
    const speech = useSpeech();
    shared = createConversationStore(
        api.conversation,
        api.engine,
        api.agent,
        {
            audio: (audio) => {
                speech.reader.feed(audio);
                // The reply is heard: no waiting line over it.
                waiting?.answered();
            },
            replied: (message) => speech.reader.rekey(LIVE, messageKey(message._id))
        },
        speech.voice
    );
    startWaitingLines(shared);
    try {
        shared.state.speak = localStorage.getItem(SPEAK_KEY) !== 'off';
    } catch {
        // Storage refused (private browsing): spoken, as by default.
    }
    // The one open, here or in the bubble, is the last: a new one too, once it is saved. (New tells it itself.)
    watch(
        () => shared?.state.conversation?._id,
        (id) => id !== undefined && rememberConversation(id)
    );
    onLastConversationEvent(followLast);
    // A reply written for a device (docs/android.md): shown live where its conversation is open.
    const store = shared;
    onReplyEvent((reply) => store.follow(reply));
    return shared;
}

/** The speaker button, here or in the bubble: replies are spoken, or not. */
export function setSpeak(speak: boolean): void {
    useConversations().state.speak = speak;
    try {
        localStorage.setItem(SPEAK_KEY, speak ? 'on' : 'off');
    } catch {
        // The choice still applies until reload.
    }
}

/** Opens a conversation (null: a new one), and remembers it as the last. */
export async function openConversation(id: Id | null): Promise<void> {
    opened = true;
    await useConversations().open(id);
}

/** Tells the server `id` is the conversation opened last (null: New), so every screen and device follows. */
export function rememberConversation(id: Id | null): void {
    if (serverLast === id) return;
    serverLast = id;
    // A failure (the server away, the conversation just deleted) leaves the last one as it was there.
    void api.conversation.setLast(id).catch(() => undefined);
}

/**
 * The conversation opened last, from the server, if it still exists; null after New. Once, a browser that remembered its
 * own before the server kept it moves it there, so an upgrade doesn't start a new conversation.
 */
export async function lastConversation(): Promise<Id | null> {
    const store = useConversations();
    await store.loadList();
    let last: Id | null = null;
    try {
        last = (await api.conversation.last()).conversation;
        serverLast = last;
    } catch {
        // The server can't say: a new one.
    }
    const legacy = takeLegacyLast();
    if (last === null && legacy !== null && store.state.list.some((entry) => entry._id === legacy)) {
        rememberConversation(legacy);
        last = legacy;
    }
    return store.state.list.find((entry) => entry._id === last)?._id ?? null;
}

/** The conversation this browser remembered before the server kept it, removed as it is read; null when none. */
function takeLegacyLast(): Id | null {
    try {
        const id = Number(localStorage.getItem(LEGACY_LAST_KEY)) || null;
        localStorage.removeItem(LEGACY_LAST_KEY);
        return id;
    } catch {
        return null;
    }
}

/**
 * While Conversations is open it decides whether a change made elsewhere moves it: `follow` gets the last conversation
 * before and after. Returns how to stop (when the page closes).
 */
export function followLastConversation(follow: (previous: Id | null, next: Id | null) => void): () => void {
    pageFollower = follow;
    return () => {
        if (pageFollower === follow) pageFollower = null;
    };
}

/**
 * The last conversation changed on the server (the event stream): our own change coming back is nothing new. With
 * Conversations open, the page decides (it moves only if it showed the previous one and you aren't typing). Otherwise the
 * bubble follows: it opens the new one (none: a new one), unless a reply is being written; before anything was opened
 * since the app started, the bubble's first send asks the server anyway (`ensureConversation`).
 */
function followLast(next: Id | null): void {
    const previous = serverLast;
    serverLast = next;
    const store = shared;
    if (!store || previous === next) return;
    if (pageFollower) return pageFollower(previous ?? null, next);
    if (opened && bubbleFollows({ showing: store.state.conversation?._id ?? null, sending: store.state.sending }, previous ?? null, next)) void store.open(next);
}

/**
 * Before the bubble sends: the conversation open now, or, when none has been opened since the app started, the last one
 * (New counts as opening: a new conversation stays new).
 */
export async function ensureConversation(): Promise<void> {
    if (opened) return;
    opened = true;
    const id = await lastConversation();
    if (id !== null) await useConversations().open(id);
}
