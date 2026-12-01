<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import { SKILL_TEXT_MAX, type Skill, type ToolListView } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { skillDraft, syncEditor, type SkillDraft, type SkillEditorView, type SkillStore } from './common/skill.ts';
import ToolPicker from './ToolPicker.vue';

/**
 * Adds or edits a skill (docs/skills.md, Client): its icon, name, when to use it, its instructions (templates in them), the
 * tools it needs, and whether it is always loaded. Delete is here too. While it is open it follows the list: a skill changed
 * meanwhile (by Jarvis, say) is shown as saved, or, when the form has changes of its own, flagged.
 */
const props = defineProps<{ store: SkillStore; tools: ToolListView | null }>();

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
/** The skill being edited; null: a new one. */
const editing = ref<Skill | null>(null);
const draft = ref<SkillDraft>(skillDraft());
const baseline = ref('');
const error = ref('');
const busy = ref(false);
/** Counts the times the dialog opens, so the tool picker starts afresh from each record's list. */
const openCount = ref(0);
/** Whether the dialog is open. */
const isOpen = ref(false);
/** The ids the skills had when the list was last checked, to see a new skill appear. */
let knownIds: number[] = [];
/** The skill was changed while the form had changes of its own. */
const outdated = ref(false);
/** What happened to the skill while the dialog was open, in words. */
const notice = ref('');

const changed = computed(() => JSON.stringify(draft.value) !== baseline.value);
const canSave = computed(() => draft.value.name.trim() !== '' && changed.value && !busy.value);

/** What the form holds now, for Jarvis (the screen); null when the dialog is closed. */
const editor = computed<SkillEditorView | null>(() => (isOpen.value ? { skill: editing.value, draft: draft.value, changed: changed.value } : null));

/** Opens the dialog on a skill, or on a new one. */
function open(skill: Skill | null): void {
    editing.value = skill;
    openCount.value++;
    draft.value = skillDraft(skill);
    baseline.value = JSON.stringify(draft.value);
    error.value = '';
    outdated.value = false;
    notice.value = '';
    knownIds = props.store.state.skills.map((skill) => skill._id);
    isOpen.value = true;
    dialog.value?.showModal();
}

/** Shows `skill` as it is saved, dropping what the form held. */
function take(skill: Skill, words: string): void {
    editing.value = skill;
    openCount.value++;
    draft.value = skillDraft(skill);
    baseline.value = JSON.stringify(draft.value);
    outdated.value = false;
    notice.value = words;
}

/** The saved version, in place of what the form holds. */
function loadSaved(): void {
    const saved = props.store.state.skills.find((skill) => skill._id === editing.value?._id);
    if (saved) take(saved, t('assistant.skill.changedMeanwhile'));
}

// The list is read again when a skill changes, here or elsewhere (Jarvis): follow it, unless this dialog is the one saving.
watch(
    () => props.store.state.skills,
    (skills) => {
        if (!isOpen.value || busy.value) return;
        const sync = syncEditor(editing.value, knownIds, skills, changed.value);
        knownIds = skills.map((skill) => skill._id);
        if (sync.kind === 'gone') dialog.value?.close();
        else if (sync.kind === 'outdated') outdated.value = true;
        else if (sync.kind === 'reload') take(sync.skill, t('assistant.skill.changedMeanwhile'));
        else if (sync.kind === 'saved') take(sync.skill, t('assistant.skill.madeMeanwhile'));
    }
);

function close(): void {
    if (changed.value && !window.confirm(t('assistant.skill.discard'))) return;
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
    const skill = editing.value;
    if (!skill || !window.confirm(t('assistant.skill.deleteConfirm', { name: skill.name }))) return;
    busy.value = true;
    error.value = await props.store.remove(skill._id);
    busy.value = false;
    if (!error.value) dialog.value?.close();
}

