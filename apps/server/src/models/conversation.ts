import type { JsonDB } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import type { ChatPiece } from '../utility/engine.ts';
import { REPLY_MAX } from '../types/index.ts';
import type { Agent, Conversation, ConversationCreate, ConversationMessage, ConversationMessageCreate, ConversationSummary, ConversationUpdate, Id, ReplyAgent, ReplyStats } from '../types/index.ts';
import type { ChatMessage } from './engine.ts';

/** One piece of a reply, as a responder yields it: the agent and model writing it (first), some text, or what the engine said about it. */
export type ReplyPiece = { agent: ReplyAgent } | { model: string } | ChatPiece;

/** Writes the assistant's reply to a conversation, whose last message is the user's, a piece at a time. */
export interface ConversationResponder {
    /** Aborting `signal` ends the reply: the iteration just stops. A failure throws (an `AppError` passes its key on). */
    reply(conversation: Conversation, signal: AbortSignal): AsyncIterable<ReplyPiece>;
}

/** The stand-in without a model (and in tests): quotes the user's last message back, in Markdown, a word at a time. */
export class EchoResponder implements ConversationResponder {
    async *reply(conversation: Conversation, signal: AbortSignal): AsyncIterable<ReplyPiece> {
        const last = conversation.messages.filter((message) => message.role === 'user').at(-1)?.text ?? '';
        const quoted = last
            .split('\n')
            .map((line) => (line ? `> ${line}` : '>'))
            .join('\n');
        for (const word of `You said:\n\n${quoted}`.split(/(?<=\s)/)) {
            if (signal.aborted) return;
            yield { text: word };
        }
    }
}

/** What the engine responder needs from the engines. */
export interface ChatEngines {
    defaultModel(): string | undefined;
    chat(ref: string, messages: ChatMessage[], signal: AbortSignal): AsyncIterable<ChatPiece>;
}

/** What the engine responder needs from the agents. */
export interface ReplyAgents {
    resolve(id?: Id): Promise<Agent>;
    systemPrompt(agent: Agent): Promise<string>;
}

/**
 * Replies as the conversation's agent (docs/agents.md), with the conversation's model, else the agent's, else the default
 * one, on its engine (docs/engines.md, Talking to a model). The system message (the shared instructions and the agent's
 * prompt) goes first.
 */
export class EngineResponder implements ConversationResponder {
    private readonly engines: ChatEngines;
    private readonly agents: ReplyAgents;

    constructor(engines: ChatEngines, agents: ReplyAgents) {
        this.engines = engines;
        this.agents = agents;
    }

    async *reply(conversation: Conversation, signal: AbortSignal): AsyncIterable<ReplyPiece> {
        const agent = await this.agents.resolve(conversation.agent);
        yield { agent: { _id: agent._id, name: agent.name, icon: agent.icon } };
        const ref = conversation.model ?? agent.model ?? this.engines.defaultModel();
        if (!ref) throw new AppError(StatusCode.Conflict, 'api.conversation.noModel');
        yield { model: ref };
        const system = await this.agents.systemPrompt(agent);
        // A reply stopped before its first word was never saved; one with text, stopped or not, is part of the conversation.
        const messages: ChatMessage[] = conversation.messages.filter((message) => message.text !== '').map(({ role, text }) => ({ role, content: text }));
        yield* this.engines.chat(ref, system ? [{ role: 'system', content: system }, ...messages] : messages, signal);
    }
}

/** What a reply calls as it goes. The route turns these into the stream's events. */
export interface ReplyEvents {
    /** The user's message is saved (not on a retry). For a new conversation, this is when its id is known. */
    saved?(message: ConversationMessage, conversationId: Id): void;
    /** More of the reply. */
    delta(text: string): void;
}

/**
 * How a reply ended: the assistant's message, when there was any text (saved; `stopped` when it was cut short), and the
 * error, when it failed. A reply that failed part-way has both.
 */
export interface ReplyEnd {
    message?: ConversationMessage;
    error?: AppError;
}

/** What the conversation model receives. */
export interface ConversationContext {
    logger: Logger;
    db: JsonDB;
    responder: ConversationResponder;
    /** Checks an agent a conversation is given exists (throws `api.agent.notFound`). Absent: not checked (tests). */
    checkAgent?: (id: Id) => Promise<unknown>;
}

