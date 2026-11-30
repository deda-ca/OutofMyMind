import { describe, expect, it, vi } from 'vitest';
import { ApiError, type Conversation, type ConversationMessage, type ConversationSent, type ConversationSummary } from '@jarvis/api';
import { createConversationStore, type ConversationApi } from '../src/pages/assistant/common/conversation.ts';
import { conversationLabel, dividerLabel, plainText, shortTime, sortSummaries, timeDividers } from '../src/pages/assistant/common/conversation-format.ts';

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 14, minute)).toISOString();
const message = (id: number, role: 'user' | 'assistant', text: string, minute = 0): ConversationMessage => ({ _id: id, role, text, createdAt: at(minute) });
const summary = (id: number, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
    _id: id,
    title: '',
    pinned: false,
    createdAt: at(0),
    updatedAt: at(id),
    messageCount: 2,
    preview: `first ${id}`,
    ...extra
});
const conversation = (id: number, messages: ConversationMessage[]): Conversation => ({ _id: id, title: '', pinned: false, createdAt: at(0), updatedAt: at(0), messages });

/** A fake `api.conversation`: each call can be replaced. */
function fakeApi(overrides: Partial<ConversationApi> = {}): ConversationApi {
    return {
        list: vi.fn(async () => []),
        get: vi.fn(async (id: number) => conversation(id, [])),
        create: vi.fn(async ({ text }) => ({ success: true as const, _id: 50, messages: [message(51, 'user', text), message(52, 'assistant', `echo ${text}`)] })),
        update: vi.fn(async () => ({ success: true as const })),
        delete: vi.fn(async () => ({ success: true as const })),
        send: vi.fn(async (_id, { text }) => ({ success: true as const, messages: [message(61, 'user', text), message(62, 'assistant', `echo ${text}`)] })),
        retry: vi.fn(async () => ({ success: true as const, messages: [message(71, 'assistant', 'late reply')] })),
        ...overrides
    };
}

describe('conversation format', () => {
    it('sorts pinned first, then the most recent', () => {
        const list = [summary(1), summary(3), summary(2, { pinned: true })];
        expect(sortSummaries(list).map((s) => s._id)).toEqual([2, 3, 1]);
        expect(list.map((s) => s._id)).toEqual([1, 3, 2]);
    });

    it('labels a conversation by its title, else its first message', () => {
        expect(conversationLabel({ title: 'Named', preview: 'x' })).toEqual({ text: 'Named', untitled: false });
        expect(conversationLabel({ title: '', preview: 'first' })).toEqual({ text: 'first', untitled: true });
    });

    it('shows a time today, a date before, and the year when it is not this one', () => {
        const now = new Date(2026, 10, 30, 18, 0);
        expect(shortTime(new Date(2026, 10, 30, 9, 5).toISOString(), now, 'en-GB')).toBe('9:05');
        expect(shortTime(new Date(2026, 10, 27, 9, 5).toISOString(), now, 'en-GB')).toBe('27 Nov');
        expect(shortTime(new Date(2025, 10, 27, 9, 5).toISOString(), now, 'en-GB')).toBe('27 Nov 2025');
        expect(dividerLabel(new Date(2026, 10, 27, 9, 5).toISOString(), now, 'en-GB')).toBe('Fri 27 Nov, 9:05');
    });

    it('puts a divider before the first message and after each gap of more than ten minutes', () => {
        const messages = [message(1, 'user', 'a', 0), message(2, 'assistant', 'b', 1), message(3, 'user', 'c', 12), message(4, 'assistant', 'd', 22)];
        expect([...timeDividers(messages).keys()]).toEqual([1, 3]);
    });
});