defineExpose({ open, editor });
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-lg dialog-scrollable skill-dialog" aria-labelledby="skill-dialog-title" @cancel.prevent="close" @close="isOpen = false">
        <div class="dialog-header">
            <h2 id="skill-dialog-title" class="dialog-title h5">
                <span v-if="draft.icon" class="me-2" aria-hidden="true">{{ draft.icon }}</span>{{ editing ? t('assistant.skill.editTitle', { name: editing.name }) : t('assistant.skill.newTitle') }}
            </h2>
            <button type="button" class="btn-close" :aria-label="t('assistant.skill.close')" @click="close"></button>
        </div>

        <form class="dialog-body d-grid gap-3" @submit.prevent="save">
            <div v-if="outdated" class="alert theme-warning d-flex flex-wrap align-items-center gap-2 mb-0" role="alert">
                <span class="me-auto">{{ t('assistant.skill.outdated') }}</span>
                <button type="button" class="btn-outline theme-secondary btn-sm" @click="loadSaved">
                    {{ t('assistant.skill.loadSaved') }}
                </button>
            </div>
            <div v-else-if="notice" class="alert theme-info mb-0" role="status">{{ notice }}</div>
            <div class="d-flex gap-3">
                <div class="icon-field">
                    <label class="form-label text-sm" for="skill-icon">{{ t('assistant.skill.icon') }}</label>
                    <input id="skill-icon" v-model="draft.icon" class="form-control text-center" maxlength="16" placeholder="🛒" />
                </div>
                <div class="flex-grow-1 min-w-0">
                    <label class="form-label text-sm" for="skill-name">{{ t('assistant.skill.name') }}</label>
                    <input id="skill-name" v-model="draft.name" class="form-control" maxlength="60" required />
                </div>
            </div>
            <div>
                <label class="form-label text-sm" for="skill-description">{{ t('assistant.skill.description') }}</label>
                <input id="skill-description" v-model="draft.description" class="form-control" maxlength="300" :placeholder="t('assistant.skill.descriptionPlaceholder')" />
                <div class="form-text text-xs">{{ t('assistant.skill.descriptionHint') }}</div>
            </div>
            <div>
                <label class="form-label text-sm" for="skill-instructions">{{ t('assistant.skill.instructions') }}</label>
                <textarea
                    id="skill-instructions"
                    v-model="draft.instructions"
                    class="form-control font-monospace text-sm"
                    rows="10"
                    :maxlength="SKILL_TEXT_MAX"
                    :placeholder="t('assistant.skill.instructionsPlaceholder')"
                ></textarea>
                <div class="form-text text-xs">
                    {{ t('assistant.skill.instructionsHint') }} {{ t('assistant.skill.templateHint') }}
                    <pre class="template-example font-monospace rounded-2 border p-2 mt-1 mb-0">{{ t('assistant.skill.templateExample') }}</pre>
                </div>
            </div>

            <fieldset>
                <legend class="form-label text-sm">{{ t('assistant.skill.tools') }}</legend>
                <ToolPicker :key="openCount" v-model="draft.tools" :tools="tools" :hint-none="t('assistant.skill.toolsNone')" :hint-some="t('assistant.skill.toolsHint')" />
            </fieldset>

            <div>
                <label class="d-flex align-items-center gap-2">
                    <span class="switch"><input v-model="draft.alwaysLoad" type="checkbox" role="switch" /></span>{{ t('assistant.skill.alwaysLoad') }}
                </label>
                <div class="form-text text-xs">{{ t('assistant.skill.alwaysLoadHint') }}</div>
            </div>
            <!-- Enter in a field saves. -->
            <button type="submit" class="visually-hidden" tabindex="-1" :disabled="!canSave">{{ t('assistant.skill.save') }}</button>
        </form>

        <div class="dialog-footer flex-wrap">
            <button v-if="editing" type="button" class="btn-outline theme-danger" :disabled="busy" @click="remove">
                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('assistant.skill.delete') }}
            </button>
            <span class="me-auto text-sm fg-danger" role="status">{{ error }}</span>
            <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('assistant.skill.cancel') }}</button>
            <button type="button" class="btn-solid theme-primary" :disabled="!canSave" @click="save">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('assistant.skill.save') }}
            </button>
        </div>
    </dialog>
</template>

<style scoped>
.icon-field {
    width: 5rem;
}

/* The template example under the instructions: a fenced block, as typed. */
.template-example {
    white-space: pre-wrap;
}

/* At the top of the screen, as the other dialogs. */
.skill-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
