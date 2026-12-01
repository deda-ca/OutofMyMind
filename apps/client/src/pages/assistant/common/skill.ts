import { reactive } from 'vue';
import type { ApiClient, Id, Skill, SkillCreate } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';

// The Skills screen's state and actions (docs/skills.md). No Vue components here, so it can be tested with a fake API.

/** The calls this screen makes: `api.skill`. */
export type SkillScreenApi = ApiClient['skill'];

/** What the skill dialog edits. */
export interface SkillDraft {
    name: string;
    icon: string;
    description: string;
    instructions: string;
    tools: string[];
    alwaysLoad: boolean;
}

/** The draft for a skill (or a new one). */
export function skillDraft(skill?: Skill | null): SkillDraft {
    return {
        name: skill?.name ?? '',
        icon: skill?.icon ?? '',
        description: skill?.description ?? '',
        instructions: skill?.instructions ?? '',
        tools: [...(skill?.tools ?? [])],
        alwaysLoad: skill?.alwaysLoad ?? false
    };
}

/** What a draft sends: trimmed (the instructions as typed). */
export function skillBody(draft: SkillDraft): SkillCreate {
    return {
        name: draft.name.trim(),
        icon: draft.icon.trim(),
        description: draft.description.trim(),
        instructions: draft.instructions,
        tools: [...draft.tools],
        alwaysLoad: draft.alwaysLoad
    };
}

export type SkillStore = ReturnType<typeof createSkillStore>;

export function createSkillStore(api: SkillScreenApi) {
    const state = reactive({
        skills: [] as Skill[],
        loading: false,
        /** Loading failed: shown above the list. */
        error: ''
    });

    async function load(): Promise<void> {
        state.loading = true;
        try {
            state.skills = (await api.list()).skills;
            state.error = '';
        } catch (error) {
            state.error = errorMessage(error);
        } finally {
            state.loading = false;
        }
    }

    /** Adds a skill (`id` null) or saves one. The error, or '' when saved; the list is read again. */
    async function save(id: Id | null, draft: SkillDraft): Promise<string> {
        try {
            if (id === null) await api.create(skillBody(draft));
            else await api.update(id, skillBody(draft));
        } catch (error) {
            return errorMessage(error);
        }
        await load();
        return '';
    }

    /** Deletes a skill. The error, or '' when deleted. */
    async function remove(id: Id): Promise<string> {
        try {
            await api.delete(id);
        } catch (error) {
            return errorMessage(error);
        }
        await load();
        return '';
    }

    return { state, load, save, remove };
}
