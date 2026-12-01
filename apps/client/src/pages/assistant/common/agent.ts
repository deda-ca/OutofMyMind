import { reactive } from 'vue';
import type { Agent, AgentCreate, AgentUpdate, ApiClient, Effort, Id } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { formatTemperature, parseTemperature } from './tuning.ts';

// The Agents screen's state and actions (docs/agents.md): the shared instructions and the agents. No Vue components
// here, so it can be tested with a fake API.

/** The calls this screen makes: `api.agent`. */
export type AgentScreenApi = ApiClient['agent'];

/**
 * What the agent dialog edits. `model` '' is "the default model", and `effort` and `temperature` '' the model's own
 * (docs/effort-and-sampling.md); the temperature is what its number box holds. `tools` are exactly its tools (docs/tools.md, Agents).
 */
export interface AgentDraft {
    name: string;
    icon: string;
    description: string;
    prompt: string;
    model: string;
    effort: Effort | '';
    temperature: string | number;
    tools: string[];
    skills: Id[];
}

/** The draft for an agent (or a new one). */
export function agentDraft(agent?: Agent | null): AgentDraft {
    return {
        name: agent?.name ?? '',
        icon: agent?.icon ?? '',
        description: agent?.description ?? '',
        prompt: agent?.prompt ?? '',
        model: agent?.model ?? '',
        effort: agent?.effort ?? '',
        temperature: agent?.temperature !== undefined ? formatTemperature(agent.temperature) : '',
        tools: [...(agent?.tools ?? [])],
        skills: [...(agent?.skills ?? [])]
    };
}

/** What a draft sends for a new agent: trimmed, without a model, effort or temperature when it uses the model's. */
export function createBody(draft: AgentDraft): AgentCreate {
    const body: AgentCreate = { name: draft.name.trim(), icon: draft.icon.trim(), description: draft.description.trim(), prompt: draft.prompt, tools: [...draft.tools], skills: [...draft.skills] };
    if (draft.model) body.model = draft.model;
    if (draft.effort) body.effort = draft.effort;
    const temperature = parseTemperature(draft.temperature);
    if (temperature !== null) body.temperature = temperature;
    return body;
}

/** What a draft sends for an edit: as for a new one, with `null` to clear the model, effort or temperature. */
export function updateBody(draft: AgentDraft): AgentUpdate {
    return { ...createBody(draft), model: draft.model || null, effort: draft.effort || null, temperature: parseTemperature(draft.temperature) };
}

export type AgentStore = ReturnType<typeof createAgentStore>;

export function createAgentStore(api: AgentScreenApi) {
    const state = reactive({
        agents: [] as Agent[],
        /** The shared instructions as saved. */
        sharedPrompt: '',
        loading: false,
        /** Loading or a list action failed: shown above the list. */
        error: ''
    });

    async function load(): Promise<void> {
        state.loading = true;
        try {
            const view = await api.list();
            state.agents = view.agents;
            state.sharedPrompt = view.sharedPrompt;
            state.error = '';
        } catch (error) {
            state.error = errorMessage(error);
        } finally {
            state.loading = false;
        }
    }

    /** Saves the shared instructions. The error, or '' when saved. */
    async function saveSharedPrompt(text: string): Promise<string> {
        try {
            await api.setSharedPrompt(text);
            state.sharedPrompt = text;
            return '';
        } catch (error) {
            return errorMessage(error);
        }
    }

    /** Adds an agent (`id` null) or saves one. The error, or '' when saved; the list is read again. */
    async function save(id: Id | null, draft: AgentDraft): Promise<string> {
        try {
            if (id === null) await api.create(createBody(draft));
            else await api.update(id, updateBody(draft));
        } catch (error) {
            return errorMessage(error);
        }
        await load();
        return '';
    }

    /** Deletes an agent. The error, or '' when deleted. */
    async function remove(id: Id): Promise<string> {
        try {
            await api.delete(id);
        } catch (error) {
            return errorMessage(error);
        }
        await load();
        return '';
    }

    async function setDefault(id: Id): Promise<void> {
        try {
            await api.setDefault(id);
            state.agents = state.agents.map((agent) => ({ ...agent, isDefault: agent._id === id }));
            state.error = '';
        } catch (error) {
            state.error = errorMessage(error);
        }
    }

    return { state, load, saveSharedPrompt, save, remove, setDefault };
}
