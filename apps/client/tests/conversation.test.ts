import { describe, expect, it, vi } from 'vitest';
import {
    ApiError,
    type Agent,
    type Conversation,
    type ConversationMessage,
    type ConversationSummary,
    type EngineListView,
    type EngineView,
    type ReplyAudio,
    type ReplyEnd,
    type ReplyHandlers,
    type ToolCallRecord,
    type ToolCallView
} from '@jarvis/api';
import { createConversationStore, disabledEngines, engineOff, messageKey, modelGroups, speedChoices, speedLabel, type ConversationApi } from '../src/pages/assistant/common/conversation.ts';
import {
    contextUse,
    conversationLabel,
    dividerLabel,
    modelName,
    plainText,
    shortCount,
    shortDuration,
    shortTime,
    sortSummaries,
    timeDividers
} from '../src/pages/assistant/common/conversation-format.ts';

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
const conversation = (id: number, messages: ConversationMessage[], extra: Partial<Conversation> = {}): Conversation => ({
    _id: id,
    title: '',
    pinned: false,
    createdAt: at(0),
    updatedAt: at(0),
    messages,
    ...extra
});

/** A reply as a fake stream gives it: the user's message saved (unless `user` is null), the pieces, then the end. */
function replied(handlers: ReplyHandlers | undefined, user: ConversationMessage | null, conversationId: number, pieces: string[], end: Partial<ReplyEnd>): ReplyEnd {
    if (user) handlers?.saved?.(user, conversationId);
    for (const piece of pieces) handlers?.delta?.(piece);
    return { message: null, error: null, ...end };
}

/** A fake `api.conversation`: each call can be replaced. */
function fakeApi(overrides: Partial<ConversationApi> = {}): ConversationApi {
    return {
        list: vi.fn(async () => []),
        get: vi.fn(async (id: number) => conversation(id, [])),
        context: vi.fn(async () => ({ parts: [], bytes: 0 })),
        create: vi.fn(async ({ text }, handlers) => replied(handlers, message(51, 'user', text), 50, ['echo ', text], { message: message(52, 'assistant', `echo ${text}`) })),
        update: vi.fn(async () => ({ success: true as const })),
        delete: vi.fn(async () => ({ success: true as const })),
        send: vi.fn(async (id, { text }, handlers) => replied(handlers, message(61, 'user', text), id, ['echo ', text], { message: message(62, 'assistant', `echo ${text}`) })),
        retry: vi.fn(async (id, handlers) => replied(handlers, null, id, ['late reply'], { message: message(71, 'assistant', 'late reply') })),
        stop: vi.fn(async () => ({ success: true as const, stopped: true })),
        approve: vi.fn(async () => ({ success: true as const })),
        answerForm: vi.fn(async () => ({ success: true as const })),
        actionResult: vi.fn(async () => ({ success: true as const })),
        speak: vi.fn(async () => ({ message: null, error: null })),
        ...overrides
    };
}

