import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from '../../src/db/index.ts';
import {
    ConversationModel,
    EchoResponder,
    EngineResponder,
    earlierNotes,
    withNotes,
    type ConversationResponder,
    type ReplyAudio,
    type ReplyEvents,
    type ReplyOptions,
    type ReplyPiece,
    type Speaker
} from '../../src/models/conversation.ts';
import { AppError, StatusCode, createLogger } from '../../src/utility/index.ts';
import { Toolset, toolName } from '../../src/tools/index.ts';
import type { Agent, Conversation } from '../../src/types/index.ts';

let dir: string;
let db: Database;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-conversation-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const model = (responder: ConversationResponder = new EchoResponder()) => new ConversationModel({ logger: createLogger({ console: false }), db, responder });

/** Events that record what they were told. */
function recorder() {
    const seen: string[] = [];
    const events: ReplyEvents = {
        saved: (message, conversationId) => seen.push(`saved ${message.role}:${message.text} in ${conversationId}`),
        delta: (text) => seen.push(`delta ${text}`)
    };
    return { seen, events, deltas: () => seen.filter((line) => line.startsWith('delta ')).map((line) => line.slice(6)) };
}

const signal = () => new AbortController().signal;
const at = new Date();
const conversationOf = (messages: Conversation['messages'], extra: Partial<Conversation> = {}): Conversation => ({
    _id: 1,
    title: '',
    pinned: false,
    createdAt: at,
    updatedAt: at,
    messages,
    ...extra
});

/** A responder that yields what it's given, and can wait between pieces or fail. */
class ScriptedResponder implements ConversationResponder {
    pieces: ReplyPiece[] = [
        { agent: { _id: 5, name: 'Chef', icon: '👨‍🍳' } },
        { model: 'fake/model' },
        { text: 'Hello' },
        { text: ' there' },
        { stats: { inputTokens: 12, outputTokens: 2, tokensPerSecond: 40, contextSize: 4096 } }
    ];
    /** Throws this after the pieces. */
    failWith: Error | null = null;
    /** Waits for this before each text piece after the first. */
    gate: Promise<void> | null = null;
    seen: Conversation[] = [];
    options: ReplyOptions[] = [];

    async *reply(conversation: Conversation, signal: AbortSignal, options: ReplyOptions = {}): AsyncIterable<ReplyPiece> {
        this.seen.push(conversation);
        this.options.push(options);
        let texts = 0;
        for (const piece of this.pieces) {
            if ('text' in piece && texts++ > 0 && this.gate) await this.gate;
            if (signal.aborted) return;
            yield piece;
        }
        if (this.failWith) throw this.failWith;
    }
}

const key = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? `${error.statusCode} ${error.key}` : String(error);
    }
    return 'no error';
};

describe('EchoResponder', () => {
    it('quotes the last user message in Markdown, a word at a time', async () => {
        const pieces: ReplyPiece[] = [];
        for await (const piece of new EchoResponder().reply(conversationOf([{ _id: 2, role: 'user', text: 'One\n\nTwo', createdAt: at }]), signal())) pieces.push(piece);
        expect(pieces.length).toBeGreaterThan(2);
        expect(pieces.map((piece) => ('text' in piece ? piece.text : '')).join('')).toBe('You said:\n\n> One\n>\n> Two');
    });
});

