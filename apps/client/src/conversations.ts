import { watch } from 'vue';
import type { Id } from '@jarvis/api';
import { api } from './api/index.ts';
import type { ReadKey } from './components/read-aloud.ts';
import { useSpeech } from './speech.ts';
import { createConversationStore, messageKey, type ConversationStore } from './pages/assistant/common/conversation.ts';
import { WaitingLines } from './components/waiting-lines.ts';
import { thinkingLines, waitingLine } from './waiting.ts';

// The conversation with Jarvis, for the whole app: one store, used by Conversations and by the bubble (docs/bubble.md),
// so the bubble talks into the conversation open there, and a reply goes on being written, and said, while another page
// is open. Spoken replies play sentence by sentence as they arrive, by the app's reader (`speech.ts`): the reply being
// written is "live" to the reader until it is saved with its id.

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

/** Where the conversation open last is remembered (this browser), so Conversations and the bubble go back to it. */
const LAST_KEY = 'jarvis.conversation';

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
    // The one open, here or in the bubble, is the last: a new one too, once it is saved.
    watch(
        () => shared?.state.conversation?._id,
        (id) => id !== undefined && rememberConversation(id)
    );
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

/** Remembers `id` as the conversation open last. */
export function rememberConversation(id: Id): void {
    try {
        localStorage.setItem(LAST_KEY, String(id));
    } catch {
        // Not remembered: the newest opens next time.
    }
}

/** The conversation open last in this browser, if it still exists; else the newest; null when there are none. */
export async function lastConversation(): Promise<Id | null> {
    const store = useConversations();
    await store.loadList();
    let last: number | null = null;
    try {
        last = Number(localStorage.getItem(LAST_KEY)) || null;
    } catch {
        // No storage: the newest.
    }
    return store.state.list.find((entry) => entry._id === last)?._id ?? store.state.list[0]?._id ?? null;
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
