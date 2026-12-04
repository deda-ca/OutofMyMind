import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../../src/db/index.ts';
import { AgentModel } from '../../src/models/agent.ts';
import { MemoryModel, buildMemoryBlock, type BlockMemory } from '../../src/models/memory.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// Memory (docs/memory.md): saving, the history that is never trimmed, deleting that only hides, the block in the prompt
// and its budget, and what memory__recall finds.

const NOW = new Date(2026, 11, 2, 10, 0);
const USER = { by: 'user' as const };
let dir: string;
let db: Database;
let model: MemoryModel;
let changes: number;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-memory-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    changes = 0;
    model = new MemoryModel({ logger: createLogger({ console: false }), db, settings: { facts: 'inject', budget: 3000 }, onChange: () => changes++ });
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const key = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? error.key : String(error);
    }
    return null;
};

describe('saving', () => {
    it('gives each kind its own mode, and records who saved it and how it began', async () => {
        const { _id } = await model.create({ text: 'Always capitalize every word.', kind: 'preference' }, { by: 'jarvis', conversationId: 7 });
        const memory = await model.get(_id);
        expect(memory.mode).toBe('always');
        expect(memory.enabled).toBe(true);
        expect(memory.source).toEqual({ by: 'jarvis', conversationId: 7 });
        expect(memory.history).toHaveLength(1);
        expect(memory.history[0]).toMatchObject({ action: 'created', by: 'jarvis', conversationId: 7, text: 'Always capitalize every word.', deleted: false });
        expect((await model.get((await model.create({ text: 'My wife is Lisa.', kind: 'fact' }, USER))._id)).mode).toBe('recall');
        expect(changes).toBe(2);
    });

    it('says the same thing once: a duplicate is the old memory again', async () => {
        const first = await model.create({ text: 'My wife is Lisa.', kind: 'fact' }, USER);
        const again = await model.create({ text: 'my wife is lisa', kind: 'fact', topic: 'family' }, USER);
        expect(again).toEqual({ _id: first._id, merged: true });
        const memory = await model.get(first._id);
        expect(memory.topic).toBe('family');
        expect(memory.history.map((entry) => entry.action)).toEqual(['created', 'changed']);
        expect((await model.list()).memories).toHaveLength(1);
        // A kind of its own is a memory of its own.
        expect((await model.create({ text: 'My wife is Lisa.', kind: 'context' }, USER)).merged).toBe(false);
    });

    it('spells a topic as an existing one is spelled, and keeps agents to ones that exist', async () => {
        await model.create({ text: 'We use MongoDB.', kind: 'decision', topic: 'JustWash' }, USER);
        const { _id } = await model.create({ text: 'It is a laundry app.', kind: 'project', topic: 'justwash' }, USER);
        expect((await model.get(_id)).topic).toBe('JustWash');
        expect(await key(model.create({ text: 'Use tabs.', kind: 'preference', agents: [999] }, USER))).toBe('api.memory.agentNotFound');
    });
});

