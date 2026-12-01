<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import type { Agent } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { agentDraft, type AgentDraft, type AgentStore } from './common/agent.ts';
import type { ModelGroup } from './common/conversation.ts';
import { modelName } from './common/conversation-format.ts';

/**
 * Adds or edits an agent (docs/agents.md): its icon, name, description, model and prompt. Delete is here too, except for
 * the built-in agent and the default one.
 */
const props = defineProps<{ store: AgentStore; models: ModelGroup[]; defaultModel: string | null }>();

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
/** The agent being edited; null: a new one. */
const editing = ref<Agent | null>(null);
const draft = ref<AgentDraft>(agentDraft());
const baseline = ref('');
const error = ref('');
const busy = ref(false);

const changed = computed(() => JSON.stringify(draft.value) !== baseline.value);
const canSave = computed(() => draft.value.name.trim() !== '' && changed.value && !busy.value);
const canDelete = computed(() => editing.value !== null && !editing.value.builtIn && !editing.value.isDefault);
/** The agent's model, when no engine lists it now: still offered, so it isn't lost. */
const unlisted = computed(() => draft.value.model !== '' && !props.models.some((group) => group.models.some((model) => model.ref === draft.value.model)));

/** Opens the dialog on an agent, or on a new one. */
function open(agent: Agent | null): void {
    editing.value = agent;
    draft.value = agentDraft(agent);
    baseline.value = JSON.stringify(draft.value);
    error.value = '';
    dialog.value?.showModal();
}

function close(): void {
    if (changed.value && !window.confirm(t('assistant.agent.discard'))) return;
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
    const agent = editing.value;
    if (!agent || !window.confirm(t('assistant.agent.deleteConfirm', { name: agent.name }))) return;
    busy.value = true;
    error.value = await props.store.remove(agent._id);
    busy.value = false;
    if (!error.value) dialog.value?.close();
}

defineExpose({ open });
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-lg dialog-scrollable agent-dialog" aria-labelledby="agent-dialog-title" @cancel.prevent="close">
        <div class="dialog-header">
            <h2 id="agent-dialog-title" class="dialog-title h5">
                <span v-if="draft.icon" class="me-2" aria-hidden="true">{{ draft.icon }}</span>{{ editing ? t('assistant.agent.editTitle', { name: editing.name }) : t('assistant.agent.newTitle') }}
            </h2>
            <button type="button" class="btn-close" :aria-label="t('assistant.agent.close')" @click="close"></button>
        </div>

        <form class="dialog-body d-grid gap-3" @submit.prevent="save">
            <div class="d-flex gap-3">
                <div class="icon-field">
                    <label class="form-label text-sm" for="agent-icon">{{ t('assistant.agent.icon') }}</label>
                    <input id="agent-icon" v-model="draft.icon" class="form-control text-center" maxlength="16" placeholder="🤖" />
                </div>
                <div class="flex-grow-1 min-w-0">
                    <label class="form-label text-sm" for="agent-name">{{ t('assistant.agent.name') }}</label>
                    <input id="agent-name" v-model="draft.name" class="form-control" maxlength="60" required />
                </div>
            </div>
            <div>
                <label class="form-label text-sm" for="agent-description">{{ t('assistant.agent.description') }}</label>
                <input id="agent-description" v-model="draft.description" class="form-control" maxlength="200" :placeholder="t('assistant.agent.descriptionPlaceholder')" />
            </div>
            <div>
                <label class="form-label text-sm" for="agent-model">{{ t('assistant.agent.model') }}</label>
                <select id="agent-model" v-model="draft.model" class="form-control">
                    <option value="">{{ defaultModel ? t('assistant.agent.modelDefaultNamed', { name: modelName(defaultModel) }) : t('assistant.agent.modelDefault') }}</option>
                    <option v-if="unlisted" :value="draft.model">{{ t('assistant.conversation.modelUnlisted', { name: modelName(draft.model) }) }}</option>
                    <optgroup v-for="group in models" :key="group.engine" :label="group.name">
                        <option v-for="model in group.models" :key="model.ref" :value="model.ref">{{ model.name }}</option>
                    </optgroup>
                </select>
                <div class="form-text text-xs">{{ t('assistant.agent.modelHint') }}</div>
            </div>
            <div>
                <label class="form-label text-sm" for="agent-prompt">{{ t('assistant.agent.prompt') }}</label>
                <textarea
                    id="agent-prompt"
                    v-model="draft.prompt"
                    class="form-control font-monospace text-sm"
                    rows="12"
                    maxlength="20000"
                    :placeholder="t('assistant.agent.promptPlaceholder')"
                ></textarea>
                <div class="form-text text-xs">{{ t('assistant.agent.promptHint') }}</div>
            </div>
            <!-- Enter in a field saves. -->
            <button type="submit" class="visually-hidden" tabindex="-1" :disabled="!canSave">{{ t('assistant.agent.save') }}</button>
        </form>

        <div class="dialog-footer flex-wrap">
            <button v-if="canDelete" type="button" class="btn-outline theme-danger" :disabled="busy" @click="remove">
                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('assistant.agent.delete') }}
            </button>
            <span class="me-auto text-sm fg-danger" role="status">{{ error }}</span>
            <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('assistant.agent.cancel') }}</button>
            <button type="button" class="btn-solid theme-primary" :disabled="!canSave" @click="save">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('assistant.agent.save') }}
            </button>
        </div>
    </dialog>
</template>

<style scoped>
.icon-field {
    width: 5rem;
}

/* At the top of the screen, as the other dialogs. */
.agent-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
