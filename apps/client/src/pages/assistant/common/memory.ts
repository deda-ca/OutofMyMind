import { reactive } from 'vue';
import { MEMORY_KINDS, MEMORY_KIND_MODE, MEMORY_MODES, MEMORY_RULE_KINDS, type MemoryKind, type MemoryMode } from '@jarvis/shared';
import type { ApiClient, Id, Memory, MemoryBudget, MemoryCreate, MemoryVersion, ScreenContext } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { t, type TranslationKey } from '../../../i18n/index.ts';

// The Memory screen's state and actions (docs/memory.md). No Vue components here, so it can be tested with a fake API.

export { MEMORY_KINDS, MEMORY_KIND_MODE, MEMORY_MODES, MEMORY_RULE_KINDS };

/** The calls this screen makes: `api.memory`. */
export type MemoryScreenApi = ApiClient['memory'];

/** Each kind's name, what it is for, and its icon. From `MEMORY_KINDS`, so adding a kind is one line in each. */
export const KIND_LABEL: Record<MemoryKind, TranslationKey> = {
    instruction: 'assistant.memory.kindInstruction',
    preference: 'assistant.memory.kindPreference',
    fact: 'assistant.memory.kindFact',
    project: 'assistant.memory.kindProject',
    decision: 'assistant.memory.kindDecision',
    context: 'assistant.memory.kindContext'
};
export const KIND_HINT: Record<MemoryKind, TranslationKey> = {
    instruction: 'assistant.memory.kindInstructionHint',
    preference: 'assistant.memory.kindPreferenceHint',
    fact: 'assistant.memory.kindFactHint',
    project: 'assistant.memory.kindProjectHint',
    decision: 'assistant.memory.kindDecisionHint',
    context: 'assistant.memory.kindContextHint'
};
export const KIND_ICON: Record<MemoryKind, string> = {
    instruction: 'fa-solid fa-shield-halved',
    preference: 'fa-solid fa-sliders',
    fact: 'fa-solid fa-circle-info',
    project: 'fa-solid fa-diagram-project',
    decision: 'fa-solid fa-gavel',
    context: 'fa-solid fa-hourglass-half'
};

/** What the memory dialog edits. `mode` is '' for the kind's own. */
export interface MemoryDraft {
    text: string;
    kind: MemoryKind;
    topic: string;
    mode: MemoryMode | '';
    agents: Id[];
    until: string;
    enabled: boolean;
}

/** The draft for a memory (or a new one). */
export function memoryDraft(memory?: Memory | null): MemoryDraft {
    return {
        text: memory?.text ?? '',
        kind: memory?.kind ?? 'fact',
        topic: memory?.topic ?? '',
        // A memory with its kind's own mode shows as that, so a change of kind brings the new kind's mode.
        mode: memory && memory.mode !== MEMORY_KIND_MODE[memory.kind] ? memory.mode : '',
        agents: [...(memory?.agents ?? [])],
        until: memory?.until ?? '',
        enabled: memory?.enabled ?? true
    };
}

/** What a draft sends: trimmed; the mode only when it isn't the kind's own. */
export function memoryBody(draft: MemoryDraft): MemoryCreate {
    return {
        text: draft.text.trim(),
        kind: draft.kind,
        topic: draft.topic.trim(),
        mode: draft.mode || MEMORY_KIND_MODE[draft.kind],
        agents: [...draft.agents],
        until: draft.until || null,
        enabled: draft.enabled
    };
}

/** The mode a memory has, as its draft says. */
export function draftMode(draft: Pick<MemoryDraft, 'kind' | 'mode'>): MemoryMode {
    return draft.mode || MEMORY_KIND_MODE[draft.kind];
}

/** Whether a memory's `until` has passed (`today` is `YYYY-MM-DD`). */
export function expired(memory: Pick<Memory, 'until'>, today: string): boolean {
    return memory.until !== null && memory.until < today;
}

