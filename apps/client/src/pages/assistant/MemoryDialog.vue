<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import { MEMORY_TEXT_MAX, MEMORY_TOPIC_MAX } from '@jarvis/shared';
import type { Agent, Memory, MemoryVersion } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import {
    ACTION_LABEL,
    KIND_HINT,
    KIND_LABEL,
    MEMORY_KINDS,
    MEMORY_KIND_MODE,
    draftMode,
    memoryDraft,
    syncEditor,
    topicsOf,
    versionTime,
    type MemoryDraft,
    type MemoryEditorView,
    type MemoryStore
} from './common/memory.ts';

/**
 * Adds or edits a memory (docs/memory.md, Client): its text, kind, topic, how it is sent, the agents it is for, until when, and
 * whether it is on; with its history under it, each version with Restore. Delete is here too (it only hides the memory). While
 * it is open it follows the list: a memory changed meanwhile (by Jarvis, say) is shown as saved, or, when the form has changes
 * of its own, flagged.
 */
const props = defineProps<{ store: MemoryStore; agents: Agent[] }>();

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
/** The memory being edited; null: a new one. */
const editing = ref<Memory | null>(null);
const draft = ref<MemoryDraft>(memoryDraft());
const baseline = ref('');
const error = ref('');
const busy = ref(false);
/** Whether the dialog is open. */
const isOpen = ref(false);
/** The ids the memories had when the list was last checked, to see a new memory appear. */
let knownIds: number[] = [];
/** The memory was changed while the form had changes of its own. */
const outdated = ref(false);
/** What happened to the memory while the dialog was open, in words. */
const notice = ref('');
/** The memory's history, newest first: read from the server when the dialog shows a memory, and again when it changes. */
const versions = ref<MemoryVersion[]>([]);

const changed = computed(() => JSON.stringify(draft.value) !== baseline.value);
const canSave = computed(() => draft.value.text.trim() !== '' && changed.value && !busy.value);
const topics = computed(() => topicsOf(props.store.state.memories));

/** What the form holds now, for Jarvis (the screen); null when the dialog is closed. */
const editor = computed<MemoryEditorView | null>(() => (isOpen.value ? { memory: editing.value, draft: draft.value, changed: changed.value } : null));

/** Opens the dialog on a memory, or on a new one. */
function open(memory: Memory | null): void {
    editing.value = memory;
    draft.value = memoryDraft(memory);
    baseline.value = JSON.stringify(draft.value);
    error.value = '';
    outdated.value = false;
    notice.value = '';
    knownIds = props.store.state.memories.map((item) => item._id);
    versions.value = [];
    void loadHistory();
    isOpen.value = true;
    dialog.value?.showModal();
}

/** Reads the history of the memory being edited (none for a new one). An answer for a memory no longer shown is dropped. */
async function loadHistory(): Promise<void> {
    const id = editing.value?._id;
    if (id === undefined) {
        versions.value = [];
        return;
    }
    const read = await props.store.history(id);
    if (editing.value?._id !== id) return;
    versions.value = read.versions;
    if (read.error) error.value = read.error;
}

/** Shows `memory` as it is saved, dropping what the form held. */
function take(memory: Memory, words: string): void {
    editing.value = memory;
    draft.value = memoryDraft(memory);
    baseline.value = JSON.stringify(draft.value);
    outdated.value = false;
    notice.value = words;
    void loadHistory();
}

/** The saved version, in place of what the form holds. */
function loadSaved(): void {
    const saved = props.store.state.memories.find((item) => item._id === editing.value?._id);
    if (saved) take(saved, t('assistant.memory.changedMeanwhile'));
}

// The list is read again when a memory changes, here or elsewhere (Jarvis): follow it, unless this dialog is the one saving.
watch(
    () => props.store.state.memories,
    (memories) => {
        if (!isOpen.value || busy.value) return;
        const sync = syncEditor(editing.value, knownIds, memories, changed.value);
        knownIds = memories.map((item) => item._id);
        if (sync.kind === 'gone') {
            dialog.value?.close();
        } else if (sync.kind === 'outdated') outdated.value = true;
        else if (sync.kind === 'reload') take(sync.memory, t('assistant.memory.changedMeanwhile'));
        else if (sync.kind === 'saved') take(sync.memory, t('assistant.memory.madeMeanwhile'));
    }
);

function close(): void {
    if (changed.value && !window.confirm(t('assistant.memory.discard'))) return;
    dialog.value?.close();
}

async function save(): Promise<void> {
    if (!canSave.value) return;
    busy.value = true;
    error.value = await props.store.save(editing.value?._id ?? null, draft.value);
    busy.value = false;
    if (!error.value) dialog.value?.close();
}

