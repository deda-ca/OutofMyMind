import { reactive } from 'vue';
import type { ApiClient, Id, ScreenContext, Skill, SkillCreate } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { t } from '../../../i18n/index.ts';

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

// ------------------------------------------------------------------ for Jarvis (docs/skills.md, Editing skills with Jarvis)

/** The skill dialog as it is open now: the skill being edited (null: a new one), what the form holds, and whether that differs from what was saved. */
export interface SkillEditorView {
    skill: Skill | null;
    draft: SkillDraft;
    changed: boolean;
}

/** A skill in one line, with its id, as the screen lists it for Jarvis. */
function skillLine(skill: Skill): string {
    const parts = [`- ${skill.icon ? `${skill.icon} ` : ''}${skill.name} (skill ${skill._id})`];
    const facts = [skill.description, skill.tools.length ? `needs ${skill.tools.join(', ')}` : '', skill.alwaysLoad ? 'always loaded' : ''].filter(Boolean);
    return facts.length ? `${parts[0]}: ${facts.join(' · ')}` : parts[0]!;
}

/** What the form holds, as text: so Jarvis sees a draft that isn't saved. */
function draftText(draft: SkillDraft): string {
    return [
        `Name: ${draft.name || '(empty)'}`,
        `Icon: ${draft.icon || '(none)'}`,
        `When to use it: ${draft.description || '(empty)'}`,
        `Tools: ${draft.tools.join(', ') || '(none)'}`,
        `Always load: ${draft.alwaysLoad ? 'yes' : 'no'}`,
        'Instructions:',
        draft.instructions || '(empty)'
    ].join('\n');
}

/**
 * The Skills screen for Jarvis: what is open in the editor (a draft that isn't saved is shown whole, since Jarvis can't
 * read it any other way), and the skills with their ids. The skill being edited, else the one selected, is `selected`.
 */
export function skillScreen(skills: Skill[], selected: Skill | null, editor: SkillEditorView | null): ScreenContext {
    const lines: string[] = [];
    if (editor) {
        const open = editor.skill;
        lines.push(open ? `Open in the editor: ${open.name} (skill ${open._id}).` : 'A new skill is open in the editor, not saved yet.');
        if (!open || editor.changed) {
            lines.push(open ? 'The form holds changes not saved yet (skills__read gives the saved skill):' : 'What the form holds now:', draftText(editor.draft));
        }
        lines.push('');
    }
    lines.push(`Skills: ${skills.length}.`, ...skills.map(skillLine));
    const shown = editor ? editor.skill : selected;
    return {
        app: 'skill',
        title: editor ? `${t('menu.item.skill')} › ${editor.skill?.name || t('assistant.skill.newTitle')}` : t('menu.item.skill'),
        selected: shown ? [{ kind: 'skill', _id: shown._id, label: shown.name }] : [],
        view: lines.join('\n')
    };
}

/** What a skill list that has just been read means for the dialog open on `editing`. */
export type EditorSync =
    /** Nothing to do. */
    | { kind: 'keep' }
    /** The skill being edited is gone (deleted). */
    | { kind: 'gone' }
    /** Changed meanwhile, and the form has no changes of its own: show the saved one. */
    | { kind: 'reload'; skill: Skill }
    /** Changed meanwhile, and the form has changes of its own: say so, and let the user choose. */
    | { kind: 'outdated'; skill: Skill }
    /** The dialog was on a new skill, and one has been added (by Jarvis, from the draft it saw): show that one. */
    | { kind: 'saved'; skill: Skill };

/** `editing`: the skill the dialog is on (null: new); `known`: the ids there were when it was last checked; `changed`: whether the form differs from what it was given. */
export function syncEditor(editing: Skill | null, known: readonly Id[], skills: readonly Skill[], changed: boolean): EditorSync {
    if (editing === null) {
        const added = skills.filter((skill) => !known.includes(skill._id));
        return added.length === 1 ? { kind: 'saved', skill: added[0]! } : { kind: 'keep' };
    }
    const fresh = skills.find((skill) => skill._id === editing._id);
    if (!fresh) return { kind: 'gone' };
    if (fresh.updatedAt === editing.updatedAt) return { kind: 'keep' };
    return changed ? { kind: 'outdated', skill: fresh } : { kind: 'reload', skill: fresh };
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