describe('EngineResponder', () => {
    const engines = (defaultModel?: string) => {
        const calls: { ref: string; messages: unknown }[] = [];
        return {
            calls,
            defaultModel: () => defaultModel,
            async *chat(ref: string, messages: unknown) {
                calls.push({ ref, messages });
                yield { text: 'Hi' };
            }
        };
    };
    const collect = async (responder: ConversationResponder, conversation: Conversation) => {
        const pieces: ReplyPiece[] = [];
        for await (const piece of responder.reply(conversation, signal())) pieces.push(piece);
        return pieces;
    };
    const messages: Conversation['messages'] = [
        { _id: 1, role: 'user', text: 'one', createdAt: at },
        { _id: 2, role: 'assistant', text: 'two', createdAt: at, model: 'x/y' },
        { _id: 3, role: 'user', text: 'three', createdAt: at }
    ];

    /** Fake agents: Jarvis (the default, no model) and Chef (with a model and a prompt). */
    const agents = (systemFor: (agent: Agent) => string = (agent) => `system for ${agent.name}`) => {
        const base = { icon: '', description: '', prompt: '', skills: [], builtIn: false, isDefault: false, createdAt: at, updatedAt: at };
        const list: Agent[] = [
            { ...base, _id: 10, name: 'Jarvis', icon: '🤖', builtIn: true, isDefault: true },
            { ...base, _id: 11, name: 'Chef', icon: '👨‍🍳', model: 'llama/chef-model' }
        ];
        return {
            resolve: async (id?: number) => list.find((agent) => agent._id === id) ?? list[0]!,
            systemPrompt: async (agent: Agent) => systemFor(agent),
            fill: (_agent: Agent, text: string) => text
        };
    };
    const jarvis = { agent: { _id: 10, name: 'Jarvis', icon: '🤖' } };
    const chef = { agent: { _id: 11, name: 'Chef', icon: '👨‍🍳' } };

    it('sizes each part of what the next reply reads', async () => {
        const list: Conversation['messages'] = [
            { _id: 1, role: 'user', text: 'héllo', createdAt: at },
            { _id: 2, role: 'assistant', text: 'abcd', createdAt: at, model: 'x/y' }
        ];
        const withPrompt = { ...agents(() => 'SHARED\n\nOWN'), resolve: async () => ({ ...(await agents().resolve()), prompt: 'OWN' }) };
        const context = await new EngineResponder(engines(), withPrompt).context(conversationOf(list));
        expect(context.parts).toEqual([
            { key: 'instructions', bytes: 6 },
            { key: 'agent', bytes: 3 },
            { key: 'messages', bytes: 6 },
            { key: 'replies', bytes: 4 }
        ]);
        expect(context.bytes).toBe(19);
    });

    it('puts the screen before a message: the latest in full, earlier ones short, and counts it as its own part', async () => {
        const screen = { app: 'todo', title: 'To-do › Home', selected: [{ kind: 'todo', _id: 123, label: 'Buy milk' }], view: 'Groceries: Buy milk (123)' };
        const list: Conversation['messages'] = [
            { _id: 1, role: 'user', text: 'one', createdAt: at, screen },
            { _id: 2, role: 'assistant', text: 'two', createdAt: at, model: 'x/y' },
            { _id: 3, role: 'user', text: 'mark it done', createdAt: at, screen: { ...screen, selected: [] } }
        ];
        const fake = engines('llama/default');
        await collect(new EngineResponder(fake, agents()), conversationOf(list));
        const sent = (fake.calls[0]!.messages as { content: string }[]).map((message) => message.content);
        expect(sent[1]).toBe('<screen app="todo" title="To-do › Home" selected="todo 123: Buy milk"/>\n\none');
        expect(sent[3]).toMatch(/^<screen app="todo" title="To-do › Home">\n\[What the user has open/);
        expect(sent[3]).toContain('\nSelected: nothing\nOn screen:\nGroceries: Buy milk (123)\n</screen>\n\nmark it done');

        const context = await new EngineResponder(
            engines(),
            agents(() => '')
        ).context(conversationOf(list));
        const size = (key: string) => context.parts.find((part) => part.key === key)?.bytes;
        expect(size('messages')).toBe(Buffer.byteLength('onemark it done'));
        expect(size('screen')).toBe(Buffer.byteLength(sent[1]!) + Buffer.byteLength(sent[3]!) - Buffer.byteLength('onemark it done'));
    });

    it('replies as the default agent, its system message first, then the messages as chat messages', async () => {
        const fake = engines('llama/default');
        expect(await collect(new EngineResponder(fake, agents()), conversationOf(messages))).toEqual([jarvis, { model: 'llama/default' }, { text: 'Hi' }]);
        expect(fake.calls[0]).toEqual({
            ref: 'llama/default',
            messages: [
                { role: 'system', content: 'system for Jarvis' },
                { role: 'user', content: 'one' },
                { role: 'assistant', content: 'two' },
                { role: 'user', content: 'three' }
            ]
        });
    });

    it('puts what it remembers in the system prompt before the tools, and asks for the lookup tool only when some is left out', async () => {
        const fake = engines('llama/default');
        const extras: string[] = [];
        const asked: (boolean | undefined)[] = [];
        const base = agents();
        const spying = {
            ...base,
            systemPrompt: async (_agent: Agent, _now?: Date, extra = '') => {
                extras.push(extra);
                return `system\n${extra}`;
            }
        };
        const tools = {
            toolset: async (_agent: unknown, _fill?: unknown, _id?: number, options?: { recall?: boolean }) => {
                asked.push(options?.recall);
                return new Toolset({ tools: [] });
            }
        };
        const block = { text: 'Memory, what {{user}} has told you.\n- [instruction] Be brief.', recall: false };
        const memory = { block: async (agentId?: number) => (agentId === 10 ? block : { text: '', recall: true }) };
        await collect(new EngineResponder(fake, spying, undefined, tools, memory), conversationOf(messages));
        expect(extras).toEqual([block.text]);
        expect(asked).toEqual([false]);
        expect((fake.calls[0]!.messages as { content: string }[])[0]!.content).toContain('- [instruction] Be brief.');
        // For the agent with more remembered than fits, the lookup is asked for.
        await collect(new EngineResponder(fake, spying, undefined, tools, memory), { ...conversationOf(messages), agent: 11 });
        expect(asked).toEqual([false, true]);

        // And the context meter counts it as a part of its own.
        const context = await new EngineResponder(
            engines(),
            agents(() => ''),
            undefined,
            undefined,
            memory
        ).context(conversationOf(messages));
        expect(context.parts.find((part) => part.key === 'memory')?.bytes).toBe(Buffer.byteLength(block.text));
    });

    it('replies fresh, from the last message alone, and asks for read-only tools when told to (a scheduled task)', async () => {
        const fake = engines('llama/default');
        const asked: { readOnly?: boolean }[] = [];
        const tools = {
            toolset: async (_agent: unknown, _fill?: unknown, _id?: number, options?: { readOnly?: boolean }) => {
                asked.push(options ?? {});
                return new Toolset({ tools: [] });
            }
        };
        for await (const _piece of new EngineResponder(fake, agents(), undefined, tools).reply(conversationOf(messages), signal(), { fresh: true, readOnly: true })) void _piece;
        expect(fake.calls[0]!.messages).toEqual([
            { role: 'system', content: 'system for Jarvis' },
            { role: 'user', content: 'three' }
        ]);
        // A scheduled task's message has no screen: screen__open isn't offered.
        expect(asked).toEqual([{ readOnly: true, recall: false, model: expect.any(String), screen: false, unattended: false, readOutside: false }]);
    });

    it('asks for the Screen tool when the latest message was sent from a screen (docs/bubble.md, Step 3)', async () => {
        const asked: { screen?: boolean }[] = [];
        const tools = {
            toolset: async (_agent: unknown, _fill?: unknown, _id?: number, options?: { screen?: boolean }) => {
                asked.push(options ?? {});
                return new Toolset({ tools: [] });
            }
        };
        const withScreen = [...messages.slice(0, -1), { ...messages.at(-1)!, screen: { app: 'todo', title: 'To-do › Home' } }];
        for await (const _piece of new EngineResponder(engines('llama/default'), agents(), undefined, tools).reply(conversationOf(withScreen), signal())) void _piece;
        // An earlier message's screen doesn't count: only the latest one's tab can be moved.
        const earlier = [{ ...messages[0]!, screen: { app: 'todo', title: 'To-do › Home' } }, ...messages.slice(1)];
        for await (const _piece of new EngineResponder(engines('llama/default'), agents(), undefined, tools).reply(conversationOf(earlier), signal())) void _piece;
        expect(asked.map((options) => options.screen)).toEqual([true, false]);
    });

    it('goes on from a stopped reply: its thinking, tool calls and text as notes after the user’s last message', async () => {
        const fake = engines('llama/default');
        const earlier: Conversation['messages'][number] = {
            _id: 4,
            role: 'assistant',
            text: 'Half an',
            createdAt: at,
            thinking: 'Look it up.',
            stopped: true,
            tools: [{ id: 'c1', round: 1, at: 0, provider: 'clock', providerName: 'Clock', providerIcon: '', tool: 'now', args: '{}', result: 'noon', isError: false, durationMs: 1 }]
        };
        const pieces: ReplyPiece[] = [];
        for await (const piece of new EngineResponder(fake, agents()).reply(conversationOf(messages), signal(), { earlier })) pieces.push(piece);
        const sent = fake.calls[0]!.messages as { role: string; content: string }[];
        expect(sent.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
        expect(sent[3]!.content).toBe(`three\n\n${earlierNotes(earlier)}`);
        expect(earlierNotes(earlier)).toContain('<earlier-thinking>\nLook it up.\n</earlier-thinking>');
        expect(earlierNotes(earlier)).toContain(`<earlier-tool-call name="${toolName('clock', 'now')}">\nArguments: {}\nResult: noon\n</earlier-tool-call>`);
        expect(earlierNotes(earlier)).toContain('<earlier-answer>\nHalf an\n</earlier-answer>');
    });

    it('puts notes after the text of a message with images, or alone in one with no text', () => {
        const image = { type: 'image_url' as const, image_url: { url: 'data:x' } };
        expect(withNotes([{ type: 'text', text: 'Look' }, image], 'N')).toEqual([{ type: 'text', text: 'Look\n\nN' }, image]);
        expect(withNotes('', 'N')).toBe('N');
    });

    it("picks the model: the conversation's, else the agent's, else the default", async () => {
        const fake = engines('llama/default');
        const responder = new EngineResponder(fake, agents());
        expect(await collect(responder, conversationOf(messages, { agent: 11, model: 'llama/chosen' }))).toEqual([chef, { model: 'llama/chosen' }, { text: 'Hi' }]);
        expect(await collect(responder, conversationOf(messages, { agent: 11 }))).toEqual([chef, { model: 'llama/chef-model' }, { text: 'Hi' }]);
        // A deleted agent: the default one.
        expect(await collect(responder, conversationOf(messages, { agent: 99 }))).toEqual([jarvis, { model: 'llama/default' }, { text: 'Hi' }]);
    });

    it("picks the effort and the temperature, each on its own: the conversation's, else the agent's, else the model's", async () => {
        const options: unknown[] = [];
        const fake = {
            defaultModel: () => 'llama/default',
            defaultEffort: (ref: string) => (ref === 'llama/chef-model' ? ('high' as const) : undefined),
            async *chat(_ref: string, _messages: unknown, _signal: AbortSignal, chatOptions?: unknown) {
                options.push(chatOptions);
                yield { text: 'Hi' };
            }
        };
        const careful = (systemFor: (agent: Agent) => string = () => '') => {
            const base = agents(systemFor);
            return { ...base, resolve: async (id?: number) => ({ ...(await base.resolve(id)), ...(id === 11 ? { temperature: 0.2 } : {}) }) };
        };
        const responder = new EngineResponder(fake, careful());
        // The model's default effort, the agent's temperature.
        expect((await collect(responder, conversationOf(messages, { agent: 11 })))[1]).toEqual({ model: 'llama/chef-model', effort: 'high', temperature: 0.2 });
        // The conversation's override both.
        expect((await collect(responder, conversationOf(messages, { agent: 11, effort: 'off', temperature: 0 })))[1]).toEqual({ model: 'llama/chef-model', effort: 'off', temperature: 0 });
        // Nothing set anywhere: nothing sent.
        expect((await collect(responder, conversationOf(messages)))[1]).toEqual({ model: 'llama/default' });
        expect(options).toEqual([{ effort: 'high', temperature: 0.2 }, { effort: 'off', temperature: 0 }, {}]);
    });

    it('sends no system message when there is none, and says so when there is no model', async () => {
        const fake = engines('llama/default');
        await collect(
            new EngineResponder(
                fake,
                agents(() => '')
            ),
            conversationOf(messages)
        );
        expect((fake.calls[0]!.messages as { role: string }[])[0]!.role).toBe('user');
        expect(await key(collect(new EngineResponder(engines(), agents()), conversationOf(messages)))).toBe('409 api.conversation.noModel');
    });
});

describe('ConversationModel', () => {
    it('records on the reply the effort and temperature it was written with', async () => {
        const responder = new ScriptedResponder();
        responder.pieces = [{ model: 'fake/model', effort: 'medium', temperature: 0.4 }, { text: 'Hi' }];
        const end = await model(responder).create({ text: 'Hello', effort: 'medium', temperature: 0.4 }, recorder().events, signal());
        expect(end.message).toMatchObject({ model: 'fake/model', effort: 'medium', temperature: 0.4 });
        expect(await model(responder).get(end._id)).toMatchObject({ effort: 'medium', temperature: 0.4 });
    });

    it('creates a conversation with its first message, then streams and saves the reply', async () => {
        const conversations = model(new ScriptedResponder());
        const { seen, events, deltas } = recorder();
        const end = await conversations.create({ text: 'Hello', model: 'fake/model' }, events, signal());
        expect(end.error).toBeUndefined();
        expect(seen[0]).toBe(`saved user:Hello in ${end._id}`);
        expect(deltas()).toEqual(['Hello', ' there']);
        expect(end.message).toMatchObject({ role: 'assistant', text: 'Hello there', model: 'fake/model', agent: { _id: 5, name: 'Chef', icon: '👨‍🍳' } });
        expect(end.message?.effort).toBeUndefined();
        expect(end.message!.stopped).toBeUndefined();
        expect(end.message!.stats).toMatchObject({ inputTokens: 12, outputTokens: 2, tokensPerSecond: 40, contextSize: 4096 });
        expect(end.message!.stats!.durationMs).toBeGreaterThanOrEqual(0);
        expect(end.message!.stats!.firstTokenMs).toBeGreaterThanOrEqual(0);

        const stored = await conversations.get(end._id);
        expect(stored).toMatchObject({ _id: end._id, title: '', pinned: false, model: 'fake/model' });
        expect(stored.messages.map((m) => [m.role, m.text])).toEqual([
            ['user', 'Hello'],
            ['assistant', 'Hello there']
        ]);
        expect(stored.messages[1]).toEqual(end.message);
        expect(stored.updatedAt).toEqual(end.message!.createdAt);
    });

    it('works out the speed from the token count when the engine gives none', async () => {
        const responder = new ScriptedResponder();
        responder.pieces = [{ text: 'a' }, { text: 'b' }, { stats: { outputTokens: 50 } }];
        let open!: () => void;
        responder.gate = new Promise((resolve) => (open = resolve));
        setTimeout(open, 50);
        const end = await model(responder).create({ text: 'x' }, recorder().events, signal());
        const stats = end.message!.stats!;
        expect(stats.tokensPerSecond).toBeGreaterThan(0);
        expect(stats.tokensPerSecond).toBeLessThanOrEqual(50 / 0.045);
        expect(stats.contextSize).toBeUndefined();
    });

    it("streams the model's thinking apart from the text, and saves it, its rounds a paragraph each, with its time", async () => {
        const responder = new ScriptedResponder();
        const done: ReplyPiece = {
            toolCall: { id: 'c1', round: 1, at: 0, provider: 'p', tool: 't', args: '{}', result: 'ok', isError: false, durationMs: 1, providerName: 'P', providerIcon: '', status: 'done' }
        };
        responder.pieces = [{ thinking: 'Look it' }, { thinking: ' up.' }, done, { stats: { outputTokens: 9 } }, { thinking: 'Found it.' }, { text: 'Here.' }];
        const thoughts: string[] = [];
        const { events, deltas } = recorder();
        const end = await model(responder).create({ text: 'x' }, { ...events, thinking: (text) => thoughts.push(text) }, signal());
        expect(thoughts).toEqual(['Look it', ' up.', '\n\nFound it.']);
        expect(deltas()).toEqual(['Here.']);
        expect(end.message).toMatchObject({ text: 'Here.', thinking: 'Look it up.\n\nFound it.' });
        expect(end.message!.stats!.thinkingMs).toBeGreaterThanOrEqual(0);
    });

    it('saves no thinking on a reply without any', async () => {
        const end = await model(new ScriptedResponder()).create({ text: 'x' }, recorder().events, signal());
        expect(end.message!.thinking).toBeUndefined();
        expect(end.message!.stats!.thinkingMs).toBeUndefined();
    });

    it('sends to a conversation, in order, even when sent at once', async () => {
        const conversations = model();
        const { _id } = await conversations.create({ text: 'First' }, recorder().events, signal());
        await Promise.all(['a', 'b', 'c'].map((text) => conversations.send(_id, { text }, recorder().events, signal())));
        const roles = (await conversations.get(_id)).messages.map((m) => `${m.role}:${m.text.replace('You said:\n\n> ', '')}`);
        expect(roles).toHaveLength(8);
        // Each reply follows its own message.
        for (let i = 0; i < roles.length; i += 2) expect(roles[i + 1]).toBe(roles[i]!.replace('user:', 'assistant:'));
    });

    it('keeps the dictations a message was spoken in, once each, and none on a typed one', async () => {
        const conversations = model();
        const { _id } = await conversations.create({ text: 'Spoken', dictations: [7, 9, 7] }, recorder().events, signal());
        await conversations.send(_id, { text: 'Typed' }, recorder().events, signal());
        const users = (await conversations.get(_id)).messages.filter((message) => message.role === 'user');
        expect(users.map((message) => message.dictations)).toEqual([[7, 9], undefined]);
    });

    it('keeps the screen a message was sent from, and none on one without', async () => {
        const conversations = model();
        const screen = { app: 'todo', title: 'To-do › Home', selected: [{ kind: 'todo', _id: 123, label: 'Buy milk' }] };
        const { _id } = await conversations.create({ text: 'Done', screen }, recorder().events, signal());
        await conversations.send(_id, { text: 'Typed' }, recorder().events, signal());
        const users = (await conversations.get(_id)).messages.filter((message) => message.role === 'user');
        expect(users.map((message) => message.screen)).toEqual([screen, undefined]);
    });

    it('keeps the message when the reply fails before a word, and retries it', async () => {
        const responder = new ScriptedResponder();
        responder.pieces = [{ model: 'fake/model' }];
        responder.failWith = new AppError(StatusCode.Conflict, 'api.engine.notRunning', { params: { name: 'Fake' } });
        const conversations = model(responder);
        const created = await conversations.create({ text: 'Hello' }, recorder().events, signal());
        expect(created.error?.key).toBe('api.engine.notRunning');
        expect(created.error?.params).toEqual({ name: 'Fake' });
        expect(created.message).toBeUndefined();
        expect((await conversations.get(created._id)).messages).toHaveLength(1);

        // A failure that isn't an AppError is "replyFailed".
        responder.failWith = new Error('the model is down');
        expect((await conversations.retry(created._id, recorder().events, signal())).error?.key).toBe('api.conversation.replyFailed');
        expect((await conversations.get(created._id)).messages).toHaveLength(1);

        responder.failWith = null;
        responder.pieces = [{ text: 'Late' }];
        const { seen, events } = recorder();
        const retried = await conversations.retry(created._id, events, signal());
        // A retry saves no user message.
        expect(seen).toEqual(['delta Late']);
        expect(retried.message).toMatchObject({ role: 'assistant', text: 'Late' });
        expect(await key(conversations.retry(created._id, recorder().events, signal()))).toBe('409 api.conversation.nothingToRetry');
    });

    it('saves what was written when the reply fails part-way, marked stopped', async () => {
        const responder = new ScriptedResponder();
        responder.failWith = new AppError(StatusCode.BadGateway, 'api.engine.replyFailed', { params: { name: 'Fake', reason: 'boom' } });
        const conversations = model(responder);
        const end = await conversations.create({ text: 'Hello' }, recorder().events, signal());
        expect(end.error?.key).toBe('api.engine.replyFailed');
        expect(end.message).toMatchObject({ text: 'Hello there', stopped: true });
        expect((await conversations.get(end._id)).messages).toHaveLength(2);
    });

    it('says so when the model writes nothing', async () => {
        const responder = new ScriptedResponder();
        responder.pieces = [{ model: 'fake/model' }, { stats: { outputTokens: 0 } }];
        const end = await model(responder).create({ text: 'Hello' }, recorder().events, signal());
        expect(end.error?.key).toBe('api.conversation.emptyReply');
        expect(end.message).toBeUndefined();
    });

    it('stops a reply on request, and saves it as it is', async () => {
        const responder = new ScriptedResponder();
        const conversations = model(responder);
        const { _id } = await conversations.create({ text: 'First' }, recorder().events, signal());

        let open!: () => void;
        let stopped = false;
        const events: ReplyEvents = {
            delta: () => {
                if (stopped) return;
                stopped = true;
                // After the first word: stop, then let the responder go on (it sees the signal and ends).
                expect(conversations.stopReply(_id)).toBe(true);
                open();
            }
        };
        responder.gate = new Promise((resolve) => (open = resolve));
        const end = await conversations.send(_id, { text: 'Again' }, events, signal());
        expect(end.error).toBeUndefined();
        expect(end.message).toMatchObject({ text: 'Hello', stopped: true });
        expect(conversations.stopReply(_id)).toBe(false);
    });

    it('stops when the caller goes away, and saves nothing when no word was written', async () => {
        const responder = new ScriptedResponder();
        responder.pieces = [{ model: 'fake/model' }, { text: 'never' }];
        const conversations = model(responder);
        const gone = new AbortController();
        gone.abort();
        const end = await conversations.create({ text: 'Hello' }, recorder().events, gone.signal);
        expect(end).toEqual({ _id: end._id });
        expect((await conversations.get(end._id)).messages).toHaveLength(1);
    });

    it('saves the thinking, marked stopped, when stopped before the model answered', async () => {
        const responder = new ScriptedResponder();
        responder.pieces = [{ model: 'fake/model' }, { thinking: 'Let me see' }, { text: 'never' }];
        const conversations = model(responder);
        // Stopped as the thinking arrives: the text after it never comes.
        const stop = new AbortController();
        const end = await conversations.create({ text: 'Why?' }, { ...recorder().events, thinking: () => stop.abort() }, stop.signal);
        expect(end.error).toBeUndefined();
        expect(end.message).toMatchObject({ role: 'assistant', text: '', thinking: 'Let me see', stopped: true });
        expect((await conversations.get(end._id)).messages).toHaveLength(2);
    });

    it('retries a stopped reply from the user’s message, replacing it, and goes on from it with its notes', async () => {
        const responder = new ScriptedResponder();
        responder.pieces = [{ model: 'fake/model' }, { thinking: 'Let me see' }, { text: 'never' }];
        const conversations = model(responder);
        const stop = new AbortController();
        const first = await conversations.create({ text: 'Why?' }, { ...recorder().events, thinking: () => stop.abort() }, stop.signal);
        const stopped = first.message!;
        expect(stopped).toMatchObject({ thinking: 'Let me see', stopped: true });

        // Stopped again before a word: nothing saved, and the stopped reply stays.
        responder.pieces = [{ model: 'fake/model' }, { text: 'Gone' }];
        const quick = new AbortController();
        quick.abort();
        expect(await conversations.retry(first._id, recorder().events, quick.signal)).toEqual({});
        expect((await conversations.get(first._id)).messages.at(-1)?._id).toBe(stopped._id);

        // Retry: the model sees the user's message alone, and the new reply takes the stopped one's place.
        responder.pieces = [{ model: 'fake/model' }, { text: 'Because.' }];
        const retried = await conversations.retry(first._id, recorder().events, signal());
        expect(responder.seen.at(-1)!.messages.map((message) => message.text)).toEqual(['Why?']);
        expect(responder.options.at(-1)).toEqual({ askOwner: expect.any(Function) });
        let messages = (await conversations.get(first._id)).messages;
        expect(messages.map((message) => message.text)).toEqual(['Why?', 'Because.']);
        expect(messages[1]!._id).toBe(retried.message!._id);
        // Answered and not stopped: nothing to retry.
        expect(await key(conversations.retry(first._id, recorder().events, signal()))).toBe('409 api.conversation.nothingToRetry');

        // Go on: the stopped reply is given to the responder.
        responder.pieces = [{ text: 'Half' }];
        responder.failWith = new Error('cut');
        const half = (await conversations.send(first._id, { text: 'More?' }, recorder().events, signal())).message!;
        expect(half.stopped).toBe(true);
        responder.failWith = null;
        responder.pieces = [{ text: 'Whole.' }];
        await conversations.retry(first._id, recorder().events, signal(), { goOn: true });
        expect(responder.options.at(-1)).toEqual({ earlier: half, askOwner: expect.any(Function) });
        messages = (await conversations.get(first._id)).messages;
        expect(messages.map((message) => message.text)).toEqual(['Why?', 'Because.', 'More?', 'Whole.']);
    });

    it('saves the thinking with the error when the model only thought', async () => {
        const responder = new ScriptedResponder();
        responder.pieces = [{ thinking: 'Hmm.' }];
        const end = await model(responder).create({ text: 'x' }, recorder().events, signal());
        expect(end.error?.key).toBe('api.conversation.emptyReply');
        expect(end.message).toMatchObject({ text: '', thinking: 'Hmm.', stopped: true });
    });

    it('lists pinned first, then the newest created (a new message does not move it)', async () => {
        const conversations = model();
        const create = async (text: string) => (await conversations.create({ text }, recorder().events, signal()))._id;
        const a = await create('a');
        const b = await create('b');
        const c = await create('c');
        expect((await conversations.list()).map((s) => s._id)).toEqual([c, b, a]);
        await conversations.update(a, { pinned: true });
        expect((await conversations.list()).map((s) => s._id)).toEqual([a, c, b]);
        // A later millisecond than c's reply, so b is the most recently updated: it stays below c.
        await new Promise((resolve) => setTimeout(resolve, 5));
        await conversations.send(b, { text: 'again' }, recorder().events, signal());
        expect((await conversations.list()).map((s) => s._id)).toEqual([a, c, b]);
    });

    it('renames (which counts as an update), and pins or changes the model (which do not)', async () => {
        const conversations = model();
        const { _id } = await conversations.create({ text: 'a' }, recorder().events, signal());
        const before = (await conversations.get(_id)).updatedAt;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await conversations.update(_id, { pinned: true, model: 'llama/other' });
        expect(await conversations.get(_id)).toMatchObject({ updatedAt: before, model: 'llama/other' });
        // Another agent clears the conversation's model (the agent's applies), unless a model comes with it.
        await conversations.update(_id, { agent: 7 });
        expect((await conversations.get(_id)).model).toBeUndefined();
        await conversations.update(_id, { agent: 8, model: 'llama/kept' });
        expect(await conversations.get(_id)).toMatchObject({ agent: 8, model: 'llama/kept', updatedAt: before });
        // Effort and temperature: set, cleared with null, and cleared by another agent like the model.
        await conversations.update(_id, { effort: 'low', temperature: 0.7 });
        expect(await conversations.get(_id)).toMatchObject({ effort: 'low', temperature: 0.7 });
        await conversations.update(_id, { effort: null });
        expect((await conversations.get(_id)).effort).toBeUndefined();
        await conversations.update(_id, { agent: 7 });
        expect((await conversations.get(_id)).temperature).toBeUndefined();
        await conversations.update(_id, { title: 'Named' });
        const named = await conversations.get(_id);
        expect(named).toMatchObject({ title: 'Named', pinned: true });
        expect(named.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    });

    it('says not found for a conversation that does not exist', async () => {
        const conversations = model();
        expect(await key(conversations.get(1))).toBe('404 api.conversation.notFound');
        expect(await key(conversations.update(1, { title: 'x' }))).toBe('404 api.conversation.notFound');
        expect(await key(conversations.delete(1))).toBe('404 api.conversation.notFound');
        expect(await key(conversations.send(1, { text: 'x' }, recorder().events, signal()))).toBe('404 api.conversation.notFound');
        expect(await key(conversations.retry(1, recorder().events, signal()))).toBe('404 api.conversation.notFound');
    });

    it('runs a scheduled task in a conversation of its own, made once and reused', async () => {
        const conversations = model();
        const task = { conversationId: null, title: 'Weather', agent: null, text: 'Umbrella?', allowChanges: false };
        const first = await conversations.runTask(task, signal());
        expect(first.message?.text).toBe('You said:\n\n> Umbrella?');
        const made = await conversations.get(first.conversationId);
        expect(made.title).toBe('⏰ Weather');
        expect(made.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
        const second = await conversations.runTask({ ...task, conversationId: first.conversationId, text: 'Again?' }, signal());
        expect(second.conversationId).toBe(first.conversationId);
        expect((await conversations.get(first.conversationId)).messages).toHaveLength(4);
        // Deleted: a new one is made.
        await conversations.delete(first.conversationId);
        expect((await conversations.runTask({ ...task, conversationId: first.conversationId }, signal())).conversationId).not.toBe(first.conversationId);
    });

    it('checks an agent it is given exists', async () => {
        const conversations = new ConversationModel({
            logger: createLogger({ console: false }),
            db,
            responder: new EchoResponder(),
            checkAgent: async (id) => {
                if (id !== 1) throw new AppError(StatusCode.NotFound, 'api.agent.notFound');
            }
        });
        expect(await key(conversations.create({ text: 'a', agent: 2 }, recorder().events, signal()))).toBe('404 api.agent.notFound');
        expect(await conversations.list()).toEqual([]);
        const { _id } = await conversations.create({ text: 'a', agent: 1 }, recorder().events, signal());
        expect((await conversations.get(_id)).agent).toBe(1);
        expect(await key(conversations.update(_id, { agent: 2 }))).toBe('404 api.agent.notFound');
    });

    it('deletes a conversation', async () => {
        const conversations = model();
        const { _id } = await conversations.create({ text: 'a' }, recorder().events, signal());
        await conversations.delete(_id);
        expect(await conversations.list()).toEqual([]);
        expect(await key(conversations.get(_id))).toBe('404 api.conversation.notFound');
    });
});

describe('speaking a reply', () => {
    /** A speaker that records what it says; it can fail on a sentence, or wait for `release` before each one. */
    class FakeSpeaker implements Speaker {
        said: string[] = [];
        failOn: string | null = null;
        gate: Promise<void> | null = null;
        async speak(text: string, signal: AbortSignal) {
            if (this.gate) await this.gate;
            if (signal.aborted) throw new Error('aborted');
            if (text === this.failOn) throw new AppError(StatusCode.BadGateway, 'api.engine.speechFailed', { params: { name: 'Audio', reason: 'no voice' } });
            this.said.push(text);
            return { rate: 24000, channels: 1, pcm: Buffer.from(text) };
        }
    }

    const speaking = (speaker: Speaker, pieces: ReplyPiece[]) => {
        const responder = new ScriptedResponder();
        responder.pieces = pieces;
        return new ConversationModel({ logger: createLogger({ console: false }), db, responder, speaker });
    };

    /** Events that record deltas, audio and audio errors, in the order they came. */
    function listener() {
        const seen: string[] = [];
        const audio: ReplyAudio[] = [];
        const events: ReplyEvents = {
            delta: (text) => seen.push(`delta ${text}`),
            audio: (chunk) => {
                audio.push(chunk);
                seen.push(`audio ${chunk.seq} ${chunk.text}`);
            },
            audioError: (error) => seen.push(`audio-error ${error.key}`)
        };
        return { seen, audio, events };
    }

    it('speaks each sentence once it is written, in order, before the reply ends', async () => {
        const speaker = new FakeSpeaker();
        const conversations = speaking(speaker, [{ text: 'Hello there. How ' }, { text: 'are you?\n- **milk**\n' }, { text: 'Bye' }]);
        const { seen, audio, events } = listener();
        const end = await conversations.create({ text: 'Hi', speak: true }, events, signal());
        expect(speaker.said).toEqual(['Hello there.', 'How are you?', 'milk', 'Bye']);
        expect(audio.map((chunk) => [chunk.seq, chunk.rate, chunk.channels, Buffer.from(chunk.pcm, 'base64').toString()])).toEqual([
            [0, 24000, 1, 'Hello there.'],
            [1, 24000, 1, 'How are you?'],
            [2, 24000, 1, 'milk'],
            [3, 24000, 1, 'Bye']
        ]);
        // The text never waits for the voice: the first sentence's audio follows its text.
        expect(seen.indexOf('audio 0 Hello there.')).toBeGreaterThan(seen.indexOf('delta Hello there. How '));
        expect(end.message).toMatchObject({ text: 'Hello there. How are you?\n- **milk**\nBye' });
        expect(end.message!.stopped).toBeUndefined();
    });

    it('speaks only when asked', async () => {
        const speaker = new FakeSpeaker();
        const { audio, events } = listener();
        await speaking(speaker, [{ text: 'Hello there.' }]).create({ text: 'Hi' }, events, signal());
        expect(audio).toEqual([]);
        expect(speaker.said).toEqual([]);
    });

    it('goes on in text when speaking fails, and says so once', async () => {
        const speaker = new FakeSpeaker();
        speaker.failOn = 'One.';
        const { seen, events } = listener();
        const end = await speaking(speaker, [{ text: 'One. Two. Three.' }]).create({ text: 'Hi', speak: true }, events, signal());
        expect(seen.filter((line) => line.startsWith('audio'))).toEqual(['audio-error api.engine.speechFailed']);
        expect(end.error).toBeUndefined();
        expect(end.message).toMatchObject({ text: 'One. Two. Three.' });
    });

    it('stops speaking on Stop; a reply already written is not marked stopped', async () => {
        const speaker = new FakeSpeaker();
        let release!: () => void;
        const conversations = speaking(speaker, [{ text: 'One. Two. Three.' }]);
        const { _id } = await conversations.create({ text: 'First' }, listener().events, signal());
        speaker.gate = new Promise((resolve) => (release = resolve));
        const { audio, events } = listener();
        const sending = conversations.send(_id, { text: 'Again', speak: true }, events, signal());
        // Let the text finish and the first sentence wait in the speaker, then stop.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(conversations.stopReply(_id)).toBe(true);
        release();
        const end = await sending;
        expect(audio).toEqual([]);
        expect(speaker.said).toEqual([]);
        expect(end.message).toMatchObject({ text: 'One. Two. Three.' });
        expect(end.message!.stopped).toBeUndefined();
    });

    it('says a saved reply again, sentence by sentence (the play button)', async () => {
        const speaker = new FakeSpeaker();
        const conversations = speaking(speaker, [{ text: 'Hello there. How are you?' }]);
        const { _id, message } = await conversations.create({ text: 'Hi' }, listener().events, signal());
        const { audio, events } = listener();
        expect(await conversations.speakMessage(_id, message!._id, events, signal())).toEqual({});
        expect(audio.map((chunk) => [chunk.seq, chunk.text])).toEqual([
            [0, 'Hello there.'],
            [1, 'How are you?']
        ]);
        const user = (await conversations.get(_id)).messages[0]!;
        await expect(conversations.speakMessage(_id, user._id, events, signal())).rejects.toMatchObject({ key: 'api.conversation.messageNotFound' });
        await expect(conversations.speakMessage(_id + 1, message!._id, events, signal())).rejects.toMatchObject({ key: 'api.conversation.notFound' });
        await expect(model().speakMessage(_id, message!._id, events, signal())).rejects.toMatchObject({ key: 'api.engine.noVoice' });
    });

    it('ends a replay with the error when speaking fails, and stops when aborted', async () => {
        const speaker = new FakeSpeaker();
        const conversations = speaking(speaker, [{ text: 'One. Two. Three.' }]);
        const { _id, message } = await conversations.create({ text: 'Hi' }, listener().events, signal());
        speaker.failOn = 'Two.';
        const { audio, events } = listener();
        const end = await conversations.speakMessage(_id, message!._id, events, signal());
        expect(end.error?.key).toBe('api.engine.speechFailed');
        expect(audio.map((chunk) => chunk.text)).toEqual(['One.']);

        speaker.failOn = null;
        const controller = new AbortController();
        const later = listener();
        let release!: () => void;
        speaker.gate = new Promise((resolve) => (release = resolve));
        const replay = conversations.speakMessage(_id, message!._id, later.events, controller.signal);
        controller.abort();
        release();
        expect(await replay).toEqual({});
        expect(later.audio).toEqual([]);
    });

    it('speaks a retried reply when asked', async () => {
        const speaker = new FakeSpeaker();
        const responder = new ScriptedResponder();
        responder.pieces = [];
        responder.failWith = new Error('down');
        const conversations = new ConversationModel({ logger: createLogger({ console: false }), db, responder, speaker });
        const { _id } = await conversations.create({ text: 'Hi', speak: true }, listener().events, signal());
        responder.failWith = null;
        responder.pieces = [{ text: 'Back now.' }];
        const { audio, events } = listener();
        await conversations.retry(_id, events, signal(), { speak: true });
        expect(audio.map((chunk) => chunk.text)).toEqual(['Back now.']);
    });
});

describe('a page’s action waiting for the tab (docs/bubble.md, Step 5)', () => {
    it('gives the tab’s answer to the call it waits for, once, and only in its conversation', async () => {
        const conversations = model();
        const waiting = conversations.awaitAction(1, 'call_1', signal());
        expect(() => conversations.actionResult(2, 'call_1', { result: 'Folded.' })).toThrow(expect.objectContaining({ key: 'api.conversation.actionNotFound' }));
        expect(() => conversations.actionResult(1, 'call_2', { result: 'Folded.' })).toThrow(expect.objectContaining({ key: 'api.conversation.actionNotFound' }));
        conversations.actionResult(1, 'call_1', { result: 'Folded.' });
        expect(await waiting).toEqual({ result: 'Folded.' });
        expect(() => conversations.actionResult(1, 'call_1', { error: 'Again.' })).toThrow(expect.objectContaining({ statusCode: StatusCode.NotFound }));
    });

    it('stops waiting after a while, or when the reply is stopped, with an error the model can use', async () => {
        vi.useFakeTimers();
        try {
            const conversations = model();
            const late = conversations.awaitAction(1, 'call_1', signal());
            vi.advanceTimersByTime(15_000);
            expect(await late).toEqual({ error: expect.stringContaining('didn’t answer in time') });
            const stop = new AbortController();
            const stopped = conversations.awaitAction(1, 'call_2', stop.signal);
            stop.abort();
            expect(await stopped).toEqual({ error: 'Stopped before the page did it.' });
            expect(() => conversations.actionResult(1, 'call_2', { result: 'Late.' })).toThrow(AppError);
        } finally {
            vi.useRealTimers();
        }
    });
});
