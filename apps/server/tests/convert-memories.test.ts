import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import z from 'zod';
import { LedgerDB, defineCollection, dump, type HistoryDump } from '@jarvis/ledger-db';
import { MEMORY_ACTIONS, MEMORY_BY } from '@jarvis/shared';

import { convertMemories } from '../src/cli/convert-memories.ts';
import { COLLECTIONS, Memories } from '../src/db/collections.ts';
import { Database } from '../src/db/index.ts';
import { MemoryModel } from '../src/models/memory.ts';
import { IdSchema, IsoDate, MemorySchema } from '../src/types/index.ts';
import { createLogger } from '../src/utility/index.ts';

// The one-off conversion of Ledger DB step 6 (src/cli/convert-memories.ts): a file written before it, each memory with its
// history array, becomes one where each entry is a version of the memory, with who, when and why in its change.

/** The memory record as it was before step 6, at schema version 1: the history inside it. */
const OldEntrySchema = MemorySchema.pick({ text: true, kind: true, topic: true, mode: true, agents: true, until: true, enabled: true }).extend({
    at: IsoDate,
    action: z.enum(MEMORY_ACTIONS),
    by: z.enum(MEMORY_BY),
    conversationId: IdSchema.optional(),
    deleted: z.boolean()
});
type OldEntry = z.output<typeof OldEntrySchema>;
const OldMemories = defineCollection({ name: 'assistant.memory', schema: MemorySchema.extend({ history: z.array(OldEntrySchema) }) });
const OLD_COLLECTIONS = COLLECTIONS.map((collection) => (collection === Memories ? OldMemories : collection));

const day = (n: number, hour = 10) => new Date(Date.UTC(2026, 11, n, hour));
const FIELDS = { kind: 'fact' as const, topic: '', mode: 'recall' as const, agents: [] as number[], until: null, enabled: true };
const entry = (text: string, at: Date, action: OldEntry['action'], over: Partial<OldEntry> = {}): OldEntry => ({ ...FIELDS, text, at, action, by: 'user', deleted: false, ...over });
/** An old memory: its fields are its last entry's. */
const oldMemory = (id: number, history: OldEntry[], extra: Record<string, unknown> = {}) => {
    const last = history.at(-1)!;
    const { at: _at, action: _action, by: _by, conversationId: _conversation, deleted, ...fields } = last;
    return { _id: id, ...fields, source: { by: history[0]!.by }, history, deletedAt: deleted ? last.at : null, createdAt: history[0]!.at, updatedAt: last.at, ...extra };
};
const AGENT = { _id: 50, name: 'Chef', icon: '', description: '', prompt: '', skills: [], builtIn: false, isDefault: false, createdAt: day(1), updatedAt: day(1) };

let dir: string;
let file: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-convert-'));
    file = path.join(dir, 'db.ledger');
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * A file as the code before step 6 wrote it: the move to the ledger (step 2) wrote every memory whole, its history from
 * before; then a memory changed, one saved by Jarvis, one said again, and an agent deleted off a memory, each a change of
 * its own whose entry is the change's time.
 */