describe('changing, deleting and restoring', () => {
    it('keeps every version, and a change that changes nothing is not one', async () => {
        const { _id } = await model.create({ text: 'My wife is Lisa.', kind: 'fact' }, USER);
        await model.update(_id, { text: 'My wife is Liza.' }, { by: 'jarvis', conversationId: 3 });
        await model.update(_id, { text: 'My wife is Liza.' }, USER);
        const memory = await model.get(_id);
        expect(memory.text).toBe('My wife is Liza.');
        expect(memory.history.map((entry) => [entry.action, entry.text, entry.by])).toEqual([
            ['created', 'My wife is Lisa.', 'user'],
            ['changed', 'My wife is Liza.', 'jarvis']
        ]);
    });

    it('a kind that changes brings its own mode, unless the mode is said', async () => {
        const { _id } = await model.create({ text: 'Be brief.', kind: 'fact' }, USER);
        await model.update(_id, { kind: 'preference' }, USER);
        expect((await model.get(_id)).mode).toBe('always');
        await model.update(_id, { kind: 'fact', mode: 'always' }, USER);
        expect((await model.get(_id)).mode).toBe('always');
    });

    it('a delete only hides: kept with its history, out of the list and the block, and restorable', async () => {
        const { _id } = await model.create({ text: 'Never email without asking.', kind: 'instruction' }, USER);
        await model.delete(_id, { by: 'jarvis' });
        const view = await model.list();
        expect(view.memories).toEqual([]);
        expect(view.deleted.map((memory) => memory._id)).toEqual([_id]);
        expect((await model.block(undefined, NOW)).text).toBe('');
        expect(await key(model.delete(_id, USER))).toBe('api.memory.notFound');
        expect(await key(model.update(_id, { text: 'x' }, USER))).toBe('api.memory.notFound');
        expect((await model.get(_id)).history.map((entry) => [entry.action, entry.deleted])).toEqual([
            ['created', false],
            ['deleted', true]
        ]);

        await model.restore(_id, undefined, USER);
        expect((await model.list()).memories.map((memory) => memory.text)).toEqual(['Never email without asking.']);
        expect((await model.get(_id)).history.map((entry) => entry.action)).toEqual(['created', 'deleted', 'restored']);
    });

    it('goes back to a version, or to the one before the last change, and that is a new entry', async () => {
        const { _id } = await model.create({ text: 'Use tabs.', kind: 'preference' }, USER);
        await model.update(_id, { text: 'Use spaces.' }, USER);
        await model.update(_id, { text: 'Use two spaces.', topic: 'code' }, USER);
        await model.restore(_id, 0, USER);
        let memory = await model.get(_id);
        expect([memory.text, memory.topic]).toEqual(['Use tabs.', '']);
        expect(memory.history).toHaveLength(4);
        expect(memory.history.at(-1)?.action).toBe('restored');
        // No version: the one before the latest.
        await model.restore(_id, undefined, USER);
        memory = await model.get(_id);
        expect(memory.text).toBe('Use two spaces.');
        expect(await key(model.restore(_id, 99, USER))).toBe('api.memory.versionNotFound');
    });

    it('is never trimmed', async () => {
        const { _id } = await model.create({ text: 'Count.', kind: 'fact' }, USER);
        for (let n = 1; n <= 30; n++) await model.update(_id, { text: `Count ${n}.` }, USER);
        expect((await model.get(_id)).history).toHaveLength(31);
    });

    it('a deleted agent is taken off its memories, and a memory left for none is switched off, not widened', async () => {
        await new AgentModel({ logger: createLogger({ console: false }), db, userName: 'Ada' }).start();
        const jarvis = (await db.assistant.agent.findAll())[0];
        expect(jarvis).toBeDefined();
        const { _id } = await model.create({ text: 'Only for Jarvis: use tabs.', kind: 'preference', agents: [jarvis!._id] }, USER);
        await db.assistant.agent.deleteOne(jarvis!._id);
        const memory = await model.get(_id);
        expect(memory.agents).toEqual([]);
        expect(memory.enabled).toBe(false);
        expect(memory.history.at(-1)).toMatchObject({ action: 'changed', by: 'user', enabled: false });
    });
});

const memory = (over: Partial<BlockMemory> & { _id: number; text: string }): BlockMemory => ({
    kind: 'fact',
    topic: '',
    mode: 'recall',
    agents: [],
    until: null,
    enabled: true,
    deletedAt: null,
    updatedAt: new Date(2026, 11, 1, over._id),
    ...over
});

