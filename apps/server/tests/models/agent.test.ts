import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from '../../src/db/index.ts';
import { AgentModel, fillPrompt } from '../../src/models/agent.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';
import { DEFAULT_SHARED_PROMPT } from '../../src/types/index.ts';

let dir: string;
let db: Database;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-agent-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

async function started(): Promise<AgentModel> {
    const model = new AgentModel({ logger: createLogger({ console: false }), db, userName: 'Ada' });
    await model.start();
    return model;
}

const key = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? `${error.statusCode} ${error.key}` : String(error);
    }
    return 'no error';
};

describe('fillPrompt', () => {
    it('fills the placeholders it knows, and leaves the rest', () => {
        const now = new Date(2026, 10, 30, 14, 5);
        expect(fillPrompt('Hi {{user}}, I am {{ agent }}. {{date}} at {{time}}. {{other}}', { user: 'Ada', agent: 'Chef', now })).toBe(
            'Hi Ada, I am Chef. Monday, 30 November 2026 at 14:05. {{other}}'
        );
    });
});

describe('AgentModel', () => {
    it('seeds Jarvis as the built-in default agent, and the shared instructions, once', async () => {
        const model = await started();
        const view = await model.list();
        expect(view.sharedPrompt).toBe(DEFAULT_SHARED_PROMPT);
        expect(view.agents).toEqual([expect.objectContaining({ name: 'Jarvis', icon: '🤖', builtIn: true, isDefault: true, prompt: '' })]);

        // Edited instructions, even emptied, are kept on the next start.
        await model.setSharedPrompt('');
        await started();
        expect(await model.list()).toMatchObject({ sharedPrompt: '', agents: [{ name: 'Jarvis' }] });
    });

    it('adds, edits and lists agents, Jarvis first, then by name', async () => {
        const model = await started();
        const zed = await model.create({ name: 'Zed' });
        const chef = await model.create({ name: 'Chef', icon: '👨‍🍳', description: 'Cooking', prompt: 'You cook.', model: 'llama/qwen' });
        expect((await model.list()).agents.map((agent) => agent.name)).toEqual(['Jarvis', 'Chef', 'Zed']);
        expect(await model.get(zed)).toMatchObject({ icon: '', description: '', prompt: '', builtIn: false, isDefault: false });
        expect((await model.get(zed)).model).toBeUndefined();

        await model.update(chef, { description: 'Recipes', model: null });
        const edited = await model.get(chef);
        expect(edited).toMatchObject({ name: 'Chef', description: 'Recipes', prompt: 'You cook.' });
        expect(edited.model).toBeUndefined();
        expect(edited.updatedAt.getTime()).toBeGreaterThanOrEqual(edited.createdAt.getTime());
    });

    it('keeps an effort and a temperature, and clears them with null', async () => {
        const model = await started();
        const coder = await model.create({ name: 'Coder', effort: 'high', temperature: 0.2 });
        expect(await model.get(coder)).toMatchObject({ effort: 'high', temperature: 0.2 });
        await model.update(coder, { effort: 'off', temperature: 0 });
        expect(await model.get(coder)).toMatchObject({ effort: 'off', temperature: 0 });
        await model.update(coder, { effort: null, temperature: null });
        const cleared = await model.get(coder);
        expect(cleared.effort).toBeUndefined();
        expect(cleared.temperature).toBeUndefined();
    });

    it('refuses a name taken (whatever the case), and an agent that does not exist', async () => {
        const model = await started();
        const chef = await model.create({ name: 'Chef' });
        expect(await key(model.create({ name: 'jarvis' }))).toBe('409 api.agent.nameTaken');
        expect(await key(model.update(chef, { name: 'JARVIS' }))).toBe('409 api.agent.nameTaken');
        await model.update(chef, { name: 'chef' });
        expect(await key(model.get(1))).toBe('404 api.agent.notFound');
        expect(await key(model.update(1, { name: 'x' }))).toBe('404 api.agent.notFound');
        expect(await key(model.delete(1))).toBe('404 api.agent.notFound');
        expect(await key(model.setDefault(1))).toBe('404 api.agent.notFound');
    });

    it('moves the default, and deletes neither the built-in agent nor the default', async () => {
        const model = await started();
        const jarvis = (await model.list()).agents[0]!._id;
        const chef = await model.create({ name: 'Chef' });
        await model.setDefault(chef);
        expect((await model.list()).agents.map((agent) => [agent.name, agent.isDefault])).toEqual([
            ['Jarvis', false],
            ['Chef', true]
        ]);
        expect(await key(model.delete(jarvis))).toBe('409 api.agent.builtIn');
        expect(await key(model.delete(chef))).toBe('409 api.agent.isDefault');
        await model.setDefault(jarvis);
        await model.delete(chef);
        expect((await model.list()).agents.map((agent) => agent.name)).toEqual(['Jarvis']);
    });

    it('resolves the agent a reply uses: the one named, else the default', async () => {
        const model = await started();
        const chef = await model.create({ name: 'Chef' });
        const coder = await model.create({ name: 'Coder' });
        expect((await model.resolve(chef)).name).toBe('Chef');
        expect((await model.resolve()).name).toBe('Jarvis');
        await model.setDefault(coder);
        expect((await model.resolve()).name).toBe('Coder');
        // A deleted agent: the default.
        await model.delete(chef);
        expect((await model.resolve(chef)).name).toBe('Coder');
    });

    it('builds the system prompt: the shared instructions, then the agent, filled in', async () => {
        const model = await started();
        await model.setSharedPrompt('You help {{user}}.');
        const chef = await model.get(await model.create({ name: 'Chef', prompt: '  You are {{agent}}; you cook.  ' }));
        const now = new Date(2026, 10, 30, 9, 0);
        expect(await model.systemPrompt(chef, now)).toBe('You help Ada.\n\nYou are Chef; you cook.');
        // An empty part is left out; both empty: no system prompt.
        expect(await model.systemPrompt(await model.resolve(), now)).toBe('You help Ada.');
        await model.setSharedPrompt('   ');
        expect(await model.systemPrompt(await model.resolve(), now)).toBe('');
    });
});