/** An engine as the picker reads it. */
const engineView = (id: string, status: EngineView['status'], models: [string, 'chat' | 'stt', EngineView['models'][number]['state']][]): EngineView =>
    ({
        id,
        name: id.toUpperCase(),
        status,
        models: models.map(([name, task, state]) => ({ ref: `${id}/${name}`, id: name, name, aliases: [], task, state, source: 'engine', enabled: null, loadOnStartup: null }))
    }) as unknown as EngineView;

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

    it('creates a conversation with the first message, and says so for the URL as soon as it is saved', async () => {
        const api = fakeApi();
        const store = createConversationStore(api);
        await store.open(null);
        const onCreated = vi.fn();
        const result = await store.send('  Hello  ', { onCreated });
        expect(api.create).toHaveBeenCalledWith({ text: 'Hello' }, expect.anything());
        expect(onCreated).toHaveBeenCalledWith(50);
        expect(result).toEqual({ sent: true, createdId: 50 });
        expect(store.state.conversation?._id).toBe(50);
        expect(store.state.messages.map((m) => [m.role, m.text, m.pending])).toEqual([
            ['user', 'Hello', undefined],
            ['assistant', 'echo Hello', undefined]
        ]);
        expect(store.state.sending).toBe(false);
        expect(store.state.streaming).toBe('');
        expect(api.list).toHaveBeenCalled();
    });

    it('shows the message as pending until it is saved, then the reply as it is written', async () => {
        let handlers!: ReplyHandlers;
        let finish!: (end: ReplyEnd) => void;
        const api = fakeApi({
            send: vi.fn((_id: number, _input, given?: ReplyHandlers) => {
                handlers = given!;
                return new Promise<ReplyEnd>((resolve) => (finish = resolve));
            })
        });
        const store = createConversationStore(api);
        await store.open(9);
        const sending = store.send('Hi');
        expect(store.state.sending).toBe(true);
        expect(store.state.messages).toEqual([expect.objectContaining({ text: 'Hi', pending: true })]);
        expect(await store.send('another')).toEqual({ sent: false });

        handlers.saved!(message(61, 'user', 'Hi'), 9);
        expect(store.state.messages.map((m) => [m._id, m.pending])).toEqual([[61, undefined]]);
        handlers.delta!('Hel');
        handlers.delta!('lo');
        expect(store.state.streaming).toBe('Hello');

        finish({ message: message(62, 'assistant', 'Hello'), error: null });
        expect(await sending).toEqual({ sent: true, createdId: undefined });
        expect(api.send).toHaveBeenCalledWith(9, { text: 'Hi' }, expect.anything());
        expect(store.state.messages.map((m) => m._id)).toEqual([61, 62]);
        expect(store.state.sending).toBe(false);
        expect(store.state.streaming).toBe('');
    });

    it("shows the model's thinking as it comes, and whether it is thinking now, until the reply is saved", async () => {
        let handlers!: ReplyHandlers;
        let finish!: (end: ReplyEnd) => void;
        const api = fakeApi({
            send: vi.fn((_id: number, _input, given?: ReplyHandlers) => {
                handlers = given!;
                return new Promise<ReplyEnd>((resolve) => (finish = resolve));
            })
        });
        const store = createConversationStore(api);
        await store.open(9);
        const sending = store.send('Why?');
        handlers.thinking!('Hmm');
        handlers.thinking!(', because.');
        expect(store.state).toMatchObject({ streamingThinking: 'Hmm, because.', thinkingNow: true });
        handlers.delta!('Because.');
        expect(store.state.thinkingNow).toBe(false);
        handlers.thinking!('\n\nMore.');
        expect(store.state.thinkingNow).toBe(true);
        finish({ message: message(62, 'assistant', 'Because.'), error: null });
        await sending;
        expect(store.state).toMatchObject({ streamingThinking: '', thinkingNow: false });
    });

    it('shows the tools the reply calls as they start and end, until the reply is saved', async () => {
        let handlers!: ReplyHandlers;
        let finish!: (end: ReplyEnd) => void;
        const api = fakeApi({
            send: vi.fn((_id: number, _input, given?: ReplyHandlers) => {
                handlers = given!;
                return new Promise<ReplyEnd>((resolve) => (finish = resolve));
            })
        });
        const store = createConversationStore(api);
        await store.open(9);
        const sending = store.send('Add milk');
        const call = { id: 'c1', round: 1, at: 0, provider: 'workspace', tool: 'append', args: '{}', result: '', isError: false, durationMs: 0, providerName: 'Workspace', providerIcon: '📁' };
        handlers.tool!({ ...call, status: 'running' });
        expect(store.state.streamingTools).toEqual([{ ...call, status: 'running' }]);
        handlers.tool!({ ...call, status: 'done', result: 'Added.', durationMs: 3 });
        // The same call, ended: replaced, not added.
        expect(store.state.streamingTools).toEqual([{ ...call, status: 'done', result: 'Added.', durationMs: 3 }]);
        finish({ message: message(62, 'assistant', 'Done.'), error: null });
        await sending;
        expect(store.state.streamingTools).toEqual([]);
    });

    it('sends the files with the message, which may have no text', async () => {
        const file = { _id: 8, name: 'notes.md', type: 'text/markdown', size: 6, kind: 'text' as const, createdAt: at(0) };
        const shown: unknown[] = [];
        const sendApi = fakeApi({
            send: vi.fn(async (id, { text }, handlers) => {
                shown.push(store.state.messages[0]);
                return replied(handlers, message(61, 'user', text), id, ['ok'], { message: message(62, 'assistant', 'ok') });
            })
        });
        const store = createConversationStore(sendApi);
        expect(await store.send('   ')).toEqual({ sent: false });
        await store.open(9);
        expect(await store.send('  ', { attachments: [file] })).toEqual({ sent: true, createdId: undefined });
        expect(shown).toEqual([expect.objectContaining({ text: '', pending: true, attachments: [file] })]);
        expect(sendApi.send).toHaveBeenCalledWith(9, { text: '', attachments: [8] }, expect.anything());
        expect(store.state.messages.map((m) => m._id)).toEqual([61, 62]);
        const api = fakeApi();
        const other = createConversationStore(api);
        await other.send('Read this', { attachments: [file] });
        expect(api.create).toHaveBeenCalledWith({ text: 'Read this', attachments: [8] }, expect.anything());
    });

    it('sends the screen a message came from (the bubble), and shows it on the message at once', async () => {
        const screen = { app: 'todo', title: 'To-do › Home', selected: [{ kind: 'todo', _id: 5, label: 'Buy milk' }] };
        const shown: unknown[] = [];
        const api = fakeApi({
            send: vi.fn(async (id, { text }, handlers) => {
                shown.push(store.state.messages[0]);
                return replied(handlers, message(61, 'user', text), id, ['ok'], { message: message(62, 'assistant', 'ok') });
            })
        });
        const store = createConversationStore(api);
        await store.open(9);
        await store.send('Mark it done', { screen });
        expect(shown).toEqual([expect.objectContaining({ text: 'Mark it done', pending: true, screen })]);
        expect(api.send).toHaveBeenCalledWith(9, { text: 'Mark it done', screen }, expect.anything());
    });

    it('takes back a message that was not saved, and shows why', async () => {
        const api = fakeApi({ create: vi.fn(async () => Promise.reject(new ApiError(0, 'api.error.network'))) });
        const store = createConversationStore(api);
        const result = await store.send('Hello');
        expect(result).toEqual({ sent: false });
        expect(store.state.messages).toEqual([]);
        expect(store.state.error).toBe('The server could not be reached.');
    });

    it('keeps a message whose reply failed, shows why, and retries it', async () => {
        const api = fakeApi({
            send: vi.fn(async (id, { text }, handlers) =>
                replied(handlers, message(61, 'user', text), id, [], { error: new ApiError(409, 'api.engine.notRunning', { params: { name: 'llama.cpp' } }) })
            )
        });
        const store = createConversationStore(api);
        await store.open(9);
        expect(await store.send('Hi')).toEqual({ sent: true, createdId: undefined });
        expect(store.state.messages.map((m) => m._id)).toEqual([61]);
        expect(store.state.replyError).toBe('llama.cpp is not running. Start it on AI → Engines.');
        expect(store.unanswered()).toBe(true);

        await store.retry();
        expect(api.retry).toHaveBeenCalledWith(9, expect.anything(), { speak: false });
        expect(store.state.messages.map((m) => m._id)).toEqual([61, 71]);
        expect(store.state.replyError).toBe('');
        expect(store.unanswered()).toBe(false);
    });

    it('shows what was written of a reply that failed part-way, and why', async () => {
        const partial = { ...message(62, 'assistant', 'Half'), stopped: true };
        const api = fakeApi({
            send: vi.fn(async (id, { text }, handlers) =>
                replied(handlers, message(61, 'user', text), id, ['Half'], {
                    message: partial,
                    error: new ApiError(502, 'api.engine.replyFailed', { params: { name: 'llama.cpp', reason: 'out of memory' } })
                })
            )
        });
        const store = createConversationStore(api);
        await store.open(9);
        await store.send('Hi');
        expect(store.state.messages.map((m) => [m._id, m.stopped])).toEqual([
            [61, undefined],
            [62, true]
        ]);
        expect(store.state.replyError).toBe('llama.cpp could not reply: out of memory');
        expect(store.unanswered()).toBe(false);
        expect(store.stoppedLast()).toBe(true);

        // Go on: the stopped reply is hidden while the new one is written, then replaced by it.
        let finish!: (end: ReplyEnd) => void;
        api.retry = vi.fn(() => new Promise<ReplyEnd>((resolve) => (finish = resolve))) as typeof api.retry;
        const going = store.retry(true);
        expect(api.retry).toHaveBeenCalledWith(9, expect.anything(), { speak: false, goOn: true });
        expect(store.state.replacing).toBe(62);
        expect(store.stoppedLast()).toBe(false);
        finish({ message: message(71, 'assistant', 'Whole'), error: null });
        await going;
        expect(store.state.messages.map((m) => m._id)).toEqual([61, 71]);
        expect(store.state.replacing).toBeNull();
        expect(store.stoppedLast()).toBe(false);
    });

    it('keeps a stopped reply when its retry saves nothing', async () => {
        const partial = { ...message(62, 'assistant', 'Half'), stopped: true };
        const api = fakeApi({ get: vi.fn(async (id: number) => conversation(id, [message(61, 'user', 'Hi'), partial])), retry: vi.fn(async () => ({ message: null, error: null })) });
        const store = createConversationStore(api);
        await store.open(9);
        await store.retry();
        expect(api.retry).toHaveBeenCalledWith(9, expect.anything(), { speak: false });
        expect(store.state.messages.map((m) => m._id)).toEqual([61, 62]);
        expect(store.stoppedLast()).toBe(true);
    });

    it('stops the reply being written', async () => {
        let finish!: (end: ReplyEnd) => void;
        const api = fakeApi({
            send: vi.fn((id: number, { text }: { text: string }, handlers?: ReplyHandlers) => {
                handlers?.saved?.(message(61, 'user', text), id);
                return new Promise<ReplyEnd>((resolve) => (finish = resolve));
            })
        });
        const store = createConversationStore(api);
        await store.open(9);
        const sending = store.send('Hi');
        await store.stop();
        expect(api.stop).toHaveBeenCalledWith(9);
        expect(store.state.stopping).toBe(true);
        // A second press while stopping does nothing.
        await store.stop();
        expect(api.stop).toHaveBeenCalledTimes(1);
        finish({ message: { ...message(62, 'assistant', 'Hel'), stopped: true }, error: null });
        await sending;
        expect(store.state.stopping).toBe(false);
        expect(store.state.messages.map((m) => m._id)).toEqual([61, 62]);
    });

    it('answers a call waiting for the owner once, and goes on with the reply', async () => {
        let finish!: (end: ReplyEnd) => void;
        const waiting: ToolCallView = {
            id: 'c1',
            round: 1,
            at: 0,
            provider: 'shop',
            providerName: 'Shop',
            providerIcon: '🛒',
            tool: 'buy',
            args: '{}',
            result: '',
            isError: false,
            durationMs: 0,
            status: 'waiting',
            approval: { summary: 'Buy it' }
        };
        const api = fakeApi({
            send: vi.fn((id: number, { text }: { text: string }, handlers?: ReplyHandlers) => {
                handlers?.saved?.(message(61, 'user', text), id);
                handlers?.tool?.(waiting);
                return new Promise<ReplyEnd>((resolve) => (finish = resolve));
            })
        });
        const store = createConversationStore(api);
        await store.open(9);
        const sending = store.send('Buy it');
        expect(store.state.streamingTools.map((call) => call.status)).toEqual(['waiting']);
        await store.approve(waiting, true);
        // A second press, or the other button, sends nothing more.
        await store.approve(waiting, false);
        expect(api.approve).toHaveBeenCalledTimes(1);
        // Allow once: not Always (docs/scripts.md, the third button).
        expect(api.approve).toHaveBeenCalledWith(9, 'c1', true, false);
        expect(store.state.answered).toEqual(['c1']);
        finish({ message: message(62, 'assistant', 'Bought.'), error: null });
        await sending;
        expect(store.state.answered).toEqual([]);
    });

    it('answers a waiting form: form__ask’s by its route, a tool’s ask by its approval, Cancel a Deny, the secrets with Save only', async () => {
        const surface = { version: '1.0' as const, createSurface: { surfaceId: 'form_c1', components: [{ id: 'root', component: 'Column', children: [] }], dataModel: {} } };
        const base: ToolCallView = {
            id: 'c1',
            round: 1,
            at: 0,
            provider: 'form',
            providerName: 'Form',
            providerIcon: '📝',
            tool: 'ask',
            args: '{}',
            result: '',
            isError: false,
            durationMs: 0,
            status: 'waiting'
        };
        const action = (name: string) => ({ name, surfaceId: 'form_c1', sourceComponentId: `form_${name}`, timestamp: '2026-12-05T10:00:00Z', context: { sets: 3 } });
        let finish!: (end: ReplyEnd) => void;
        const api = fakeApi({
            send: vi.fn((id: number, { text }: { text: string }, handlers?: ReplyHandlers) => {
                handlers?.saved?.(message(61, 'user', text), id);
                return new Promise<ReplyEnd>((resolve) => (finish = resolve));
            })
        });
        const store = createConversationStore(api);
        await store.open(9);
        const sending = store.send('Log my workout');
        await store.answerForm({ ...base, form: { title: 'Log a workout', surface } }, action('submit'));
        expect(api.answerForm).toHaveBeenCalledWith(9, 'c1', action('submit'));
        await store.answerForm({ ...base, id: 'c2', approval: { summary: 'Add an account' }, form: { title: 'Add an account', surface } }, action('submit'), { password: 'secret-1' });
        expect(api.approve).toHaveBeenCalledWith(9, 'c2', true, false, { action: action('submit'), secrets: { password: 'secret-1' } });
        await store.answerForm({ ...base, id: 'c3', approval: { summary: 'Add an account' }, form: { title: 'Add an account', surface } }, action('cancel'), { password: 'typed' });
        expect(api.approve).toHaveBeenCalledWith(9, 'c3', false, false, { action: action('cancel') });
        finish({ message: message(62, 'assistant', 'Done.'), error: null });
        await sending;
    });

    it('sends a late form’s answer as the next message, and shows its call as answered', async () => {
        const surface = { version: '1.0' as const, createSurface: { surfaceId: 'form_c1', components: [{ id: 'root', component: 'Column', children: [] }], dataModel: {} } };
        const call: ToolCallRecord = {
            id: 'c1',
            round: 1,
            at: 0,
            provider: 'form',
            providerName: 'Form',
            providerIcon: '📝',
            tool: 'ask',
            args: '{}',
            result: 'expired',
            isError: false,
            durationMs: 0,
            form: { title: 'Log a workout', surface, outcome: 'expired' }
        };
        const answer = { name: 'submit', surfaceId: 'form_c1', sourceComponentId: 'form_submit', timestamp: '2026-12-05T10:00:00Z', context: { sets: 3 }, userMessage: 'Log it' };
        const api = fakeApi({
            get: vi.fn(async (id: number) => conversation(id, [message(1, 'user', 'Log my workout'), { ...message(2, 'assistant', 'Fill it in when you’re ready.'), tools: [call] }])),
            send: vi.fn(async (id: number, input: { text: string }, handlers?: ReplyHandlers) =>
                replied(handlers, { ...message(3, 'user', input.text) }, id, ['Logged.'], { message: message(4, 'assistant', 'Logged.') })
            )
        });
        const store = createConversationStore(api);
        await store.open(9);
        expect((await store.sendForm(call, answer)).sent).toBe(true);
        expect(api.send).toHaveBeenCalledWith(9, { text: 'Log it', form: { callId: 'c1', action: answer } }, expect.anything());
        expect(store.state.messages.find((shown) => shown._id === 2)?.tools?.[0]?.form).toMatchObject({ outcome: 'answered', late: true, answer });
    });

    it('tells onTool each call of the reply with the conversation it is in (the bubble runs the page’s actions there)', async () => {
        const act: ToolCallView = {
            id: 'c1',
            round: 1,
            at: 0,
            provider: 'screen',
            providerName: 'Screen',
            providerIcon: '🧭',
            tool: 'act',
            args: '{"action":"fold-all"}',
            result: '',
            isError: false,
            durationMs: 0,
            status: 'running'
        };
        const api = fakeApi({
            create: vi.fn(async ({ text }: { text: string }, handlers?: ReplyHandlers) => {
                handlers?.saved?.(message(51, 'user', text), 50);
                handlers?.tool?.(act);
                return { message: message(52, 'assistant', 'Folded.'), error: null };
            })
        });
        const store = createConversationStore(api);
        await store.open(null);
        const onTool = vi.fn();
        await store.send('Fold all', { onTool });
        expect(onTool).toHaveBeenCalledExactlyOnceWith(act, 50);
    });

    it('shows a reply written for a device live in the conversation on screen, its question answered here, then the saved messages', async () => {
        const waiting: ToolCallView = {
            id: 'c1',
            round: 1,
            at: 0,
            provider: 'shop',
            providerName: 'Shop',
            providerIcon: '🛒',
            tool: 'buy',
            args: '{}',
            result: '',
            isError: false,
            durationMs: 0,
            status: 'waiting',
            approval: { summary: 'Buy it' }
        };
        let messages = [message(1, 'user', 'Earlier')];
        const api = fakeApi({ get: vi.fn(async (id: number) => conversation(id, messages)) });
        const store = createConversationStore(api);
        await store.open(9);
        // Another conversation's reply isn't shown.
        store.follow({ conversation: 8, text: 'Elsewhere', thinking: '', tools: [], done: false });
        expect(store.state.sending).toBe(false);
        // The device's message is saved: the screen loads it, and shows the reply as it goes.
        messages = [...messages, { ...message(2, 'user', 'Buy the shoes'), device: { id: 7, name: 'Pixel 6' } }];
        store.follow({ conversation: 9, text: 'Let me', thinking: '', tools: [], done: false });
        await vi.waitFor(() => expect(store.state.messages.map((m) => m._id)).toEqual([1, 2]));
        expect(store.state).toMatchObject({ sending: true, streaming: 'Let me' });
        store.follow({ conversation: 9, text: 'Let me check.', thinking: '', tools: [waiting], done: false });
        await store.approve(waiting, true);
        expect(api.approve).toHaveBeenCalledWith(9, 'c1', true, false);
        // Done: the saved messages, and nothing being written.
        messages = [...messages, message(3, 'assistant', 'Let me check. Bought.')];
        store.follow({ conversation: 9, text: 'Let me check. Bought.', thinking: '', tools: [], done: true });
        expect(store.state.sending).toBe(false);
        await vi.waitFor(() => expect(store.state.messages.map((m) => m._id)).toEqual([1, 2, 3]));
    });

    it('lists the chat models by engine, and replies with the one chosen', async () => {
        const view: EngineListView = {
            issues: [],
            defaultModel: 'basalt/flash',
            voice: { stt: null, tts: null },
            gateway: null,
            engines: [
                engineView('llama', 'running', [
                    ['qwen', 'chat', 'loaded'],
                    ['gemma', 'chat', 'unloaded']
                ]),
                engineView('audio', 'running', [['asr', 'stt', 'loaded']]),
                engineView('basalt', 'stopped', [])
            ]
        };
        const api = fakeApi({ get: vi.fn(async (id: number) => conversation(id, [], id === 8 ? { model: 'llama/gemma' } : {})) });
        const store = createConversationStore(api, { list: vi.fn(async () => view) });
        await store.loadModels();
        expect(store.state.models).toEqual([
            {
                engine: 'llama',
                name: 'LLAMA',
                status: 'running',
                models: [
                    { ref: 'llama/qwen', name: 'qwen', state: 'loaded', effort: null },
                    { ref: 'llama/gemma', name: 'gemma', state: 'unloaded', effort: null }
                ]
            }
        ]);

        // A new conversation: the default, until another is picked; it goes with the first message.
        expect(store.currentModel()).toBe('basalt/flash');
        await store.chooseModel('llama/qwen');
        expect(store.currentModel()).toBe('llama/qwen');
        expect(api.update).not.toHaveBeenCalled();
        await store.send('Hello');
        expect(api.create).toHaveBeenCalledWith({ text: 'Hello', model: 'llama/qwen' }, expect.anything());
        expect(store.state.conversation?.model).toBe('llama/qwen');
        expect(store.state.newModel).toBeNull();

        // An open conversation: its own model, else the default; picking one saves it.
        await store.open(7);
        expect(store.currentModel()).toBe('basalt/flash');
        await store.open(8);
        expect(store.currentModel()).toBe('llama/gemma');
        await store.chooseModel('llama/qwen');
        expect(api.update).toHaveBeenCalledWith(8, { model: 'llama/qwen' });
        expect(store.currentModel()).toBe('llama/qwen');
    });

    it('replies as the agent chosen, with its model unless one is picked; choosing an agent clears the model', async () => {
        const base = { icon: '', description: '', prompt: '', skills: [], builtIn: false, isDefault: false, createdAt: at(0), updatedAt: at(0) };
        const agents: Agent[] = [
            { ...base, _id: 1, name: 'Jarvis', builtIn: true, isDefault: true },
            { ...base, _id: 2, name: 'Chef', model: 'llama/chef' }
        ];
        const api = fakeApi({ get: vi.fn(async (id: number) => conversation(id, [], { agent: 2, model: 'llama/picked' })) });
        const view: EngineListView = { issues: [], defaultModel: 'llama/default', voice: { stt: null, tts: null }, gateway: null, engines: [] };
        const store = createConversationStore(api, { list: vi.fn(async () => view) }, { list: vi.fn(async () => ({ sharedPrompt: '', agents })) });
        await store.loadModels();
        await store.loadAgents();

        // A new conversation: the default agent and the default model; Chef brings its model; a model picked wins.
        expect([store.currentAgent()?.name, store.currentModel()]).toEqual(['Jarvis', 'llama/default']);
        await store.chooseAgent(2);
        expect([store.currentAgent()?.name, store.currentModel()]).toEqual(['Chef', 'llama/chef']);
        await store.chooseModel('llama/other');
        expect(store.currentModel()).toBe('llama/other');
        await store.chooseAgent(2);
        expect(store.currentModel()).toBe('llama/chef');
        await store.send('Hello');
        expect(api.create).toHaveBeenCalledWith({ text: 'Hello', agent: 2 }, expect.anything());
        expect(store.state.conversation).toMatchObject({ agent: 2 });
        expect(store.state.newAgent).toBeNull();

        // An open conversation: its agent and model; another agent is saved, and clears the model.
        await store.open(8);
        expect([store.currentAgent()?.name, store.currentModel()]).toEqual(['Chef', 'llama/picked']);
        await store.chooseAgent(1);
        expect(api.update).toHaveBeenCalledWith(8, { agent: 1 });
        expect([store.currentAgent()?.name, store.currentModel()]).toEqual(['Jarvis', 'llama/default']);
    });

    it("picks the effort and temperature: the conversation's, else the agent's, else the model's; an agent clears them", async () => {
        const base = { icon: '', description: '', prompt: '', skills: [], builtIn: false, isDefault: false, createdAt: at(0), updatedAt: at(0) };
        const agents: Agent[] = [
            { ...base, _id: 1, name: 'Jarvis', builtIn: true, isDefault: true },
            { ...base, _id: 2, name: 'Coder', effort: 'high', temperature: 0.2 }
        ];
        const engine = engineView('llama', 'running', [['qwen', 'chat', 'loaded']]);
        engine.models[0]!.effort = 'low';
        const view: EngineListView = { issues: [], defaultModel: 'llama/qwen', voice: { stt: null, tts: null }, gateway: null, engines: [engine] };
        const api = fakeApi({ get: vi.fn(async (id: number) => conversation(id, [], { agent: 2, effort: 'off' })) });
        const store = createConversationStore(api, { list: vi.fn(async () => view) }, { list: vi.fn(async () => ({ sharedPrompt: '', agents })) });
        await store.loadModels();
        await store.loadAgents();

        // A new conversation: the model's effort, no temperature; the agent's; then one picked, sent with the first message.
        expect([store.currentEffort(), store.currentTemperature()]).toEqual([
            { value: 'low', from: 'model' },
            { value: null, from: null }
        ]);
        await store.chooseAgent(2);
        expect([store.currentEffort(), store.currentTemperature()]).toEqual([
            { value: 'high', from: 'agent' },
            { value: 0.2, from: 'agent' }
        ]);
        await store.chooseEffort('max');
        await store.chooseTemperature(1);
        expect([store.currentEffort().value, store.currentTemperature().value]).toEqual(['max', 1]);
        await store.send('Hello');
        expect(api.create).toHaveBeenCalledWith({ text: 'Hello', agent: 2, effort: 'max', temperature: 1 }, expect.anything());
        expect(store.state.conversation).toMatchObject({ effort: 'max', temperature: 1 });
        expect([store.state.newEffort, store.state.newTemperature]).toEqual([null, null]);

        // An open conversation: its own; a change is saved, null goes back to the agent's, another agent clears them.
        await store.open(8);
        expect(store.currentEffort()).toEqual({ value: 'off', from: 'conversation' });
        await store.chooseTemperature(0.7);
        expect(api.update).toHaveBeenCalledWith(8, { temperature: 0.7 });
        await store.chooseEffort(null);
        expect(api.update).toHaveBeenCalledWith(8, { effort: null });
        expect(store.currentEffort()).toEqual({ value: 'high', from: 'agent' });
        await store.chooseAgent(1);
        expect([store.currentEffort(), store.currentTemperature()]).toEqual([
            { value: 'low', from: 'model' },
            { value: null, from: null }
        ]);
    });

    it('asks for the reply spoken when the speaker is on and there is a voice, and plays its audio', async () => {
        const audio = { seq: 0, rate: 24000, channels: 1, pcm: 'AAA=', text: 'Hi.' };
        const api = fakeApi({
            send: vi.fn(async (id, { text, speak }, handlers) => {
                handlers?.saved?.(message(61, 'user', text), id);
                if (speak) {
                    handlers?.audio?.(audio);
                    handlers?.audioError?.(new ApiError(502, 'api.engine.speechFailed', { params: { name: 'audio.cpp', reason: 'no voice' } }));
                }
                return { message: message(62, 'assistant', 'Hi.'), error: null };
            })
        });
        const played = vi.fn();
        let tts: string | null = null;
        const store = createConversationStore(api, undefined, undefined, { audio: played }, { speaker: () => tts });
        await store.open(9);
        // No voice model known yet: not spoken.
        await store.send('one');
        expect(api.send).toHaveBeenLastCalledWith(9, { text: 'one' }, expect.anything());

        tts = 'audio/tts';
        await store.send('two');
        expect(api.send).toHaveBeenLastCalledWith(9, { text: 'two', speak: true }, expect.anything());
        expect(played).toHaveBeenCalledWith(audio);
        expect(store.state.speechError).toBe('audio.cpp could not speak: no voice');

        store.state.speak = false;
        await store.send('three');
        expect(api.send).toHaveBeenLastCalledWith(9, { text: 'three' }, expect.anything());
        expect(store.state.speechError).toBe('');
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

describe('reply stats', () => {
    it('names a model without its engine, and writes durations and counts short', () => {
        expect(modelName('llama/unsloth/Qwen3-8B')).toBe('unsloth/Qwen3-8B');
        expect(shortDuration(850)).toBe('850 ms');
        expect(shortDuration(4210)).toBe('4.2 s');
        expect(shortDuration(38_400)).toBe('38 s');
        expect(shortDuration(125_000)).toBe('2 min 5 s');
        expect(shortCount(850)).toBe('850');
        expect(shortCount(1000)).toBe('1k');
        expect(shortCount(12_345)).toBe('12k');
        expect(shortCount(9_876)).toBe('9.9k');
        expect(shortCount(262_144)).toBe('262k');
        expect(shortCount(1_048_576)).toBe('1.05M');
    });

    it('says how full the context is after the last reply, for the model in use', () => {
        const reply = (stats: ConversationMessage['stats'], model = 'llama/q'): ConversationMessage => ({ ...message(2, 'assistant', 'x'), model, stats });
        const messages = [message(1, 'user', 'a'), reply({ durationMs: 1, inputTokens: 900, outputTokens: 100, contextSize: 4000 })];
        expect(contextUse(messages, 'llama/q')).toEqual({ used: 1000, size: 4000, share: 0.25 });
        // Another model now: its context is another size.
        expect(contextUse(messages, 'llama/other')).toBeNull();
        // The last reply that has stats counts, and it must know the size.
        expect(contextUse([...messages, message(3, 'user', 'b')], 'llama/q')).toEqual({ used: 1000, size: 4000, share: 0.25 });
        expect(contextUse([reply({ durationMs: 1, inputTokens: 9 })], 'llama/q')).toBeNull();
        expect(contextUse([reply({ durationMs: 1, inputTokens: 5000, contextSize: 4000 })], null)?.share).toBe(1);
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

describe('voices and replays', () => {
    it('lists the speech models by engine', () => {
        const view = {
            engines: [
                engineView('audio', 'running', [
                    ['Qwen3-TTS', 'tts' as 'chat', 'loaded'],
                    ['asr', 'stt', null]
                ]),
                engineView('llama', 'running', [
                    ['qwen', 'chat', 'loaded'],
                    ['Qwen3-TTS', 'tts' as 'chat', null]
                ])
            ]
        } as unknown as EngineListView;
        expect(modelGroups(view, 'tts').map((group) => [group.engine, group.models.map((model) => model.ref)])).toEqual([
            ['audio', ['audio/Qwen3-TTS']],
            ['llama', ['llama/Qwen3-TTS']]
        ]);
        expect(modelGroups(view).map((group) => group.engine)).toEqual(['llama']);
    });

    it('leaves the models of an engine turned off out of every picker, and marks a choice of one', () => {
        const off = { ...engineView('basalt', 'stopped', [['flash', 'chat', null]]), enabled: false };
        const view = {
            engines: [engineView('llama', 'running', [['qwen', 'chat', 'loaded']]), off, { ...engineView('audio', 'stopped', [['Qwen3-TTS', 'tts' as 'chat', null]]), enabled: false }]
        } as unknown as EngineListView;
        expect(modelGroups(view).map((group) => group.engine)).toEqual(['llama']);
        expect(modelGroups(view, 'tts')).toEqual([]);
        expect(disabledEngines(view)).toEqual(['basalt', 'audio']);
        expect(engineOff('basalt/flash', disabledEngines(view))).toBe(true);
        expect(engineOff('llama/qwen', disabledEngines(view))).toBe(false);
        expect(engineOff(null, disabledEngines(view))).toBe(false);
    });

    it('offers the speeds, the current one among them, and names a message to the reader', () => {
        expect(speedChoices(1.2)).toContain(1.2);
        expect(speedChoices(1.25)).toEqual([0.8, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2]);
        expect(speedLabel(1.5)).toBe('1.5×');
        expect(messageKey(12)).toBe('message:12');
        expect(messageKey('live')).toBe('message:live');
    });

    it('says a reply again: its audio goes to the page, and a failure shows', async () => {
        const audio: ReplyAudio = { seq: 0, rate: 24000, channels: 1, pcm: 'AAA=', text: 'Hi.' };
        const api = fakeApi({
            get: vi.fn(async (id: number) => conversation(id, [message(1, 'user', 'Hi'), message(2, 'assistant', 'Hi.')])),
            speak: vi.fn(async (_id, _messageId, handlers) => {
                handlers.audio?.(audio);
                return { message: null, error: null };
            })
        });
        const played = vi.fn();
        const store = createConversationStore(api, undefined, undefined, { audio: played });
        await store.open(9);
        const replay = store.replay(2);
        expect(store.state.replaying).toBe(2);
        await replay;
        expect(api.speak).toHaveBeenCalledWith(9, 2, expect.anything(), expect.any(AbortSignal));
        expect(played).toHaveBeenCalledWith(audio);
        expect(store.state.replaying).toBeNull();

        api.speak = vi.fn(async () => ({ message: null, error: new ApiError(502, 'api.engine.speechFailed', { params: { name: 'llama.cpp', reason: 'no mmproj' } }) }));
        await store.replay(2);
        expect(store.state.speechError).toBe('llama.cpp could not speak: no mmproj');
    });

    it('stops a replay when stopped, when another starts, and when a message is sent', async () => {
        const signals: AbortSignal[] = [];
        const api = fakeApi({
            speak: vi.fn(
                (_id, _messageId, _handlers, signal) =>
                    new Promise<ReplyEnd>((resolve) => {
                        signals.push(signal!);
                        signal!.addEventListener('abort', () => resolve({ message: null, error: null }));
                    })
            )
        });
        const store = createConversationStore(api);
        await store.open(9);
        const first = store.replay(2);
        const second = store.replay(3);
        expect(signals[0]!.aborted).toBe(true);
        expect(store.state.replaying).toBe(3);
        store.stopReplay();
        expect(signals[1]!.aborted).toBe(true);
        expect(store.state.replaying).toBeNull();
        await Promise.all([first, second]);

        const third = store.replay(2);
        await store.send('hello');
        expect(signals[2]!.aborted).toBe(true);
        await third;
    });
});
