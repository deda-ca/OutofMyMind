<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue';
import type { Agent, Skill, ToolListView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import AgentDialog from './AgentDialog.vue';
import { createAgentStore } from './common/agent.ts';
import { disabledEngines, modelGroups, type ModelGroup } from './common/conversation.ts';
import { modelName } from './common/conversation-format.ts';

/**
 * Assistant → Agents (docs/agents.md): the instructions every agent shares, then the agents, each with its icon, name,
 * description and model. New and Edit open the agent dialog.
 */
const store = createAgentStore(api.agent);
const state = store.state;
const dialog = useTemplateRef<InstanceType<typeof AgentDialog>>('dialog');

// The chat models, for the dialog's model list; and the tools and skills, for its choices.
const models = ref<ModelGroup[]>([]);
const defaultModel = ref<string | null>(null);
/** The engines turned off: an agent's model on one is marked in the dialog. */
const offEngines = ref<string[]>([]);
const tools = ref<ToolListView | null>(null);
const skills = ref<Skill[]>([]);

onMounted(async () => {
    await store.load();
    shared.value = state.sharedPrompt;
    try {
        const [view, toolView, skillList] = await Promise.all([api.engine.list(), api.tool.list(), api.skill.list()]);
        models.value = modelGroups(view);
        offEngines.value = disabledEngines(view);
        defaultModel.value = view.defaultModel;
        tools.value = toolView;
        skills.value = skillList.skills;
    } catch (error) {
        state.error = errorMessage(error);
    }
});

/** An agent's tools, as a count. */
function toolsLabel(agent: Agent): string {
    const count = agent.tools?.length ?? 0;
    if (count === 0) return t('assistant.agent.toolsEmpty');
    return count === 1 ? t('assistant.agent.oneTool') : t('assistant.agent.toolsCount', { count });
}

/** An agent's skills, in a word or two. */
function skillsLabel(agent: Agent): string {
    const names = agent.skills.map((id) => skills.value.find((skill) => skill._id === id)?.name).filter((name) => name !== undefined);
    return names.length <= 3 ? names.join(', ') : t('assistant.agent.skillsCount', { count: names.length });
}

// The shared instructions: edited here, saved with their own button.
const shared = ref('');
const sharedSaving = ref(false);
const sharedMessage = ref<{ ok: boolean; text: string } | null>(null);
const sharedChanged = computed(() => shared.value !== state.sharedPrompt);
watch(shared, () => (sharedMessage.value = null));

async function saveShared(): Promise<void> {
    sharedSaving.value = true;
    const error = await store.saveSharedPrompt(shared.value);
    sharedSaving.value = false;
    sharedMessage.value = error ? { ok: false, text: error } : { ok: true, text: t('assistant.agent.sharedSaved') };
}

function edit(agent: Agent | null): void {
    dialog.value?.open(agent);
}
</script>

<template>
    <PageHeader :title="t('menu.item.agent')" :icon="ICONS.agent">
        <button type="button" class="btn-solid theme-primary btn-sm text-nowrap" @click="edit(null)"><i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('assistant.agent.new') }}</button>
    </PageHeader>

    <div v-if="state.error" class="alert theme-danger" role="alert">{{ state.error }}</div>

    <section class="card mb-3" aria-labelledby="agent-shared">
        <div class="card-header flex-row align-items-center gap-2">
            <h2 id="agent-shared" class="h6 mb-0 me-auto"><i class="fa-solid fa-scroll me-2" aria-hidden="true"></i>{{ t('assistant.agent.shared') }}</h2>
            <span v-if="sharedMessage" class="text-sm" :class="sharedMessage.ok ? 'fg-success' : 'fg-danger'" role="status">{{ sharedMessage.text }}</span>
            <button type="button" class="btn-solid theme-primary btn-sm" :disabled="!sharedChanged || sharedSaving" @click="saveShared">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('assistant.agent.save') }}
            </button>
        </div>
        <div class="card-body">
            <label for="agent-shared-text" class="visually-hidden">{{ t('assistant.agent.shared') }}</label>
            <textarea id="agent-shared-text" v-model="shared" class="form-control font-monospace text-sm" rows="7" maxlength="20000"></textarea>
            <div class="form-text text-xs">{{ t('assistant.agent.sharedHint') }} {{ t('assistant.agent.promptHint') }}</div>
        </div>
    </section>

    <p v-if="state.loading && state.agents.length === 0" class="fg-2">{{ t('assistant.agent.loading') }}</p>
    <ul class="list-group" :aria-label="t('menu.item.agent')">
        <li v-for="agent in state.agents" :key="agent._id" class="list-group-item d-flex align-items-center gap-3">
            <span class="agent-icon" aria-hidden="true">{{ agent.icon || '•' }}</span>
            <div class="flex-grow-1 min-w-0">
                <div class="d-flex flex-wrap align-items-center gap-2">
                    <span class="fw-semibold">{{ agent.name }}</span>
                    <span v-if="agent.isDefault" class="badge theme-primary">{{ t('assistant.agent.default') }}</span>
                    <span v-if="agent.builtIn" class="badge theme-secondary">{{ t('assistant.agent.builtIn') }}</span>
                    <span v-if="agent.model" class="text-xs fg-2" :title="agent.model"><i class="fa-solid fa-microchip me-1" aria-hidden="true"></i>{{ modelName(agent.model) }}</span>
                    <span class="text-xs fg-2" :title="t('assistant.agent.tools')"><i :class="ICONS.tool" class="me-1" aria-hidden="true"></i>{{ toolsLabel(agent) }}</span>
                    <span v-if="skillsLabel(agent)" class="text-xs fg-2" :title="t('assistant.agent.skills')"
                        ><i :class="ICONS.skill" class="me-1" aria-hidden="true"></i>{{ skillsLabel(agent) }}</span
                    >
                </div>
                <div v-if="agent.description" class="text-sm fg-2 text-truncate">{{ agent.description }}</div>
            </div>
            <button v-if="!agent.isDefault" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('assistant.agent.makeDefaultTitle')" @click="store.setDefault(agent._id)">
                {{ t('assistant.agent.makeDefault') }}
            </button>
            <button type="button" class="btn-outline theme-secondary btn-sm" @click="edit(agent)"><i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('assistant.agent.edit') }}</button>
        </li>
    </ul>

    <AgentDialog ref="dialog" :store="store" :models="models" :disabled-engines="offEngines" :default-model="defaultModel" :tools="tools" :skills="skills" />
</template>

<style scoped>
.agent-icon {
    width: 2rem;
    font-size: 1.5rem;
    text-align: center;
    flex-shrink: 0;
}
</style>
