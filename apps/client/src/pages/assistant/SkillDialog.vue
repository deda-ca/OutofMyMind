<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import { SKILL_TEMPLATES_MAX, SKILL_TEXT_MAX, type Skill, type ToolListView } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { skillDraft, type SkillDraft, type SkillStore } from './common/skill.ts';
import { EFFECT_LABEL, goneTools } from './common/tools.ts';

/**
 * Adds or edits a skill (docs/skills.md, Client): its icon, name, when to use it, its instructions and templates, the
 * tools it needs, and whether it is always loaded. Delete is here too.
 */
const props = defineProps<{ store: SkillStore; tools: ToolListView | null }>();

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
/** The skill being edited; null: a new one. */
const editing = ref<Skill | null>(null);
const draft = ref<SkillDraft>(skillDraft());
const baseline = ref('');
const error = ref('');
const busy = ref(false);

const changed = computed(() => JSON.stringify(draft.value) !== baseline.value);
const canSave = computed(() => draft.value.name.trim() !== '' && changed.value && !busy.value);
/** The tools it lists that no provider has any more: still shown, so saving doesn't drop them unseen. */
const gone = computed(() => goneTools(props.tools, draft.value.tools));

function toggleTool(name: string, on: boolean): void {
    const list = draft.value.tools.filter((item) => item !== name);
    draft.value.tools = on ? [...list, name] : list;
}

function addTemplate(): void {
    if (draft.value.templates.length < SKILL_TEMPLATES_MAX) draft.value.templates.push({ name: '', content: '' });
}

/** Opens the dialog on a skill, or on a new one. */
function open(skill: Skill | null): void {
    editing.value = skill;
    draft.value = skillDraft(skill);
    baseline.value = JSON.stringify(draft.value);
    error.value = '';
    dialog.value?.showModal();
}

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

defineExpose({ open });
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-lg dialog-scrollable skill-dialog" aria-labelledby="skill-dialog-title" @cancel.prevent="close">
        <div class="dialog-header">
            <h2 id="skill-dialog-title" class="dialog-title h5">
                <span v-if="draft.icon" class="me-2" aria-hidden="true">{{ draft.icon }}</span>{{ editing ? t('assistant.skill.editTitle', { name: editing.name }) : t('assistant.skill.newTitle') }}
            </h2>
            <button type="button" class="btn-close" :aria-label="t('assistant.skill.close')" @click="close"></button>
        </div>

        <form class="dialog-body d-grid gap-3" @submit.prevent="save">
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
                <div class="form-text text-xs">{{ t('assistant.skill.instructionsHint') }}</div>
            </div>

            <fieldset class="d-grid gap-2">
                <legend class="form-label text-sm mb-0">{{ t('assistant.skill.templates') }}</legend>
                <div class="form-text text-xs mt-0">{{ t('assistant.skill.templatesHint') }}</div>
                <div v-for="(template, index) in draft.templates" :key="index" class="template d-grid gap-2 rounded-2 border p-2">
                    <div class="d-flex align-items-center gap-2">
                        <label class="visually-hidden" :for="`template-name-${index}`">{{ t('assistant.skill.templateName') }}</label>
                        <input
                            :id="`template-name-${index}`"
                            v-model="template.name"
                            class="form-control form-control-sm font-monospace"
                            maxlength="100"
                            :placeholder="t('assistant.skill.templateNamePlaceholder')"
                        />
                        <button
                            type="button"
                            class="btn-outline theme-danger btn-sm"
                            :aria-label="t('assistant.skill.removeTemplate', { name: template.name || index + 1 })"
                            :title="t('assistant.skill.removeTemplate', { name: template.name || index + 1 })"
                            @click="draft.templates.splice(index, 1)"
                        >
                            <i class="fa-solid fa-trash" aria-hidden="true"></i>
                        </button>
                    </div>
                    <label class="visually-hidden" :for="`template-content-${index}`">{{ t('assistant.skill.templateContent') }}</label>
                    <textarea :id="`template-content-${index}`" v-model="template.content" class="form-control font-monospace text-sm" rows="5" :maxlength="SKILL_TEXT_MAX"></textarea>
                </div>
                <div>
                    <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="draft.templates.length >= SKILL_TEMPLATES_MAX" @click="addTemplate">
                        <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('assistant.skill.addTemplate') }}
                    </button>
                </div>
            </fieldset>

            <fieldset>
                <legend class="form-label text-sm">{{ t('assistant.skill.tools') }}</legend>
                <div v-for="provider in tools?.providers ?? []" :key="provider.id" class="mb-2">
                    <div class="text-xs fg-2 mb-1">
                        <span v-if="provider.icon" aria-hidden="true">{{ provider.icon }} </span>{{ provider.name }}
                    </div>
                    <ul class="list-unstyled d-flex flex-wrap gap-3 mb-0">
                        <li v-for="tool in provider.tools" :key="tool.name">
                            <label class="d-flex align-items-center gap-2" :title="tool.description">
                                <input type="checkbox" class="check" :checked="draft.tools.includes(tool.name)" @change="toggleTool(tool.name, ($event.target as HTMLInputElement).checked)" />
                                <span class="font-monospace text-sm">{{ tool.tool }}</span>
                                <span class="text-xs fg-2">{{ t(EFFECT_LABEL[tool.effect]) }}</span>
                            </label>
                        </li>
                    </ul>
                </div>
                <ul v-if="gone.length" class="list-unstyled d-flex flex-wrap gap-3 mb-1">
                    <li v-for="name in gone" :key="name">
                        <label class="d-flex align-items-center gap-2 fg-2">
                            <input type="checkbox" class="check" checked @change="toggleTool(name, false)" /><span class="font-monospace text-sm">{{ name }}</span> ({{
                                t('assistant.skill.toolGone')
                            }})
                        </label>
                    </li>
                </ul>
                <div class="form-text text-xs">{{ draft.tools.length === 0 ? t('assistant.skill.toolsNone') : t('assistant.skill.toolsHint') }}</div>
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

/* At the top of the screen, as the other dialogs. */
.skill-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