/** Today as a local `YYYY-MM-DD`. */
export function todayDay(now = new Date()): string {
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** A memory is a rule when it is an always-on instruction or preference. */
export function isRule(memory: Pick<Memory, 'kind' | 'mode'>): boolean {
    return memory.mode === 'always' && MEMORY_RULE_KINDS.includes(memory.kind);
}

/** A group of memories under one topic ('' is the memories with none, shown first). */
export interface MemoryGroup {
    topic: string;
    memories: Memory[];
}

/** The memories that match a filter (a kind, and words in the text or topic), grouped by topic: none first, then by name. Order within a group is kept. */
export function groupMemories(memories: readonly Memory[], filter: { kind: MemoryKind | ''; search: string }): MemoryGroup[] {
    const words = filter.search.toLowerCase().split(/\s+/).filter(Boolean);
    const kept = memories.filter((memory) => {
        if (filter.kind && memory.kind !== filter.kind) return false;
        const text = `${memory.text} ${memory.topic}`.toLowerCase();
        return words.every((word) => text.includes(word));
    });
    const groups = new Map<string, Memory[]>();
    for (const memory of kept) groups.set(memory.topic, [...(groups.get(memory.topic) ?? []), memory]);
    return [...groups].map(([topic, list]) => ({ topic, memories: list })).sort((a, b) => (a.topic === '' ? -1 : b.topic === '' ? 1 : a.topic.localeCompare(b.topic)));
}

/** The topics there are, for the dialog's suggestions. */
export function topicsOf(memories: readonly Memory[]): string[] {
    return [...new Set(memories.map((memory) => memory.topic).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/** How full the prompt's block is, as a percentage (at most 100). */
export function budgetPercent(budget: Pick<MemoryBudget, 'used' | 'limit'>): number {
    return budget.limit > 0 ? Math.min(100, Math.round((budget.used / budget.limit) * 100)) : 0;
}

/** A history entry's day and time, as the dialog shows it. */
export function versionTime(at: string): string {
    return new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** What a history entry did, in a word for its label. */
export const ACTION_LABEL: Record<MemoryVersion['action'], TranslationKey> = {
    created: 'assistant.memory.actionCreated',
    changed: 'assistant.memory.actionChanged',
    deleted: 'assistant.memory.actionDeleted',
    restored: 'assistant.memory.actionRestored'
};

// ------------------------------------------------------------------ for Jarvis (the bubble, docs/bubble.md)

/** The memory dialog as it is open now: the memory being edited (null: a new one), what the form holds, and whether that differs from what was saved. */
export interface MemoryEditorView {
    memory: Memory | null;
    draft: MemoryDraft;
    changed: boolean;
}

/** A memory in one line, with its id, as the screen lists it for Jarvis. */
function memoryLine(memory: Memory): string {
    const facts = [
        memory.kind,
        memory.topic ? `topic ${memory.topic}` : '',
        memory.mode === 'always' ? 'always on' : '',
        memory.until ? `until ${memory.until}` : '',
        memory.enabled ? '' : 'switched off'
    ].filter(Boolean);
    return `- ${memory.text} (memory ${memory._id}; ${facts.join(', ')})`;
}

/** What the form holds, as text: so Jarvis sees a draft that isn't saved. */
function draftText(draft: MemoryDraft): string {
    return [
        `Text: ${draft.text || '(empty)'}`,
        `Kind: ${draft.kind}`,
        `Topic: ${draft.topic || '(none)'}`,
        `Mode: ${draftMode(draft)}`,
        `Until: ${draft.until || '(no end)'}`,
        `Switched on: ${draft.enabled ? 'yes' : 'no'}`
    ].join('\n');
}

/**
 * The Memory screen for Jarvis: what is open in the dialog (a draft that isn't saved is shown whole), and the memories with
 * their ids. The memory being edited, else the one selected, is `selected`.
 */
export function memoryScreen(memories: Memory[], selected: Memory | null, editor: MemoryEditorView | null): ScreenContext {
    const lines: string[] = [];
    if (editor) {
        const open = editor.memory;
        lines.push(open ? `Open in the editor: "${open.text}" (memory ${open._id}).` : 'A new memory is open in the editor, not saved yet.');
        if (!open || editor.changed) lines.push(open ? 'The form holds changes not saved yet:' : 'What the form holds now:', draftText(editor.draft));
        lines.push('');
    }
    lines.push(`Memories: ${memories.length}.`, ...memories.map(memoryLine));
    const shown = editor ? editor.memory : selected;
    return {
        app: 'memory',
        title: editor ? `${t('menu.item.memory')} › ${editor.memory ? t('assistant.memory.editTitle') : t('assistant.memory.newTitle')}` : t('menu.item.memory'),
        selected: shown ? [{ kind: 'memory', _id: shown._id, label: shown.text.slice(0, 80) }] : [],
        view: lines.join('\n')
    };
}

/** What a memory list that has just been read means for the dialog open on `editing`. */
export type EditorSync =
    /** Nothing to do. */
    | { kind: 'keep' }
    /** The memory being edited is gone (deleted). */
    | { kind: 'gone' }
    /** Changed meanwhile, and the form has no changes of its own: show the saved one. */
    | { kind: 'reload'; memory: Memory }
    /** Changed meanwhile, and the form has changes of its own: say so, and let the user choose. */
    | { kind: 'outdated'; memory: Memory }
    /** The dialog was on a new memory, and one has been added (by Jarvis, from the draft it saw): show that one. */
    | { kind: 'saved'; memory: Memory };

/** `editing`: the memory the dialog is on (null: new); `known`: the ids there were when it was last checked; `changed`: whether the form differs from what it was given. */
export function syncEditor(editing: Memory | null, known: readonly Id[], memories: readonly Memory[], changed: boolean): EditorSync {
    if (editing === null) {
        const added = memories.filter((memory) => !known.includes(memory._id));
        return added.length === 1 ? { kind: 'saved', memory: added[0]! } : { kind: 'keep' };
    }
    const fresh = memories.find((memory) => memory._id === editing._id);
    if (!fresh) return { kind: 'gone' };
    if (fresh.updatedAt === editing.updatedAt) return { kind: 'keep' };
    return changed ? { kind: 'outdated', memory: fresh } : { kind: 'reload', memory: fresh };
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;

export function createMemoryStore(api: MemoryScreenApi) {
    const state = reactive({
        memories: [] as Memory[],
        deleted: [] as Memory[],
        budget: null as MemoryBudget | null,
        loading: false,
        /** Loading failed: shown above the list. */
        error: ''
    });

    async function load(): Promise<void> {
        state.loading = true;
        try {
            const view = await api.list();
            state.memories = view.memories;
            state.deleted = view.deleted;
            state.budget = view.budget;
            state.error = '';
        } catch (error) {
            state.error = errorMessage(error);
        } finally {
            state.loading = false;
        }
    }

    /** Runs a call, then reads the list again. The error, or ''. */
    async function act(call: () => Promise<unknown>): Promise<string> {
        try {
            await call();
        } catch (error) {
            return errorMessage(error);
        }
        await load();
        return '';
    }

    /** Adds a memory (`id` null) or saves one. */
    const save = (id: Id | null, draft: MemoryDraft): Promise<string> => act(() => (id === null ? api.create(memoryBody(draft)) : api.update(id, memoryBody(draft))));
    /** Switches a memory on or off. */
    const toggle = (id: Id, enabled: boolean): Promise<string> => act(() => api.update(id, { enabled }));
    /** Deletes a memory: it is hidden, and kept. */
    const remove = (id: Id): Promise<string> => act(() => api.delete(id));
    /** Goes back to a version (its `version`); without one, the version before the last change. */
    const restore = (id: Id, version?: number): Promise<string> => act(() => api.restore(id, version));

    /** A memory's history, newest first, read when the dialog shows it (it isn't in the list); the error, or ''. */
    async function history(id: Id): Promise<{ versions: MemoryVersion[]; error: string }> {
        try {
            return { versions: (await api.history(id)).versions.reverse(), error: '' };
        } catch (error) {
            return { versions: [], error: errorMessage(error) };
        }
    }

    return { state, load, save, toggle, remove, restore, history };
}