async function remove(): Promise<void> {
    const memory = editing.value;
    if (!memory || !window.confirm(t('assistant.memory.deleteConfirm'))) return;
    busy.value = true;
    error.value = await props.store.remove(memory._id);
    busy.value = false;
    if (!error.value) dialog.value?.close();
}

/** Goes back to a version of the history (its `version`). The memory is shown as it is then. */
async function restore(version: number): Promise<void> {
    const memory = editing.value;
    if (!memory) return;
    if (changed.value && !window.confirm(t('assistant.memory.discard'))) return;
    busy.value = true;
    error.value = await props.store.restore(memory._id, version);
    busy.value = false;
    const saved = props.store.state.memories.find((item) => item._id === memory._id);
    if (!error.value && saved) {
        knownIds = props.store.state.memories.map((item) => item._id);
        take(saved, '');
    }
}

/** Ticks or unticks an agent. */
function setAgent(id: number, on: boolean): void {
    const rest = draft.value.agents.filter((item) => item !== id);
    draft.value.agents = on ? [...rest, id] : rest;
}

/** What a history entry changed the memory to, in a line: the kind, topic and so on when they matter. */
function versionLine(version: MemoryVersion): string {
    const parts = [t(KIND_LABEL[version.kind])];
    if (version.topic) parts.push(version.topic);
    if (version.until) parts.push(t('assistant.memory.untilOn', { day: version.until }));
    if (!version.enabled) parts.push(t('assistant.memory.switchOff'));
    if (version.deleted) parts.push(t('assistant.memory.historyDeleted'));
    return parts.join(' · ');
}

