import { reactive } from 'vue';
import { ApiError, type ApiClient, type Conversation, type ConversationMessage, type ConversationSent, type ConversationSummary, type Id } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { sortSummaries } from './conversation-format.ts';

// The Conversations screen's state and actions (docs/conversations.md): the list, the open conversation, and sending.
// No Vue components here, so it can be tested with a fake API.

/** The calls this screen makes: `api.conversation`. */
export type ConversationApi = ApiClient['conversation'];

/** A message on screen: saved, or `pending` (sent, not yet confirmed by the server). */
export interface ShownMessage extends ConversationMessage {
    pending?: boolean;
}

/** The open conversation, without its messages (those are `messages`, with any pending ones). */
export type OpenConversation = Omit<Conversation, 'messages'>;

export interface SendResult {
    /** The message was saved (the reply may still have failed: see `replyError`). */
    sent: boolean;
    /** A conversation this message started, still on screen: the page puts it in the URL. */
    createdId?: Id;
}

export type ConversationStore = ReturnType<typeof createConversationStore>;

/** One screen's state. Made by the page when it opens, so leaving the page leaves nothing behind. */
export function createConversationStore(api: ConversationApi) {
    const state = reactive({
        /** The list, pinned first. */
        list: [] as ConversationSummary[],
        listError: '',
        /** The open conversation; null: a new one, not saved until its first message. */
        conversation: null as OpenConversation | null,
        messages: [] as ShownMessage[],
        loading: false,
        /** A message (or a retry) is on its way: Jarvis is thinking. */
        sending: false,
        /** Opening or sending failed: shown above the message box. */
        error: '',
        /** The last message was saved but has no reply: why, shown with Retry. Empty: no reason known (shown as "no reply yet"). */
        replyError: ''
    });

    /** Bumped each time another conversation is opened, so an answer for the one before is ignored. */
    let openToken = 0;
    /** Ids for pending messages: negative, so they never meet a real one. */
    let pendingId = -1;

    function setConversation(conversation: Conversation | null): void {
        if (conversation) {
            const { messages, ...rest } = conversation;
            state.conversation = rest;
            state.messages = [...messages];
        } else {
            state.conversation = null;
            state.messages = [];
        }
    }

    async function loadList(): Promise<void> {
        try {
            state.list = sortSummaries(await api.list());
            state.listError = '';
        } catch (error) {
            state.listError = errorMessage(error);
        }
    }

    /** Opens a conversation (null: a new one). Opening the one already open does nothing. */
    async function open(id: Id | null): Promise<void> {
        if (id !== null && state.conversation?._id === id) return;
        const token = ++openToken;
        state.error = '';
        state.replyError = '';
        if (id === null) {
            setConversation(null);
            state.loading = false;
            return;
        }
        state.loading = true;
        setConversation(null);
        try {
            const conversation = await api.get(id);
            if (token === openToken) setConversation(conversation);
        } catch (error) {
            if (token === openToken) state.error = errorMessage(error);
        } finally {
            if (token === openToken) state.loading = false;
        }
    }

    /**
     * Sends a message: shown at once as pending, then replaced by what the server saved. In a new conversation this
     * creates it. If the message couldn't be saved, it is taken back off the screen (the page puts the text back in the
     * box) and the error shows; if it was saved but the reply failed, it stays, and the reason shows with Retry.
     */
    async function send(text: string): Promise<SendResult> {
        const trimmed = text.trim();
        if (!trimmed || state.sending) return { sent: false };
        const token = openToken;
        const pending: ShownMessage = { _id: pendingId--, role: 'user', text: trimmed, createdAt: new Date().toISOString(), pending: true };
        state.sending = true;
        state.error = '';
        state.replyError = '';
        state.messages.push(pending);
        try {
            const conversation = state.conversation;
            let result: ConversationSent;
            let createdId: Id | undefined;
            if (conversation) result = await api.send(conversation._id, { text: trimmed });
            else {
                const created = await api.create({ text: trimmed });
                createdId = created._id;
                result = created;
            }
            void loadList();
            // Another conversation was opened meanwhile: this one's answer isn't on screen.
            if (token !== openToken) return { sent: true };
            state.messages = [...state.messages.filter((message) => message !== pending && message._id !== pending._id), ...result.messages];
            if (createdId !== undefined) {
                const first = result.messages[0]!;
                const last = result.messages[result.messages.length - 1]!;
                state.conversation = { _id: createdId, title: '', pinned: false, createdAt: first.createdAt, updatedAt: last.createdAt };
            }
            if (result.replyError) state.replyError = errorMessage(new ApiError(0, result.replyError));
            return { sent: true, createdId };
        } catch (error) {
            if (token === openToken) {
                state.messages = state.messages.filter((message) => message._id !== pending._id);
                state.error = errorMessage(error);
            }
            return { sent: false };
        } finally {
            state.sending = false;
        }
    }

    /** The last message is the user's, with no reply (and none is on its way). */
    function unanswered(): boolean {
        const last = state.messages[state.messages.length - 1];
        return !state.sending && last?.role === 'user' && !last.pending;
    }

    /** Asks again for the reply to the last message. */
    async function retry(): Promise<void> {
        const conversation = state.conversation;
        if (!conversation || state.sending) return;
        const token = openToken;
        state.sending = true;
        state.replyError = '';
        try {
            const { messages } = await api.retry(conversation._id);
            if (token === openToken) state.messages = [...state.messages, ...messages];
            void loadList();
        } catch (error) {
            if (token === openToken) state.replyError = errorMessage(error);
        } finally {
            state.sending = false;
        }
    }

    /** Applies a change to the list (and the open conversation) as the server made it, so it shows at once. */
    function changed(id: Id, change: Partial<Pick<ConversationSummary, 'title' | 'pinned' | 'updatedAt'>>): void {
        state.list = sortSummaries(state.list.map((summary) => (summary._id === id ? { ...summary, ...change } : summary)));
        if (state.conversation?._id === id) state.conversation = { ...state.conversation, ...change };
    }

    /** Renames a conversation. `true` when it worked; the error is in `listError` otherwise. */
    async function rename(id: Id, title: string): Promise<boolean> {
        try {
            await api.update(id, { title: title.trim() });
            changed(id, { title: title.trim(), updatedAt: new Date().toISOString() });
            state.listError = '';
            return true;
        } catch (error) {
            state.listError = errorMessage(error);
            return false;
        }
    }

    async function setPinned(id: Id, pinned: boolean): Promise<void> {
        try {
            await api.update(id, { pinned });
            changed(id, { pinned });
            state.listError = '';
        } catch (error) {
            state.listError = errorMessage(error);
        }
    }

    /** Deletes a conversation. `true` when it was the open one (the page then shows a new one). */
    async function remove(id: Id): Promise<boolean> {
        try {
            await api.delete(id);
            state.list = state.list.filter((summary) => summary._id !== id);
            state.listError = '';
        } catch (error) {
            state.listError = errorMessage(error);
            return false;
        }
        return state.conversation?._id === id;
    }

    return { state, loadList, open, send, unanswered, retry, rename, setPinned, remove };
}
