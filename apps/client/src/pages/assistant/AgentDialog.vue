<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import type { Agent, Id, Skill, ToolListView } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { agentDraft, type AgentDraft, type AgentStore } from './common/agent.ts';
import type { ModelGroup } from './common/conversation.ts';
import { modelName } from './common/conversation-format.ts';
import { EFFECT_LABEL, effectAllowed, goneTools, missingTools, shortcutTools } from './common/tools.ts';
import { EFFORTS, effortKey } from './common/tuning.ts';
import { TEMPERATURE_MAX, TEMPERATURE_MIN } from '@jarvis/api';

/**
 * Adds or edits an agent (docs/agents.md): its icon, name, description, model, tools, skills and prompt. Delete is here
 * too, except for the built-in agent and the default one.
 */
const props = defineProps<{ store: AgentStore; models: ModelGroup[]; defaultModel: string | null; tools: ToolListView | null; skills: Skill[] }>();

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

/** The tools the agent lists that no provider has any more: still shown, so saving doesn't drop them unseen. */
const gone = computed(() => goneTools(props.tools, draft.value.tools));

function toggleTool(name: string, on: boolean): void {
    const list = draft.value.tools.filter((item) => item !== name);
    draft.value.tools = on ? [...list, name] : list;
}

/** The shortcuts: every read tool, every tool, or none (tools that are gone are kept until unticked). */
function setTools(which: 'read' | 'all' | 'none'): void {
    draft.value.tools = [...(which === 'none' ? [] : shortcutTools(props.tools, which)), ...gone.value];
}

function toggleSkill(id: Id, on: boolean): void {
    const list = draft.value.skills.filter((item) => item !== id);
    draft.value.skills = on ? [...list, id] : list;
}

/** Why a tool won't be offered even when the agent has it, or ''. */
function toolNote(tool: { enabled: boolean; effect: 'read' | 'write' | 'destructive'; external: boolean }): string {
    if (!tool.enabled) return t('assistant.agent.toolOff');
    if (props.tools && !effectAllowed(tool, props.tools.effects)) return t('assistant.agent.toolBlocked');
    return '';
}

/** The tools a skill needs that this agent doesn't have, as a warning, or ''. */
function skillWarning(skill: Skill): string {
    const missing = missingTools(skill.tools, draft.value.tools);
    return missing.length ? t('assistant.agent.skillMissing', { tools: missing.join(', ') }) : '';
}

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
                <div class="d-flex flex-wrap gap-3">
                    <div class="tuning-field">
                        <label class="form-label text-sm" for="agent-effort">{{ t('assistant.tuning.effortLabel') }}</label>
                        <select id="agent-effort" v-model="draft.effort" class="form-control">
                            <option value="">{{ t('assistant.tuning.modelDefault') }}</option>
                            <option v-for="level in EFFORTS" :key="level" :value="level">{{ t(effortKey(level)) }}</option>
                        </select>
                    </div>
                    <div class="tuning-field">
                        <label class="form-label text-sm" for="agent-temperature">{{ t('assistant.tuning.temperatureLabel') }}</label>
                        <input
                            id="agent-temperature"
                            v-model="draft.temperature"
                            type="number"
                            class="form-control"
                            :min="TEMPERATURE_MIN"
                            :max="TEMPERATURE_MAX"
                            step="0.05"
                            :placeholder="t('assistant.tuning.temperaturePlaceholder')"
                        />
                    </div>
                </div>
                <div class="form-text text-xs">{{ t('assistant.tuning.agentHint') }}</div>
            </div>
            <fieldset>
                <legend class="form-label text-sm">{{ t('assistant.agent.tools') }}</legend>
                <div class="d-flex flex-wrap gap-2 mb-2">
                    <button type="button" class="btn-outline theme-secondary btn-sm" @click="setTools('read')">{{ t('assistant.agent.toolsAllRead') }}</button>
                    <button type="button" class="btn-outline theme-secondary btn-sm" @click="setTools('all')">{{ t('assistant.agent.toolsAll') }}</button>
                    <button type="button" class="btn-outline theme-secondary btn-sm" @click="setTools('none')">{{ t('assistant.agent.toolsNone') }}</button>
                </div>
                <div v-for="provider in tools?.providers ?? []" :key="provider.id" class="mb-2">
                    <div class="text-xs fg-2 mb-1">
                        <span v-if="provider.icon" aria-hidden="true">{{ provider.icon }} </span>{{ provider.name }}
                    </div>
                    <ul class="list-unstyled d-flex flex-wrap gap-3 mb-0">
                        <li v-for="tool in provider.tools" :key="tool.name">
                            <label class="d-flex align-items-center gap-2" :class="{ 'fg-2': toolNote(tool) }" :title="tool.description">
                                <input type="checkbox" class="check" :checked="draft.tools.includes(tool.name)" @change="toggleTool(tool.name, ($event.target as HTMLInputElement).checked)" />
                                <span class="font-monospace text-sm">{{ tool.tool }}</span>
                                <span class="text-xs fg-2"
                                    >{{ t(EFFECT_LABEL[tool.effect]) }}<template v-if="tool.external">, {{ t(EFFECT_LABEL.external) }}</template></span
                                >
                                <span v-if="toolNote(tool)" class="text-xs">({{ toolNote(tool) }})</span>
                            </label>
                        </li>
                    </ul>
                </div>
                <ul v-if="gone.length" class="list-unstyled d-flex flex-wrap gap-3 mb-1">
                    <li v-for="name in gone" :key="name">
                        <label class="d-flex align-items-center gap-2 fg-2">
                            <input type="checkbox" class="check" checked @change="toggleTool(name, false)" />{{ t('assistant.agent.toolGone', { name }) }}
                        </label>
                    </li>
                </ul>
                <div class="form-text text-xs">{{ draft.tools.length === 0 ? t('assistant.agent.toolsEmpty') : t('assistant.agent.toolsHint') }}</div>
            </fieldset>
            <fieldset>
                <legend class="form-label text-sm">{{ t('assistant.agent.skills') }}</legend>
                <ul v-if="skills.length" class="list-unstyled d-grid gap-2 mb-1">
                    <li v-for="skill in skills" :key="skill._id">
                        <label class="d-flex align-items-center gap-2" :title="skill.description">
                            <input type="checkbox" class="check" :checked="draft.skills.includes(skill._id)" @change="toggleSkill(skill._id, ($event.target as HTMLInputElement).checked)" />
                            <span v-if="skill.icon" aria-hidden="true">{{ skill.icon }}</span>{{ skill.name }}
                        </label>
                        <div v-if="draft.skills.includes(skill._id) && skillWarning(skill)" class="text-xs fg-warning ms-4">
                            <i class="fa-solid fa-triangle-exclamation me-1" aria-hidden="true"></i>{{ skillWarning(skill) }}
                        </div>
                    </li>
                </ul>
                <div class="form-text text-xs">{{ skills.length === 0 ? t('assistant.agent.skillsEmpty') : t('assistant.agent.skillsHint') }}</div>
            </fieldset>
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
.tuning-field {
    flex: 1 1 12rem;
}

.icon-field {
    width: 5rem;
}

/* At the top of the screen, as the other dialogs. */
.agent-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
