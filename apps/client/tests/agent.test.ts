import { describe, expect, it, vi } from 'vitest';
import { ApiError, type Agent } from '@jarvis/api';
import { agentDraft, createAgentStore, createBody, updateBody, type AgentScreenApi } from '../src/pages/assistant/common/agent.ts';

const agent = (id: number, extra: Partial<Agent> = {}): Agent => ({
    _id: id,
    name: `Agent ${id}`,
    icon: '',
    description: '',
    prompt: '',
    skills: [],
    builtIn: false,
    isDefault: false,
    createdAt: '2026-11-30T12:00:00.000Z',
    updatedAt: '2026-11-30T12:00:00.000Z',
    ...extra
});

function fakeApi(overrides: Partial<AgentScreenApi> = {}): AgentScreenApi {
    return {
        list: vi.fn(async () => ({ sharedPrompt: 'Be brief.', agents: [agent(1, { name: 'Jarvis', builtIn: true, isDefault: true }), agent(2, { name: 'Chef' })] })),
        create: vi.fn(async () => ({ success: true as const, _id: 3 })),
        update: vi.fn(async () => ({ success: true as const })),
        delete: vi.fn(async () => ({ success: true as const })),
        setDefault: vi.fn(async () => ({ success: true as const })),
        setSharedPrompt: vi.fn(async () => ({ success: true as const })),
        ...overrides
    };
}

describe('agent drafts', () => {
    it('edits an agent as text, and sends it trimmed, with the default model left out or cleared', () => {
        expect(agentDraft()).toEqual({ name: '', icon: '', description: '', prompt: '', model: '', effort: '', temperature: '', tools: [], skills: [] });
        const draft = { ...agentDraft(agent(2, { model: 'llama/q' })), name: ' Chef ', icon: ' 👨‍🍳 ', prompt: '  keep spaces ' };
        expect(createBody(draft)).toEqual({ name: 'Chef', icon: '👨‍🍳', description: '', prompt: '  keep spaces ', model: 'llama/q', tools: [], skills: [] });
        expect(createBody({ ...draft, model: '' })).not.toHaveProperty('model');
        expect(updateBody({ ...draft, model: '' }).model).toBeNull();
        expect(updateBody(draft).model).toBe('llama/q');
    });

    it("sends an effort and a temperature, leaves them out for the model's, and clears them in an edit", () => {
        const draft = agentDraft(agent(2, { effort: 'high', temperature: 0.2 }));
        expect([draft.effort, draft.temperature]).toEqual(['high', '0.2']);
        expect(createBody(draft)).toMatchObject({ effort: 'high', temperature: 0.2 });
        // A number box gives a number; out of range is left out.
        expect(createBody({ ...draft, temperature: 0 })).toMatchObject({ temperature: 0 });
        expect(createBody({ ...draft, effort: '', temperature: 3 })).not.toHaveProperty('temperature');
        expect(createBody({ ...draft, effort: '', temperature: '' })).not.toHaveProperty('effort');
        expect(updateBody({ ...draft, effort: '', temperature: '' })).toMatchObject({ effort: null, temperature: null });
    });

    it('sends exactly its tools and skills; an agent saved before tools has none', () => {
        const draft = agentDraft(agent(2, { tools: ['workspace__read'], skills: [7] }));
        expect(draft).toMatchObject({ tools: ['workspace__read'], skills: [7] });
        expect(createBody(draft)).toMatchObject({ tools: ['workspace__read'], skills: [7] });
        expect(updateBody({ ...draft, tools: [] })).toMatchObject({ tools: [], skills: [7] });
        expect(agentDraft(agent(3)).tools).toEqual([]);
    });
});

describe('agent store', () => {
    it('loads the agents and the shared instructions, and saves those', async () => {
        const api = fakeApi();
        const store = createAgentStore(api);
        await store.load();
        expect(store.state.agents.map((item) => item.name)).toEqual(['Jarvis', 'Chef']);
        expect(store.state.sharedPrompt).toBe('Be brief.');
        expect(await store.saveSharedPrompt('Be kind.')).toBe('');
        expect(api.setSharedPrompt).toHaveBeenCalledWith('Be kind.');
        expect(store.state.sharedPrompt).toBe('Be kind.');
    });

    it('adds and saves agents, reading the list again, and says why one was refused', async () => {
        const api = fakeApi();
        const store = createAgentStore(api);
        expect(await store.save(null, { ...agentDraft(), name: 'Coder' })).toBe('');
        expect(api.create).toHaveBeenCalledWith({ name: 'Coder', icon: '', description: '', prompt: '', tools: [], skills: [] });
        expect(api.list).toHaveBeenCalledTimes(1);
        expect(await store.save(2, agentDraft(agent(2, { name: 'Chef' })))).toBe('');
        expect(api.update).toHaveBeenCalledWith(2, { name: 'Chef', icon: '', description: '', prompt: '', model: null, effort: null, temperature: null, tools: [], skills: [] });

        const refused = createAgentStore(fakeApi({ create: vi.fn(async () => Promise.reject(new ApiError(409, 'api.agent.nameTaken', { params: { name: 'Chef' } }))) }));
        expect(await refused.save(null, { ...agentDraft(), name: 'Chef' })).toBe('There is already an agent named “Chef”.');
    });

    it('moves the default at once, and deletes', async () => {
        const api = fakeApi();
        const store = createAgentStore(api);
        await store.load();
        await store.setDefault(2);
        expect(store.state.agents.map((item) => [item.name, item.isDefault])).toEqual([
            ['Jarvis', false],
            ['Chef', true]
        ]);
        const blocked = createAgentStore(fakeApi({ delete: vi.fn(async () => Promise.reject(new ApiError(409, 'api.agent.builtIn', { params: { name: 'Jarvis' } }))) }));
        expect(await blocked.remove(1)).toBe('Jarvis is built in: it can be edited, but not deleted.');
        expect(await store.remove(2)).toBe('');
        expect(api.delete).toHaveBeenCalledWith(2);
    });
});