describe('the block in the prompt', () => {
    const base = { facts: 'inject' as const, budget: 3000, now: NOW };

    it('is empty without memories', () => {
        expect(buildMemoryBlock([], base)).toMatchObject({ text: '', recall: false });
    });

    it('puts the rules first, instructions before preferences, then what is known, newest first', () => {
        const block = buildMemoryBlock(
            [
                memory({ _id: 1, text: 'My wife is Lisa.' }),
                memory({ _id: 2, text: 'Capitalize every word.', kind: 'preference', mode: 'always' }),
                memory({ _id: 3, text: 'Never email without asking.', kind: 'instruction', mode: 'always' }),
                memory({ _id: 4, text: 'We use MongoDB.', kind: 'decision', topic: 'JustWash' }),
                memory({ _id: 5, text: 'I live in Beirut.', mode: 'always' })
            ],
            base
        );
        expect(block.text).toBe(
            [
                'Memory, what {{user}} has told you. Follow these rules in every reply:',
                '- [instruction] Never email without asking.',
                '- [preference] Capitalize every word.',
                '',
                "What you know about {{user}} (use it when it matters; don't mention it unless asked):",
                '- I live in Beirut.',
                '- My wife is Lisa.',
                '- [JustWash] We use MongoDB.'
            ].join('\n')
        );
        expect(block.recall).toBe(false);
    });

    it('leaves out what is switched off, expired, deleted, or for another agent', () => {
        const block = buildMemoryBlock(
            [
                memory({ _id: 1, text: 'Off.', enabled: false }),
                memory({ _id: 2, text: 'Expired.', until: '2026-12-01' }),
                memory({ _id: 3, text: 'Today still holds.', until: '2026-12-02' }),
                memory({ _id: 4, text: 'Deleted.', deletedAt: NOW }),
                memory({ _id: 5, text: 'For agent 8.', agents: [8] }),
                memory({ _id: 6, text: 'For agent 9.', agents: [9] })
            ],
            { ...base, agentId: 9 }
        );
        expect(block.text).toContain('Today still holds.');
        expect(block.text).toContain('For agent 9.');
        expect(block.text).not.toMatch(/Off\.|Expired\.|Deleted\.|agent 8/);
        expect(block.budget.expired).toEqual([2]);
    });

    it('when it is full, keeps the rules, leaves the facts to be looked up with their topics named, and never drops a rule silently', () => {
        const rule = memory({ _id: 1, text: 'R'.repeat(40), kind: 'instruction', mode: 'always' });
        const facts = [memory({ _id: 2, text: 'A'.repeat(40), topic: 'JustWash' }), memory({ _id: 3, text: 'B'.repeat(40), topic: 'JustWash' }), memory({ _id: 4, text: 'C'.repeat(40) })];
        const block = buildMemoryBlock([rule, ...facts], { ...base, budget: 120 });
        expect(block.text).toContain('R'.repeat(40));
        expect(block.text).toContain('More is remembered about:');
        expect(block.recall).toBe(true);
        expect(block.budget.leftOut.length).toBeGreaterThan(0);
        expect(block.budget.used).toBeLessThanOrEqual(120);
        expect(block.budget.notSent).toEqual([]);

        const tight = buildMemoryBlock([rule], { ...base, budget: 10 });
        expect(tight.budget.notSent).toEqual([1]);
        expect(tight.text).toBe('');
    });

    it('with facts set to recall, injects only the rules and what is always on, and names every topic', () => {
        const block = buildMemoryBlock(
            [
                memory({ _id: 1, text: 'Never email without asking.', kind: 'instruction', mode: 'always' }),
                memory({ _id: 2, text: 'We use MongoDB.', topic: 'JustWash' }),
                memory({ _id: 3, text: 'My wife is Lisa.', topic: 'family' }),
                memory({ _id: 4, text: 'My sister is Ana.', topic: 'family' })
            ],
            { ...base, facts: 'recall' }
        );
        expect(block.text).toContain('Never email without asking.');
        expect(block.text).not.toContain('MongoDB');
        expect(block.text).toContain('More is remembered about: family (2), JustWash (1).');
        expect(block.recall).toBe(true);
    });

    it("is the model's own settings that decide, and a reload keeps the old ones when the file is bad", async () => {
        await model.create({ text: 'We use MongoDB.', kind: 'decision' }, USER);
        expect((await model.block(undefined, NOW)).text).toContain('MongoDB');
        const file = path.join(dir, 'config.jsonc');
        fs.writeFileSync(file, '{ "memory": { "facts": "recall", "budget": 500 } }');
        const reading = new MemoryModel({ logger: createLogger({ console: false }), db, settings: { facts: 'inject', budget: 3000 }, file });
        reading.reload();
        expect(reading.current).toEqual({ facts: 'recall', budget: 500 });
        expect((await reading.block(undefined, NOW)).text).not.toContain('MongoDB');
        fs.writeFileSync(file, '{ "memory": { "facts": "nonsense" } }');
        reading.reload();
        expect(reading.current).toEqual({ facts: 'recall', budget: 500 });
    });
});

describe('looking up', () => {
    it('finds by words and topic, best first, and not what is off, expired, deleted or for another agent', async () => {
        await model.create({ text: 'We decided to use MongoDB for JustWash.', kind: 'decision', topic: 'JustWash' }, USER);
        await model.create({ text: 'JustWash is a laundry app.', kind: 'project', topic: 'JustWash' }, USER);
        await model.create({ text: 'My wife is Lisa.', kind: 'fact', topic: 'family' }, USER);
        const gone = await model.create({ text: 'MongoDB was a mistake.', kind: 'decision' }, USER);
        await model.delete(gone._id, USER);
        const mongo = await model.find({ query: 'which mongodb database', now: NOW });
        expect(mongo.map((item) => item.text)).toEqual(['We decided to use MongoDB for JustWash.']);
        expect((await model.find({ topic: 'justwash', now: NOW })).map((item) => item.kind).sort()).toEqual(['decision', 'project']);
        expect((await model.find({ query: 'wife', topic: 'JustWash', now: NOW })).length).toBe(0);
        expect(await model.find({ query: 'lisa', agentId: 5, now: NOW })).toHaveLength(1);
        expect(await model.find({ query: 'nothing at all', now: NOW })).toEqual([]);
    });
});