/**
 * Conversations with Jarvis (docs/conversations.md): the list, a conversation's messages, renaming, pinning, choosing
 * its model, deleting, and sending a message, which saves it and then streams the reply. There are no empty
 * conversations: one is created with its first message.
 *
 * The user's message is saved before the reply is asked for, so a reply that fails loses nothing: the end says so
 * (`error`), and `retry` asks again. The reply is saved once, when it ends; stopped or failed part-way, what was written
 * is saved, marked `stopped`. Replies to one conversation run one at a time, so each follows its message.
 */
export class ConversationModel {
    private readonly logger: Logger;
    private readonly db: JsonDB;
    private readonly responder: ConversationResponder;
    private readonly checkAgent: (id: Id) => Promise<unknown>;
    /** The send or retry under way per conversation: the next one waits for it. */
    private readonly busy = new Map<Id, Promise<unknown>>();
    /** The reply being written per conversation, to stop it. */
    private readonly writing = new Map<Id, AbortController>();

    constructor(ctx: ConversationContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.responder = ctx.responder;
        this.checkAgent = ctx.checkAgent ?? (async () => undefined);
    }

    /** Called when the server starts. The database has read the conversations by then. */
    public start(): void {
        this.logger.debug('Conversation model started.');
    }

    /** Called when the server stops: the replies being written stop (and are saved as they are). */
    public stop(): void {
        for (const controller of this.writing.values()) controller.abort();
    }

