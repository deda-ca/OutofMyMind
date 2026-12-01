import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonDB } from '../../src/db/index.ts';
import { ConversationModel, EchoResponder, EngineResponder, type ConversationResponder, type ReplyEvents, type ReplyPiece } from '../../src/models/conversation.ts';
import { AppError, StatusCode, createLogger } from '../../src/utility/index.ts';
import type { Agent, Conversation } from '../../src/types/index.ts';

let dir: string;
let db: JsonDB;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-conversation-'));
    db = new JsonDB(path.join(dir, 'db.json'), createLogger({ console: false }));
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

    async *reply(conversation: Conversation, signal: AbortSignal): AsyncIterable<ReplyPiece> {
        this.seen.push(conversation);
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
        const base = { icon: '', description: '', prompt: '', builtIn: false, isDefault: false, createdAt: at, updatedAt: at };
        const list: Agent[] = [
            { ...base, _id: 10, name: 'Jarvis', icon: '🤖', builtIn: true, isDefault: true },
            { ...base, _id: 11, name: 'Chef', icon: '👨‍🍳', model: 'llama/chef-model' }
        ];
        return {
            resolve: async (id?: number) => list.find((agent) => agent._id === id) ?? list[0]!,
            systemPrompt: async (agent: Agent) => systemFor(agent)
        };
    };
    const jarvis = { agent: { _id: 10, name: 'Jarvis', icon: '🤖' } };
    const chef = { agent: { _id: 11, name: 'Chef', icon: '👨‍🍳' } };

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

    it("picks the model: the conversation's, else the agent's, else the default", async () => {
        const fake = engines('llama/default');
        const responder = new EngineResponder(fake, agents());
        expect(await collect(responder, conversationOf(messages, { agent: 11, model: 'llama/chosen' }))).toEqual([chef, { model: 'llama/chosen' }, { text: 'Hi' }]);
        expect(await collect(responder, conversationOf(messages, { agent: 11 }))).toEqual([chef, { model: 'llama/chef-model' }, { text: 'Hi' }]);
        // A deleted agent: the default one.
        expect(await collect(responder, conversationOf(messages, { agent: 99 }))).toEqual([jarvis, { model: 'llama/default' }, { text: 'Hi' }]);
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
    it('creates a conversation with its first message, then streams and saves the reply', async () => {
        const conversations = model(new ScriptedResponder());
        const { seen, events, deltas } = recorder();
        const end = await conversations.create({ text: 'Hello', model: 'fake/model' }, events, signal());
        expect(end.error).toBeUndefined();
        expect(seen[0]).toBe(`saved user:Hello in ${end._id}`);
        expect(deltas()).toEqual(['Hello', ' there']);
        expect(end.message).toMatchObject({ role: 'assistant', text: 'Hello there', model: 'fake/model', agent: { _id: 5, name: 'Chef', icon: '👨‍🍳' } });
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

    it('sends to a conversation, in order, even when sent at once', async () => {
        const conversations = model();
        const { _id } = await conversations.create({ text: 'First' }, recorder().events, signal());
        await Promise.all(['a', 'b', 'c'].map((text) => conversations.send(_id, { text }, recorder().events, signal())));
        const roles = (await conversations.get(_id)).messages.map((m) => `${m.role}:${m.text.replace('You said:\n\n> ', '')}`);
        expect(roles).toHaveLength(8);
        // Each reply follows its own message.
        for (let i = 0; i < roles.length; i += 2) expect(roles[i + 1]).toBe(roles[i]!.replace('user:', 'assistant:'));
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

    it('lists pinned first, then the most recently updated', async () => {
        const conversations = model();
        const create = async (text: string) => (await conversations.create({ text }, recorder().events, signal()))._id;
        const a = await create('a');
        const b = await create('b');
        const c = await create('c');
        expect((await conversations.list()).map((s) => s._id)).toEqual([c, b, a]);
        await conversations.update(a, { pinned: true });
        expect((await conversations.list()).map((s) => s._id)).toEqual([a, c, b]);
        // A later millisecond than c's reply, so the order doesn't fall back on the ids.
        await new Promise((resolve) => setTimeout(resolve, 5));
        await conversations.send(b, { text: 'again' }, recorder().events, signal());
        expect((await conversations.list()).map((s) => s._id)).toEqual([a, b, c]);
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
