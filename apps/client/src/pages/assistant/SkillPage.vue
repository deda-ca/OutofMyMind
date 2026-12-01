<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue';
import type { Agent, Skill, ToolListView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import SkillDialog from './SkillDialog.vue';
import { createSkillStore } from './common/skill.ts';
import { findTool } from './common/tools.ts';

/**
 * Assistant → Skills (docs/skills.md, Client): a card per skill, with what it is for, the tools it needs and the agents
 * that have it. New and Edit open the skill dialog.
 */
const store = createSkillStore(api.skill);
const state = store.state;
const dialog = useTemplateRef<InstanceType<typeof SkillDialog>>('dialog');

// The tools, for the dialog's choice and to mark a tool that is gone; the agents, to say who has each skill.
const tools = ref<ToolListView | null>(null);
const agents = ref<Agent[]>([]);

onMounted(async () => {
    await store.load();
    try {
        const [toolView, agentView] = await Promise.all([api.tool.list(), api.agent.list()]);
        tools.value = toolView;
        agents.value = agentView.agents;
    } catch (error) {
        state.error = errorMessage(error);
    }
});

function agentsWith(skill: Skill): string {
    const names = agents.value.filter((agent) => agent.skills.includes(skill._id)).map((agent) => `${agent.icon ? `${agent.icon} ` : ''}${agent.name}`);
    return names.length ? t('assistant.skill.agents', { names: names.join(', ') }) : t('assistant.skill.noAgents');
}

function edit(skill: Skill | null): void {
    dialog.value?.open(skill);
}
</script>

<template>
    <PageHeader :title="t('menu.item.skill')" :icon="ICONS.skill">
        <button type="button" class="btn-solid theme-primary btn-sm text-nowrap" @click="edit(null)"><i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('assistant.skill.new') }}</button>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('assistant.skill.intro') }}</p>
    <div v-if="state.error" class="alert theme-danger" role="alert">{{ state.error }}</div>
    <p v-if="state.loading && state.skills.length === 0" class="fg-2">{{ t('assistant.skill.loading') }}</p>
    <p v-else-if="state.skills.length === 0" class="fg-2">{{ t('assistant.skill.empty') }}</p>

    <ul class="list-group" :aria-label="t('menu.item.skill')">
        <li v-for="skill in state.skills" :key="skill._id" class="list-group-item d-flex align-items-start gap-3">
            <span class="skill-icon" aria-hidden="true">{{ skill.icon || '•' }}</span>
            <div class="flex-grow-1 min-w-0 d-grid gap-1">
                <div class="d-flex flex-wrap align-items-center gap-2">
                    <span class="fw-semibold">{{ skill.name }}</span>
                    <span v-if="skill.alwaysLoad" class="badge theme-secondary">{{ t('assistant.skill.alwaysLoaded') }}</span>
                </div>
                <div v-if="skill.description" class="text-sm fg-2">{{ skill.description }}</div>
                <div v-if="skill.tools.length" class="d-flex flex-wrap gap-1">
                    <span v-for="name in skill.tools" :key="name" class="tool-chip font-monospace text-xs" :class="{ 'tool-gone': tools && !findTool(tools, name) }">
                        <span v-if="findTool(tools, name)?.provider.icon" aria-hidden="true">{{ findTool(tools, name)?.provider.icon }} </span>{{ name }}
                        <span v-if="tools && !findTool(tools, name)">({{ t('assistant.skill.toolGone') }})</span>
                    </span>
                </div>
                <div class="text-xs fg-2">{{ agentsWith(skill) }}</div>
            </div>
            <button type="button" class="btn-outline theme-secondary btn-sm" @click="edit(skill)"><i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('assistant.skill.edit') }}</button>
        </li>
    </ul>

    <SkillDialog ref="dialog" :store="store" :tools="tools" />
</template>

<style scoped>
.skill-icon {
    font-size: 1.5rem;
    width: 2rem;
    text-align: center;
}

.tool-chip {
    padding: 0.05rem 0.45rem;
    border-radius: 1rem;
    background: var(--bs-bg-2);
}

.tool-gone {
    text-decoration: line-through;
    opacity: 0.7;
}
</style>