describe('conversation store', () => {
    it('loads the list sorted, and opens a conversation', async () => {
        const api = fakeApi({ list: vi.fn(async () => [summary(1), summary(2, { pinned: true })]), get: vi.fn(async (id) => conversation(id, [message(5, 'user', 'hi')])) });
        const store = createConversationStore(api);
        await store.loadList();
        expect(store.state.list.map((s) => s._id)).toEqual([2, 1]);
        await store.open(7);
        expect(store.state.conversation?._id).toBe(7);
        expect(store.state.messages.map((m) => m.text)).toEqual(['hi']);
        // Opening it again doesn't ask the server.
        await store.open(7);
        expect(api.get).toHaveBeenCalledTimes(1);
    });

    it('ignores an answer for a conversation no longer open', async () => {
        let release!: () => void;
        const api = fakeApi({ get: vi.fn((id: number) => new Promise<Conversation>((resolve) => (release = () => resolve(conversation(id, [message(1, 'user', 'old')]))))) });
        const store = createConversationStore(api);
        const opening = store.open(1);
        await store.open(null);
        release();
        await opening;
        expect(store.state.conversation).toBeNull();
        expect(store.state.messages).toEqual([]);
    });

    it('creates a conversation with the first message, and says so for the URL', async () => {
        const api = fakeApi();
        const store = createConversationStore(api);
        await store.open(null);
        const result = await store.send('  Hello  ');
        expect(api.create).toHaveBeenCalledWith({ text: 'Hello' });
        expect(result).toEqual({ sent: true, createdId: 50 });
        expect(store.state.conversation?._id).toBe(50);
        expect(store.state.messages.map((m) => [m.role, m.text, m.pending])).toEqual([
            ['user', 'Hello', undefined],
            ['assistant', 'echo Hello', undefined]
        ]);
        expect(api.list).toHaveBeenCalled();
    });

    it('shows the message as pending until the server answers, then sends to the open conversation', async () => {
        let answer!: () => void;
        const api = fakeApi({
            get: vi.fn(async (id) => conversation(id, [])),
            send: vi.fn(
                (_id: number, { text }: { text: string }) =>
                    new Promise<ConversationSent>((resolve) => (answer = () => resolve({ success: true as const, messages: [message(61, 'user', text), message(62, 'assistant', 'ok')] })))
            )
        });
        const store = createConversationStore(api);
        await store.open(9);
        const sending = store.send('Hi');
        expect(store.state.sending).toBe(true);
        expect(store.state.messages).toEqual([expect.objectContaining({ text: 'Hi', pending: true })]);
        expect(await store.send('another')).toEqual({ sent: false });
        answer();
        expect(await sending).toEqual({ sent: true, createdId: undefined });
        expect(api.send).toHaveBeenCalledWith(9, { text: 'Hi' });
        expect(store.state.messages.map((m) => m._id)).toEqual([61, 62]);
        expect(store.state.sending).toBe(false);
    });

    it('takes back a message that was not saved, and shows why', async () => {
        const api = fakeApi({ create: vi.fn(async () => Promise.reject(new ApiError(0, 'api.error.network'))) });
        const store = createConversationStore(api);
        const result = await store.send('Hello');
        expect(result).toEqual({ sent: false });
        expect(store.state.messages).toEqual([]);
        expect(store.state.error).toBe('The server could not be reached.');
    });

    it('keeps a message whose reply failed, and retries it', async () => {
        const api = fakeApi({ send: vi.fn(async (_id, { text }) => ({ success: true as const, messages: [message(61, 'user', text)], replyError: 'api.conversation.replyFailed' })) });
        const store = createConversationStore(api);
        await store.open(9);
        expect(await store.send('Hi')).toEqual({ sent: true, createdId: undefined });
        expect(store.state.messages.map((m) => m._id)).toEqual([61]);
        expect(store.state.replyError).toBe('Jarvis could not reply. Your message is saved: try again.');
        expect(store.unanswered()).toBe(true);

        await store.retry();
        expect(api.retry).toHaveBeenCalledWith(9);
        expect(store.state.messages.map((m) => m._id)).toEqual([61, 71]);
        expect(store.state.replyError).toBe('');
        expect(store.unanswered()).toBe(false);
    });

    it('renames and pins in the list at once, re-sorted', async () => {
        const api = fakeApi({ list: vi.fn(async () => [summary(1), summary(2)]), get: vi.fn(async (id) => conversation(id, [])) });
        const store = createConversationStore(api);
        await store.loadList();
        await store.open(1);
        await store.setPinned(1, true);
        expect(api.update).toHaveBeenCalledWith(1, { pinned: true });
        expect(store.state.list.map((s) => s._id)).toEqual([1, 2]);
        expect(await store.rename(1, ' Named ')).toBe(true);
        expect(api.update).toHaveBeenCalledWith(1, { title: 'Named' });
        expect(store.state.list[0]).toMatchObject({ title: 'Named', pinned: true });
        expect(store.state.conversation?.title).toBe('Named');
    });

    it('deletes a conversation, and says when it was the open one', async () => {
        const api = fakeApi({ list: vi.fn(async () => [summary(1), summary(2)]) });
        const store = createConversationStore(api);
        await store.loadList();
        await store.open(1);
        expect(await store.remove(2)).toBe(false);
        expect(await store.remove(1)).toBe(true);
        expect(store.state.list).toEqual([]);
    });
});

describe('plain text labels', () => {
    it('shows a Markdown first message without its marks', () => {
        expect(plainText('Hello **Jarvis**, here is a list: - one - two ```js const x = 1; ``` | a | b | |---|---| | 1 | 2 |')).toBe('Hello Jarvis, here is a list: one two const x = 1; a b 1 2');
        expect(plainText('# Title > quoted [a link](https://example.com) and ![pic](x.png) `code` ~~gone~~')).toBe('Title quoted a link and pic code gone');
        expect(conversationLabel({ title: '', preview: '**Bold** start' })).toEqual({ text: 'Bold start', untitled: true });
        expect(plainText('keep snake_case, drop _this_ and __that__')).toBe('keep snake_case, drop this and that');
    });
});