    /** The summaries: pinned first, then the most recently updated. */
    public async list(): Promise<ConversationSummary[]> {
        const summaries = await this.db.assistant.conversation.findAllSummaries();
        return summaries.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.getTime() - a.updatedAt.getTime() || b._id - a._id);
    }

    /** The conversation and its messages. */
    public async get(id: Id): Promise<Conversation> {
        const conversation = await this.db.assistant.conversation.findOne(id);
        if (!conversation) throw new AppError(StatusCode.NotFound, 'api.conversation.notFound');
        return conversation;
    }

    /** A new conversation with its first message (and its agent and model, if chosen), then the reply. */
    public async create(input: ConversationCreate, events: ReplyEvents, signal: AbortSignal): Promise<ReplyEnd & { _id: Id }> {
        if (input.agent !== undefined) await this.checkAgent(input.agent);
        const message = this.userMessage(input.text);
        const _id = generateId();
        await this.db.assistant.conversation.insertOne({
            _id,
            title: '',
            pinned: false,
            ...(input.model ? { model: input.model } : {}),
            ...(input.agent !== undefined ? { agent: input.agent } : {}),
            createdAt: message.createdAt,
            updatedAt: message.createdAt,
            messages: [message]
        });
        this.logger.info({ conversationId: _id }, 'Conversation started.');
        const end = await this.exclusive(_id, () => {
            events.saved?.(message, _id);
            return this.answer(_id, events, signal);
        });
        return { _id, ...end };
    }

    /**
     * Renames (which counts as an update), pins, or changes the model or the agent (which don't move it in the list).
     * Another agent clears the conversation's model, so the agent's own applies, unless a model comes with it.
     */
    public async update(id: Id, input: ConversationUpdate): Promise<void> {
        if (input.agent !== undefined) await this.checkAgent(input.agent);
        const changed = await this.db.assistant.conversation.update(id, {
            ...input,
            ...(input.agent !== undefined && input.model === undefined ? { model: null } : {}),
            ...(input.title !== undefined ? { updatedAt: new Date() } : {})
        });
        if (!changed) throw new AppError(StatusCode.NotFound, 'api.conversation.notFound');
    }

    public async delete(id: Id): Promise<void> {
        this.writing.get(id)?.abort();
        if (!(await this.db.assistant.conversation.deleteOne(id))) throw new AppError(StatusCode.NotFound, 'api.conversation.notFound');
        this.logger.info({ conversationId: id }, 'Conversation deleted.');
    }

    /** Saves the user's message, then the reply. Throws only when the message can't be saved (`notFound`). */
    public async send(id: Id, input: ConversationMessageCreate, events: ReplyEvents, signal: AbortSignal): Promise<ReplyEnd> {
        return this.exclusive(id, async () => {
            const message = this.userMessage(input.text);
            if (!(await this.db.assistant.conversation.appendMessages(id, [message]))) throw new AppError(StatusCode.NotFound, 'api.conversation.notFound');
            events.saved?.(message, id);
            return this.answer(id, events, signal);
        });
    }

    /** Asks again for the reply to the last message, when it is the user's and has none. Throws `nothingToRetry` otherwise. */
    public async retry(id: Id, events: ReplyEvents, signal: AbortSignal): Promise<ReplyEnd> {
        return this.exclusive(id, async () => {
            const conversation = await this.get(id);
            if (conversation.messages.at(-1)?.role !== 'user') throw new AppError(StatusCode.Conflict, 'api.conversation.nothingToRetry');
            return this.answer(id, events, signal);
        });
    }

    /** Stops the reply being written, which is saved as it is. False when none is. */
    public stopReply(id: Id): boolean {
        const controller = this.writing.get(id);
        controller?.abort();
        return controller !== undefined;
    }

    /**
     * After the user's message is saved: streams the reply, then saves it with its stats. A failure is returned, not
     * thrown: the message is saved. Text written before a stop or a failure is saved, marked `stopped`.
     */
    private async answer(id: Id, events: ReplyEvents, signal: AbortSignal): Promise<ReplyEnd> {
        const controller = new AbortController();
        this.writing.set(id, controller);
        const stop = AbortSignal.any([signal, controller.signal]);
        const started = performance.now();
        let firstTokenMs: number | undefined;
        let text = '';
        let model: string | undefined;
        let agent: ReplyAgent | undefined;
        let reported: Partial<ReplyStats> = {};
        let error: AppError | undefined;
        let cut = false;

        try {
            for await (const piece of this.responder.reply(await this.get(id), stop)) {
                if (stop.aborted) break;
                if ('agent' in piece) agent = piece.agent;
                else if ('model' in piece) model = piece.model;
                else if ('stats' in piece) reported = { ...reported, ...piece.stats };
                else if (piece.text) {
                    firstTokenMs ??= performance.now() - started;
                    // Past the longest a message can be: kept to there, and stopped.
                    const room = REPLY_MAX - text.length;
                    const part = piece.text.slice(0, room);
                    text += part;
                    if (part) events.delta(part);
                    if (piece.text.length > room) {
                        cut = true;
                        controller.abort();
                        break;
                    }
                }
            }
        } catch (caught: unknown) {
            error = caught instanceof AppError ? caught : new AppError(StatusCode.ServerError, 'api.conversation.replyFailed', { cause: caught });
            this.logger.error({ conversationId: id, model, err: caught }, 'The reply failed; the message is kept.');
        } finally {
            if (this.writing.get(id) === controller) this.writing.delete(id);
        }

        if (text === '') {
            // Nothing written: nothing saved. Stopped by the user, that's all; otherwise the model gave nothing.
            if (!error && !stop.aborted) error = new AppError(StatusCode.BadGateway, 'api.conversation.emptyReply');
            return error ? { error } : {};
        }

        const durationMs = performance.now() - started;
        const stats: ReplyStats = { ...reported, durationMs: Math.round(durationMs) };
        if (firstTokenMs !== undefined) stats.firstTokenMs = Math.round(firstTokenMs);
        // No speed from the engine: the output tokens over the time spent writing them.
        const writingMs = durationMs - (firstTokenMs ?? 0);
        if (stats.tokensPerSecond === undefined && stats.outputTokens && writingMs > 0) stats.tokensPerSecond = stats.outputTokens / (writingMs / 1000);
        if (stats.tokensPerSecond !== undefined) stats.tokensPerSecond = Math.round(stats.tokensPerSecond * 10) / 10;

        const message: ConversationMessage = {
            _id: generateId(),
            role: 'assistant',
            text,
            createdAt: new Date(),
            ...(model ? { model } : {}),
            ...(agent ? { agent } : {}),
            ...(stop.aborted || error || cut ? { stopped: true } : {}),
            stats
        };
        // Deleted while it was being written: nothing to save it to.
        if (!(await this.db.assistant.conversation.appendMessages(id, [message]))) return error ? { error } : {};
        this.logger.info({ conversationId: id, model, stopped: message.stopped ?? false, ...stats }, 'Reply saved.');
        return error ? { message, error } : { message };
    }

    private userMessage(text: string): ConversationMessage {
        return { _id: generateId(), role: 'user', text, createdAt: new Date() };
    }

    /** Runs `task` after the send or retry under way on this conversation, so replies stay in order. */
    private exclusive<T>(id: Id, task: () => Promise<T>): Promise<T> {
        const run = (this.busy.get(id) ?? Promise.resolve()).then(task);
        const settled = run.catch(() => undefined);
        this.busy.set(id, settled);
        void settled.then(() => {
            if (this.busy.get(id) === settled) this.busy.delete(id);
        });
        return run;
    }
}
