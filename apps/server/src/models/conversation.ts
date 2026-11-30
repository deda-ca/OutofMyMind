import type { JsonDB } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import type { Conversation, ConversationMessage, ConversationMessageCreate, ConversationSummary, ConversationUpdate, Id } from '../types/index.ts';

/** Writes the assistant's reply to a conversation, whose last message is the user's. For now an echo; later the model. */
export interface ConversationResponder {
    reply(conversation: Conversation): Promise<string>;
}

/** The stand-in until the model is connected: quotes the user's last message back, in Markdown. */
export class EchoResponder implements ConversationResponder {
    async reply(conversation: Conversation): Promise<string> {
        const last = conversation.messages.filter((message) => message.role === 'user').at(-1)?.text ?? '';
        const quoted = last
            .split('\n')
            .map((line) => (line ? `> ${line}` : '>'))
            .join('\n');
        return `You said:\n\n${quoted}`;
    }
}

/** What sending a message gives back: the messages saved, and, when the reply failed, its error key (the user's message is kept). */
export interface ConversationSent {
    messages: ConversationMessage[];
    replyError?: string;
}

/** What the conversation model receives. */
export interface ConversationContext {
    logger: Logger;
    db: JsonDB;
    responder: ConversationResponder;
}

/**
 * Conversations with Jarvis (docs/conversations.md): the list, a conversation's messages, renaming, pinning, deleting,
 * and sending a message, which saves it and then the reply. There are no empty conversations: one is created with its
 * first message.
 *
 * The user's message is saved before the reply is asked for, so a reply that fails loses nothing: the answer says so
 * (`replyError`), and `retry` asks again. Sends to one conversation run one at a time, so each reply follows its message.
 */
export class ConversationModel {
    private readonly logger: Logger;
    private readonly db: JsonDB;
    private readonly responder: ConversationResponder;
    /** The send or retry under way per conversation: the next one waits for it. */
    private readonly busy = new Map<Id, Promise<unknown>>();

    constructor(ctx: ConversationContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.responder = ctx.responder;
    }

    /** Called when the server starts. The database has read the conversations by then. */
    public start(): void {
        this.logger.debug('Conversation model started.');
    }

    /** Called when the server stops. The database waits for the writes under way. */
    public stop(): void {}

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

    /** A new conversation with its first message, and the reply. */
    public async create(input: ConversationMessageCreate): Promise<ConversationSent & { _id: Id }> {
        const message = this.userMessage(input.text);
        const _id = generateId();
        await this.db.assistant.conversation.insertOne({ _id, title: '', pinned: false, createdAt: message.createdAt, updatedAt: message.createdAt, messages: [message] });
        this.logger.info({ conversationId: _id }, 'Conversation started.');
        return { _id, ...(await this.exclusive(_id, () => this.answer(_id, message))) };
    }

    /** Renames (which counts as an update) or pins (which doesn't move it in the list). */
    public async update(id: Id, input: ConversationUpdate): Promise<void> {
        const changed = await this.db.assistant.conversation.update(id, { ...input, ...(input.title !== undefined ? { updatedAt: new Date() } : {}) });
        if (!changed) throw new AppError(StatusCode.NotFound, 'api.conversation.notFound');
    }

    public async delete(id: Id): Promise<void> {
        if (!(await this.db.assistant.conversation.deleteOne(id))) throw new AppError(StatusCode.NotFound, 'api.conversation.notFound');
        this.logger.info({ conversationId: id }, 'Conversation deleted.');
    }

    /** Saves the user's message, then the reply. */
    public async send(id: Id, input: ConversationMessageCreate): Promise<ConversationSent> {
        return this.exclusive(id, async () => {
            const message = this.userMessage(input.text);
            if (!(await this.db.assistant.conversation.appendMessages(id, [message]))) throw new AppError(StatusCode.NotFound, 'api.conversation.notFound');
            return this.answer(id, message);
        });
    }

    /** Asks again for the reply to the last message, when it is the user's and has none. A failure here saves nothing and throws. */
    public async retry(id: Id): Promise<ConversationMessage[]> {
        return this.exclusive(id, async () => {
            const conversation = await this.get(id);
            if (conversation.messages.at(-1)?.role !== 'user') throw new AppError(StatusCode.Conflict, 'api.conversation.nothingToRetry');
            const reply = await this.reply(conversation);
            await this.db.assistant.conversation.appendMessages(id, [reply]);
            return [reply];
        });
    }

    /** After the user's message is saved: gets the reply and saves it. A failed reply is reported, not thrown: the message is kept. */
    private async answer(id: Id, message: ConversationMessage): Promise<ConversationSent> {
        try {
            const reply = await this.reply(await this.get(id));
            await this.db.assistant.conversation.appendMessages(id, [reply]);
            return { messages: [message, reply] };
        } catch (error: unknown) {
            this.logger.error({ conversationId: id, err: error }, 'The reply failed; the message is kept.');
            return { messages: [message], replyError: error instanceof AppError ? error.key : 'api.conversation.replyFailed' };
        }
    }

    /** The responder's answer, as a message. */
    private async reply(conversation: Conversation): Promise<ConversationMessage> {
        const text = await this.responder.reply(conversation);
        return { _id: generateId(), role: 'assistant', text, createdAt: new Date() };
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