async function writeOldFile(): Promise<void> {
    const ledger = await LedgerDB.open({ storage: file, collections: OLD_COLLECTIONS, checkIdTime: false, systemMeta: { by: 'system', action: 'ledger.collections' } });
    const memories = ledger.collection(OldMemories);
    const wife = [
        entry('My wife is Lisa.', day(1), 'created'),
        entry('My wife is Liza.', day(2), 'changed', { by: 'jarvis', conversationId: 7 }),
        entry('My wife is Liza.', day(3), 'deleted', { deleted: true }),
        entry('My wife is Liza.', day(3, 11), 'restored')
    ];
    const gone = [entry('I live in Beirut.', day(1), 'created'), entry('I live in Beirut.', day(2), 'deleted', { deleted: true })];
    const tabs = [entry('Use tabs.', day(1), 'created', { agents: [AGENT._id] })];
    await ledger.change({ by: 'system', action: 'conversion' }, async (tx) => {
        await tx.collection('assistant.agent').insertOne(AGENT);
        await tx.collection(OldMemories).insertMany([oldMemory(1, wife), oldMemory(2, gone), oldMemory(3, tabs)] as never);
    });
    const owner = ledger.as({ by: 'owner', action: 'assistant.memory.replaceOne' });
    const now = () => new Date();
    // A change made since, in the ledger: its entry is the change's.
    const changed = [...tabs, entry('Use spaces.', now(), 'changed', { agents: [AGENT._id] })];
    await owner.collection(OldMemories).replaceOne(3, oldMemory(3, changed) as never);
    // Saved by Jarvis, in a conversation; then said again, which only moved it to the top.
    const jarvis = ledger.as({ by: 'jarvis', action: 'assistant.memory.insertOne', conversationId: 9 });
    const saved = [entry('Be brief.', now(), 'created', { kind: 'preference', mode: 'always', by: 'jarvis', conversationId: 9 })];
    await jarvis.collection(OldMemories).insertOne(oldMemory(4, saved) as never);
    await owner.collection(OldMemories).updateOne(4, { updatedAt: new Date(Date.now() + 1000) } as never);
    // An agent deleted: it and the memory for it, in one change.
    await ledger.change({ by: 'owner', action: 'assistant.agent.deleteOne' }, async (tx) => {
        await tx.collection('assistant.agent').deleteOne(AGENT._id);
        const off = [...changed, entry('Use spaces.', now(), 'changed', { agents: [], enabled: false })];
        await tx.collection(OldMemories).replaceOne(3, oldMemory(3, off) as never);
    });
    await ledger.close();
}

const logger = createLogger({ console: false });

