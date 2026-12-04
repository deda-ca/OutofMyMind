import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { z } from 'zod';

import { defineCollection, LedgerDB, MemoryStorage, type LedgerOptions, type LedgerStorage } from '../index.ts';

// ─── Test collections, declared as Jarvis declares its own: a zod schema, a date codec ───────────────────────────────

const isoDate = z.codec(z.iso.datetime(), z.date(), { decode: (text) => new Date(text), encode: (date) => date.toISOString() });

export const TodoSchema = z.object({ _id: z.number(), title: z.string().min(1, 'a todo needs a title'), due: isoDate.nullable().default(null) });
export type Todo = z.output<typeof TodoSchema>;
export const ConversationSchema = z.object({ _id: z.number(), title: z.string() });
export const MessageSchema = z.object({ _id: z.number(), conversationId: z.number(), text: z.string() });
export type Message = z.output<typeof MessageSchema>;

export const todos = defineCollection({ name: 'app.todo', schema: TodoSchema });
export const sessions = defineCollection({ name: 'auth.session', schema: z.object({ _id: z.number(), token: z.string() }), history: 'none' });
export const conversations = defineCollection({ name: 'app.conversation', schema: ConversationSchema });
export const messages = defineCollection({ name: 'app.message', schema: MessageSchema, load: 'demand', parent: { field: 'conversationId', collection: 'app.conversation' } });
export const ALL = [todos, sessions, conversations, messages];

let nextId = 1000;
export const newId = (): number => ++nextId;
export const clock = (): Date => new Date('2026-12-04T10:00:00.000Z');
export const owner = { by: 'owner', action: 'test.change' };
export const jarvis = { by: 'jarvis', action: 'test.tool', conversationId: 7 };
export const system = { by: 'system', action: 'test.system' };
/** Jarvis's rule: the server's changes aren't undone. */
export const notSystem = (meta: Record<string, unknown> | undefined): boolean => meta?.by !== 'system';

export function open(storage: LedgerStorage | string, options: Partial<LedgerOptions> = {}): Promise<LedgerDB> {
    return LedgerDB.open({ storage, collections: ALL, newId, clock, ...options });
}

export const todo = (id: number, title: string, due: Date | null = null): Todo => ({ _id: id, title, due });

/** The file's lines, as text (bodies of JSON are lines too). */
export function lines(storage: MemoryStorage): string[] {
    return storage.data.toString('utf8').split('\n').filter(Boolean);
}

/** A temporary folder for each test, removed after it. */
export function tempDir(): () => string {
    let dir = '';
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-db-'));
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return () => dir;
}

/** A database with a little of everything: versions, a parent and child, a session, a delete. */
export async function sample(storage: LedgerStorage | string): Promise<LedgerDB> {
    const db = await open(storage);
    const due = new Date('2026-12-05T08:00:00.000Z');
    await db
        .as(owner)
        .collection(todos)
        .insertOne(todo(1, 'Buy milk', due));
    await db.as(jarvis).collection(todos).updateOne(1, { title: 'Buy oat milk' });
    await db.change(owner, async (tx) => {
        await tx.collection(conversations).insertOne({ _id: 2, title: 'Hi' });
        await tx.collection(messages).insertOne({ _id: 3, conversationId: 2, text: 'Hello' });
    });
    await db.as(system).collection(sessions).upsert({ _id: 4, token: 'first' });
    await db.as(system).collection(sessions).upsert({ _id: 4, token: 'abc' });
    await db.as(owner).collection(todos).insertOne(todo(5, 'Gone soon'));
    await db.as(owner).collection(todos).deleteOne(5);
    return db;
}
