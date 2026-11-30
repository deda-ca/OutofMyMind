import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonDB } from '../../src/db/index.ts';
import { ConversationModel, EchoResponder, type ConversationResponder } from '../../src/models/conversation.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';
import type { Conversation } from '../../src/types/index.ts';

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

/** A responder that fails until it's told not to. */
class FlakyResponder implements ConversationResponder {
    failing = true;
    async reply(conversation: Conversation): Promise<string> {
        if (this.failing) throw new Error('the model is down');
        return `Reply to ${conversation.messages.length} messages`;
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
    it('quotes the last user message in Markdown, line by line', async () => {
        const at = new Date();
        const text = await new EchoResponder().reply({
            _id: 1,
            title: '',
            pinned: false,
            createdAt: at,
            updatedAt: at,
            messages: [{ _id: 2, role: 'user', text: 'One\n\nTwo', createdAt: at }]
        });
        expect(text).toBe('You said:\n\n> One\n>\n> Two');
    });
});

describe('ConversationModel', () => {
    it('creates a conversation with its first message and the reply', async () => {
        const conversations = model();
        const { _id, messages, replyError } = await conversations.create({ text: 'Hello' });
        expect(replyError).toBeUndefined();
        expect(messages.map((m) => [m.role, m.text])).toEqual([
            ['user', 'Hello'],
            ['assistant', 'You said:\n\n> Hello']
        ]);
        const stored = await conversations.get(_id);
        expect(stored).toMatchObject({ _id, title: '', pinned: false });
        expect(stored.messages).toEqual(messages);
        expect(stored.updatedAt).toEqual(messages[1]!.createdAt);
    });

    it('sends to a conversation, in order, even when sent at once', async () => {
        const conversations = model();
        const { _id } = await conversations.create({ text: 'First' });
        await Promise.all(['a', 'b', 'c'].map((text) => conversations.send(_id, { text })));
        const roles = (await conversations.get(_id)).messages.map((m) => `${m.role}:${m.text.replace('You said:\n\n> ', '')}`);
        expect(roles).toHaveLength(8);
        // Each reply follows its own message.
        for (let i = 0; i < roles.length; i += 2) expect(roles[i + 1]).toBe(roles[i]!.replace('user:', 'assistant:'));
    });

    it('keeps the message when the reply fails, and retries it', async () => {
        const responder = new FlakyResponder();
        const conversations = model(responder);
        const created = await conversations.create({ text: 'Hello' });
        expect(created.replyError).toBe('api.conversation.replyFailed');
        expect(created.messages).toHaveLength(1);
        expect((await conversations.get(created._id)).messages).toHaveLength(1);

        expect(await key(conversations.retry(created._id))).toBe('Error: the model is down');
        expect((await conversations.get(created._id)).messages).toHaveLength(1);

        responder.failing = false;
        const [reply] = await conversations.retry(created._id);
        expect(reply).toMatchObject({ role: 'assistant', text: 'Reply to 1 messages' });
        expect(await key(conversations.retry(created._id))).toBe('409 api.conversation.nothingToRetry');
    });

    it('lists pinned first, then the most recently updated', async () => {
        const conversations = model();
        const a = (await conversations.create({ text: 'a' }))._id;
        const b = (await conversations.create({ text: 'b' }))._id;
        const c = (await conversations.create({ text: 'c' }))._id;
        expect((await conversations.list()).map((s) => s._id)).toEqual([c, b, a]);
        await conversations.update(a, { pinned: true });
        expect((await conversations.list()).map((s) => s._id)).toEqual([a, c, b]);
        await conversations.send(b, { text: 'again' });
        expect((await conversations.list()).map((s) => s._id)).toEqual([a, b, c]);
    });

    it('renames (which counts as an update) and pins (which does not)', async () => {
        const conversations = model();
        const { _id } = await conversations.create({ text: 'a' });
        const before = (await conversations.get(_id)).updatedAt;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await conversations.update(_id, { pinned: true });
        expect((await conversations.get(_id)).updatedAt).toEqual(before);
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
        expect(await key(conversations.send(1, { text: 'x' }))).toBe('404 api.conversation.notFound');
        expect(await key(conversations.retry(1))).toBe('404 api.conversation.notFound');
    });

    it('deletes a conversation', async () => {
        const conversations = model();
        const { _id } = await conversations.create({ text: 'a' });
        await conversations.delete(_id);
        expect(await conversations.list()).toEqual([]);
        expect(await key(conversations.get(_id))).toBe('404 api.conversation.notFound');
    });
});