defineExpose({ open, editor });
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-lg dialog-scrollable memory-dialog" aria-labelledby="memory-dialog-title" @cancel.prevent="close" @close="isOpen = false">
        <div class="dialog-header">
            <h2 id="memory-dialog-title" class="dialog-title h5">{{ editing ? t('assistant.memory.editTitle') : t('assistant.memory.newTitle') }}</h2>
            <button type="button" class="btn-close" :aria-label="t('assistant.memory.close')" @click="close"></button>
        </div>

        <form class="dialog-body d-grid gap-3" @submit.prevent="save">
            <div v-if="outdated" class="alert theme-warning d-flex flex-wrap align-items-center gap-2 mb-0" role="alert">
                <span class="me-auto">{{ t('assistant.memory.outdated') }}</span>
                <button type="button" class="btn-outline theme-secondary btn-sm" @click="loadSaved">{{ t('assistant.memory.loadSaved') }}</button>
            </div>
            <div v-else-if="notice" class="alert theme-info mb-0" role="status">{{ notice }}</div>

            <div>
                <label class="form-label text-sm" for="memory-text">{{ t('assistant.memory.text') }}</label>
                <textarea id="memory-text" v-model="draft.text" class="form-control" rows="3" :maxlength="MEMORY_TEXT_MAX" :placeholder="t('assistant.memory.textPlaceholder')" required></textarea>
                <div class="form-text text-xs">{{ t('assistant.memory.textHint', { count: draft.text.length, max: MEMORY_TEXT_MAX }) }}</div>
            </div>

            <div class="d-flex flex-wrap gap-3">
                <div class="flex-grow-1">
                    <label class="form-label text-sm" for="memory-kind">{{ t('assistant.memory.kind') }}</label>
                    <select id="memory-kind" v-model="draft.kind" class="form-control">
                        <option v-for="kind in MEMORY_KINDS" :key="kind" :value="kind">{{ t(KIND_LABEL[kind]) }}</option>
                    </select>
                    <div class="form-text text-xs">{{ t(KIND_HINT[draft.kind]) }}</div>
                </div>
                <div class="flex-grow-1">
                    <label class="form-label text-sm" for="memory-topic">{{ t('assistant.memory.topic') }}</label>
                    <input id="memory-topic" v-model="draft.topic" class="form-control" list="memory-topics" :maxlength="MEMORY_TOPIC_MAX" />
                    <datalist id="memory-topics">
                        <option v-for="topic in topics" :key="topic" :value="topic"></option>
                    </datalist>
                    <div class="form-text text-xs">{{ t('assistant.memory.topicHint') }}</div>
                </div>
            </div>

            <div class="d-flex flex-wrap gap-3">
                <div class="flex-grow-1">
                    <label class="form-label text-sm" for="memory-mode">{{ t('assistant.memory.mode') }}</label>
                    <select id="memory-mode" v-model="draft.mode" class="form-control">
                        <option value="">
                            {{ t('assistant.memory.modeKind', { mode: draftMode({ kind: draft.kind, mode: '' }) === 'always' ? t('assistant.memory.alwaysOn') : t('assistant.memory.modeRecall') }) }}
                        </option>
                        <option value="always" :disabled="MEMORY_KIND_MODE[draft.kind] === 'always'">{{ t('assistant.memory.modeAlways') }}</option>
                        <option value="recall" :disabled="MEMORY_KIND_MODE[draft.kind] === 'recall'">{{ t('assistant.memory.modeRecall') }}</option>
                    </select>
                    <div class="form-text text-xs">{{ t('assistant.memory.modeHint') }}</div>
                </div>
                <div>
                    <label class="form-label text-sm" for="memory-until">{{ t('assistant.memory.until') }}</label>
                    <div class="d-flex gap-1">
                        <input id="memory-until" v-model="draft.until" type="date" class="form-control" />
                        <button v-if="draft.until" type="button" class="btn-outline theme-secondary btn-sm" :aria-label="t('assistant.memory.cancel')" @click="draft.until = ''">
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                    </div>
                    <div class="form-text text-xs">{{ t('assistant.memory.untilHint') }}</div>
                </div>
            </div>

            <fieldset v-if="agents.length">
                <legend class="form-label text-sm">{{ t('assistant.memory.agents') }}</legend>
                <div class="d-flex flex-wrap gap-3">
                    <label v-for="agent in agents" :key="agent._id" class="d-flex align-items-center gap-2">
                        <input type="checkbox" class="check" :checked="draft.agents.includes(agent._id)" @change="setAgent(agent._id, ($event.target as HTMLInputElement).checked)" />
                        <span aria-hidden="true">{{ agent.icon }}</span>{{ agent.name }}
                    </label>
                </div>
                <div class="form-text text-xs">{{ draft.agents.length ? t('assistant.memory.agentsHint') : t('assistant.memory.agentsAll') }}</div>
            </fieldset>

            <div>
                <label class="d-flex align-items-center gap-2">
                    <span class="switch"><input v-model="draft.enabled" type="checkbox" role="switch" /></span>{{ t('assistant.memory.enabled') }}
                </label>
                <div class="form-text text-xs">{{ t('assistant.memory.enabledHint') }}</div>
            </div>

            <!-- Enter in a field saves. -->
            <button type="submit" class="visually-hidden" tabindex="-1" :disabled="!canSave">{{ t('assistant.memory.save') }}</button>
        </form>

        <section v-if="editing" class="dialog-body border-top pt-3" aria-labelledby="memory-history-title">
            <h3 id="memory-history-title" class="h6 mb-1">{{ t('assistant.memory.history') }}</h3>
            <p class="text-xs fg-2">{{ t('assistant.memory.historyHint') }}</p>
            <ol class="list-unstyled d-grid gap-2 mb-0">
                <li v-for="(entry, position) in versions" :key="entry.version" class="d-flex align-items-start gap-2 text-sm">
                    <div class="flex-grow-1 min-w-0">
                        <div class="text-xs fg-2">
                            {{
                                t('assistant.memory.historyBy', {
                                    action: t(ACTION_LABEL[entry.action]),
                                    by: entry.by === 'jarvis' ? t('assistant.memory.byJarvis') : t('assistant.memory.byUser')
                                })
                            }}
                            · {{ versionTime(entry.at) }}
                            <span v-if="entry.conversationId"> · {{ t('assistant.memory.historyConversation') }}</span>
                            <span v-if="position === 0" class="badge theme-secondary ms-1">{{ t('assistant.memory.historyNow') }}</span>
                        </div>
                        <div class="text-break" :class="{ 'text-decoration-line-through': entry.deleted }">{{ entry.text }}</div>
                        <div class="text-xs fg-2">{{ versionLine(entry) }}</div>
                    </div>
                    <button v-if="position > 0" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="busy" @click="restore(entry.version)">
                        <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('assistant.memory.restore') }}
                    </button>
                </li>
            </ol>
        </section>

        <div class="dialog-footer flex-wrap">
            <button v-if="editing" type="button" class="btn-outline theme-danger" :disabled="busy" @click="remove">
                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('assistant.memory.delete') }}
            </button>
            <span class="me-auto text-sm fg-danger" role="status">{{ error }}</span>
            <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('assistant.memory.cancel') }}</button>
            <button type="button" class="btn-solid theme-primary" :disabled="!canSave" @click="save">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('assistant.memory.save') }}
            </button>
        </div>
    </dialog>
</template>

<style scoped>
/* At the top of the screen, as the other dialogs. */
.memory-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