describe('converting the memories’ history to versions', () => {
    it('makes each entry a version, with who, when and why, keeps every other record, and keeps the file as it was', async () => {
        await writeOldFile();
        const before = fs.readFileSync(file);
        expect(await convertMemories(file)).toEqual({ memories: 4, versions: 10, kept: `${file}.pre-memory-versions` });
        expect(fs.readFileSync(`${file}.pre-memory-versions`)).toEqual(before);
        expect(fs.existsSync(`${file}.converted`)).toBe(false);
        expect(fs.existsSync(`${file}.lock`)).toBe(false);

        const db = new Database(file, logger);
        await db.connect();
        try {
            const model = new MemoryModel({ logger, db, settings: { facts: 'inject', budget: 3000 } });
            const show = async (id: number) => (await model.history(id)).map((version) => [version.version, version.action, version.by, version.text, version.deleted]);
            expect(await show(1)).toEqual([
                [1, 'created', 'user', 'My wife is Lisa.', false],
                [2, 'changed', 'jarvis', 'My wife is Liza.', false],
                [3, 'deleted', 'user', 'My wife is Liza.', true],
                [4, 'restored', 'user', 'My wife is Liza.', false]
            ]);
            const wife = await model.history(1);
            expect(wife.map((version) => version.at)).toEqual([day(1), day(2), day(3), day(3, 11)]);
            expect(wife[1]!.conversationId).toBe(7);
            expect(await show(2)).toEqual([
                [1, 'created', 'user', 'I live in Beirut.', false],
                [2, 'deleted', 'user', 'I live in Beirut.', true]
            ]);
            expect((await model.history(3)).map((version) => [version.version, version.action, version.text, version.enabled])).toEqual([
                [1, 'created', 'Use tabs.', true],
                [2, 'changed', 'Use spaces.', true],
                [3, 'changed', 'Use spaces.', false]
            ]);
            // Said again: a version of its own, not shown.
            expect(await show(4)).toEqual([[1, 'created', 'jarvis', 'Be brief.', false]]);
            expect((await db.assistant.memory.history(4)).map((version) => version.version)).toEqual([1, 2]);
            expect((await model.history(4))[0]!.conversationId).toBe(9);

            // The records as they were, without the array; the deleted one still under Deleted, and restorable.
            const view = await model.list();
            expect(view.memories.map((memory) => memory._id).sort()).toEqual([1, 3, 4]);
            expect(view.deleted.map((memory) => [memory._id, memory.deletedAt])).toEqual([[2, day(2)]]);
            expect('history' in (await db.assistant.memory.findOne(1))!).toBe(false);
            await model.restore(2, undefined, { by: 'user' });
            expect(await show(2)).toEqual([
                [1, 'created', 'user', 'I live in Beirut.', false],
                [2, 'deleted', 'user', 'I live in Beirut.', true],
                [3, 'restored', 'user', 'I live in Beirut.', false]
            ]);
            expect((await db.assistant.agent.findAll()).map((agent) => agent._id)).toEqual([]);
        } finally {
            await db.disconnect();
        }

        // Each entry from before the ledger is a change of its own, at its time; those made in the ledger stay in theirs.
        const history = (await dump(file, { history: true })) as HistoryDump;
        const metas = history.changes.map((change) => (change.body as { meta?: { action?: string } }).meta?.action);
        expect(metas.filter((action) => action === 'assistant.memory.setDeleted')).toHaveLength(2);
        expect(metas).toContain('assistant.agent.deleteOne');
        expect(metas).toContain('conversion');
        // The memory collection's record says the new schema already: no change of the server's at the load or the open, and no
        // memory migrated.
        expect(metas.filter((action) => action === 'ledger.collections')).toHaveLength(1);
        const bySystem = history.changes.filter((change) => (change.body as { meta?: { by?: string } }).meta?.by === 'system');
        expect(bySystem.map((change) => (change.body as { meta: { action: string } }).meta.action)).toEqual(['ledger.collections', 'conversion']);
        // The move's change keeps the agent; its memories are changes of their own now.
        expect(bySystem[1]!.blocks).toHaveLength(1);
    });

    it('converts a file the new code was started on first: its memories were left out then, not lost, and one saved then is kept', async () => {
        await writeOldFile();
        const early = new Database(file, logger);
        await early.connect();
        expect(await early.assistant.memory.findAll()).toEqual([]);
        const model = new MemoryModel({ logger, db: early, settings: { facts: 'inject', budget: 3000 } });
        const { _id } = await model.create({ text: 'Saved early.', kind: 'fact' }, { by: 'user' });
        await early.disconnect();

        await convertMemories(file);
        const db = new Database(file, logger);
        await db.connect();
        try {
            const after = new MemoryModel({ logger, db, settings: { facts: 'inject', budget: 3000 } });
            expect((await after.list()).memories.map((memory) => memory._id).sort((a, b) => a - b)).toEqual([1, 3, 4, _id]);
            expect((await after.history(1)).map((version) => version.version)).toEqual([1, 2, 3, 4]);
            expect((await after.history(_id)).map((version) => [version.version, version.action, version.text])).toEqual([[1, 'created', 'Saved early.']]);
        } finally {
            await db.disconnect();
        }
    });

    it('refuses a file the server has open, one converted already, and changes nothing', async () => {
        await writeOldFile();
        const ledger = await LedgerDB.open({ storage: file, collections: OLD_COLLECTIONS, checkIdTime: false });
        const before = fs.readFileSync(file);
        await expect(convertMemories(file)).rejects.toThrow(/open in process/);
        await ledger.close();
        expect(fs.readFileSync(file)).toEqual(before);

        await convertMemories(file);
        await expect(convertMemories(file)).rejects.toThrow(/there already/);
        fs.renameSync(`${file}.pre-memory-versions`, path.join(dir, 'old'));
        const converted = fs.readFileSync(file);
        await expect(convertMemories(file)).rejects.toThrow(/converted already/);
        expect(fs.readFileSync(file)).toEqual(converted);
        expect(fs.existsSync(`${file}.converted`)).toBe(false);
    });
});
