<script setup lang="ts">
import { onMounted, reactive } from 'vue';
import { TOOL_EFFECTS, type Agent, type Skill, type ToolEffect, type ToolEffects, type ToolListView, type ToolProviderView, type ToolView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { EFFECT_HINT, EFFECT_LABEL, effectAllowed } from './common/tools.ts';

/**
 * Assistant → Tools (docs/tools.md, The Tools screen): the effects' switches, then every provider (built in or a plugin)
 * with its tools: what each does, who has it, and its On/Off switch. A plugin tool's effect can be changed. Reload finds
 * the plugins again; Plugin settings opens the configuration at `tools.mcp`.
 */
const state = reactive({
    view: null as ToolListView | null,
    /** Who has each tool: the agents that list it, and the skills that need it. */
    agents: [] as Agent[],
    skills: [] as Skill[],
    loading: false,
    error: '',
    /** A change waiting for its answer: the buttons are off meanwhile. */
    busy: false,
    reloading: false,
    reloaded: false
});

const EFFECT_THEME: Record<ToolEffect, string> = { read: 'theme-secondary', write: 'theme-warning', destructive: 'theme-danger' };
const SWITCHES: (keyof ToolEffects)[] = [...TOOL_EFFECTS, 'external'];

async function load(): Promise<void> {
    state.loading = true;
    try {
        const [view, agents, skills] = await Promise.all([api.tool.list(), api.agent.list(), api.skill.list()]);
        state.view = view;
        state.agents = agents.agents;
        state.skills = skills.skills;
        state.error = '';
    } catch (error) {
        state.error = errorMessage(error);
    } finally {
        state.loading = false;
    }
}

onMounted(load);

/** Runs a change, then reads the list again (a change can move what is offered). */
async function change(action: () => Promise<unknown>): Promise<void> {
    state.busy = true;
    state.reloaded = false;
    try {
        await action();
        state.view = await api.tool.list();
        state.error = '';
    } catch (error) {
        state.error = errorMessage(error);
    } finally {
        state.busy = false;
    }
}

const setEnabled = (tool: ToolView, enabled: boolean) => change(() => api.tool.update(tool.name, { enabled }));
const setAll = (provider: ToolProviderView, enabled: boolean) =>
    change(() => Promise.all(provider.tools.filter((tool) => tool.enabled !== enabled).map((tool) => api.tool.update(tool.name, { enabled }))));
const setEffect = (name: keyof ToolEffects, on: boolean) => change(() => api.tool.setEffects({ [name]: on }));
const setNature = (tool: ToolView, nature: { effect?: ToolEffect | null; external?: boolean | null }) => change(() => api.tool.update(tool.name, nature));

async function reload(): Promise<void> {
    state.reloading = true;
    state.reloaded = false;
    try {
        const { issues } = await api.tool.reload();
        await load();
        if (state.view) state.view.issues = issues;
        state.reloaded = issues.length === 0;
    } catch (error) {
        state.error = errorMessage(error);
    } finally {
        state.reloading = false;
    }
}

function changed(tool: ToolView): boolean {
    return tool.effect !== tool.declared.effect || tool.external !== tool.declared.external;
}

function blocked(tool: ToolView): boolean {
    return tool.enabled && !!state.view && !effectAllowed(tool, state.view.effects);
}

function agentsWith(tool: ToolView): Agent[] {
    return state.agents.filter((agent) => agent.tools?.includes(tool.name));
}

function skillsNeeding(tool: ToolView): Skill[] {
    return state.skills.filter((skill) => skill.tools.includes(tool.name));
}
</script>

<template>
    <PageHeader :title="t('menu.item.tool')" :icon="ICONS.tool">
        <RouterLink :to="{ name: 'system-config', query: { focus: 'tools.mcp' } }" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('assistant.tool.settingsTitle')">
            <i class="fa-solid fa-gear me-1" aria-hidden="true"></i>{{ t('assistant.tool.settings') }}
        </RouterLink>
        <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="state.reloading" :title="t('assistant.tool.reloadTitle')" @click="reload">
            <i class="fa-solid fa-rotate me-1" :class="{ 'fa-spin': state.reloading }" aria-hidden="true"></i>{{ t('assistant.tool.reload') }}
        </button>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('assistant.tool.intro') }}</p>
    <div v-if="state.error" class="alert theme-danger" role="alert">{{ state.error }}</div>
    <div v-if="state.reloaded" class="alert theme-success" role="status">{{ t('assistant.tool.reloaded') }}</div>
    <div v-if="state.view?.issues.length" class="alert theme-danger" role="alert">
        <div class="fw-semibold">{{ t('assistant.tool.issues') }}</div>
        <ul class="mb-0">
            <li v-for="(issue, index) in state.view.issues" :key="index">
                <span v-if="issue.path" class="font-monospace">{{ issue.path }}</span><span v-if="issue.path">: </span>{{ issue.message }}
            </li>
        </ul>
    </div>
    <p v-if="state.loading && !state.view" class="fg-2">{{ t('assistant.tool.loading') }}</p>

    <template v-if="state.view">
        <section class="card mb-3" aria-labelledby="tool-effects">
            <div class="card-body d-flex flex-wrap align-items-center gap-3">
                <h2 id="tool-effects" class="h6 mb-0">{{ t('assistant.tool.effects') }}</h2>
                <div v-for="name in SWITCHES" :key="name" class="d-flex align-items-center gap-2" :title="t(EFFECT_HINT[name])">
                    <span class="switch">
                        <input
                            :id="`effect-${name}`"
                            type="checkbox"
                            role="switch"
                            :checked="state.view.effects[name]"
                            :disabled="state.busy"
                            @change="setEffect(name, ($event.target as HTMLInputElement).checked)"
                        />
                    </span>
                    <label :for="`effect-${name}`">{{ t(EFFECT_LABEL[name]) }}</label>
                </div>
                <span class="form-text text-xs w-100 mt-0">{{ t('assistant.tool.effectsHint') }}</span>
            </div>
        </section>

        <div class="d-grid gap-3">
            <section v-for="provider in state.view.providers" :key="provider.id" class="card" :aria-labelledby="`provider-${provider.id}`">
                <div class="card-header flex-row align-items-center gap-2 flex-wrap">
                    <span class="provider-icon" aria-hidden="true">{{ provider.icon || '•' }}</span>
                    <h2 :id="`provider-${provider.id}`" class="h6 mb-0">{{ provider.name }}</h2>
                    <span class="badge theme-secondary">{{ provider.source === 'builtin' ? t('assistant.tool.builtin') : t('assistant.tool.plugin') }}</span>
                    <span v-if="provider.from" class="text-xs fg-2 font-monospace">{{ t('assistant.tool.from', { from: provider.from }) }}</span>
                    <span v-if="provider.status === 'starting'" class="badge theme-info"
                        ><span class="spinner-border spinner-sm me-1" aria-hidden="true"></span>{{ t('assistant.tool.starting') }}</span
                    >
                    <span v-else-if="provider.status === 'failed'" class="badge theme-danger">{{ t('assistant.tool.notRunning') }}</span>
                    <span class="me-auto"></span>
                    <template v-if="provider.tools.length > 1">
                        <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="state.busy" @click="setAll(provider, true)">{{ t('assistant.tool.allOn') }}</button>
                        <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="state.busy" @click="setAll(provider, false)">{{ t('assistant.tool.allOff') }}</button>
                    </template>
                </div>
                <div class="card-body">
                    <p class="mb-2 text-sm">{{ provider.description }}</p>
                    <div v-if="provider.error" class="alert theme-danger text-sm font-monospace text-break mb-2" role="alert">{{ provider.error }}</div>
                    <p v-if="provider.tools.length === 0" class="text-sm fg-2 mb-0">{{ t('assistant.tool.noTools') }}</p>
                    <ul v-else class="list-group list-group-flush">
                        <li v-for="tool in provider.tools" :key="tool.name" class="list-group-item d-flex align-items-start gap-3 px-0" :class="{ 'tool-off': !tool.enabled }">
                            <div class="flex-grow-1 min-w-0 d-grid gap-1">
                                <div class="d-flex flex-wrap align-items-center gap-2">
                                    <span class="font-monospace fw-semibold">{{ tool.tool }}</span>
                                    <span class="badge" :class="EFFECT_THEME[tool.effect]" :title="t(EFFECT_HINT[tool.effect])">{{ t(EFFECT_LABEL[tool.effect]) }}</span>
                                    <span v-if="tool.external" class="badge theme-info" :title="t(EFFECT_HINT.external)">{{ t(EFFECT_LABEL.external) }}</span>
                                    <span v-if="changed(tool)" class="text-xs fg-2">({{ t('assistant.tool.changed') }})</span>
                                </div>
                                <div class="text-sm fg-2">{{ tool.description }}</div>
                                <div v-if="blocked(tool)" class="text-xs fg-warning"><i class="fa-solid fa-ban me-1" aria-hidden="true"></i>{{ t('assistant.tool.blocked') }}</div>
                                <div class="text-xs fg-2 d-flex flex-wrap align-items-center gap-1">
                                    <span>{{ t('assistant.tool.usedBy') }}:</span>
                                    <span v-for="agent in agentsWith(tool)" :key="`a${agent._id}`" class="used-by" :title="agent.name">{{ agent.icon || '•' }} {{ agent.name }}</span>
                                    <span v-for="skill in skillsNeeding(tool)" :key="`s${skill._id}`" class="used-by" :title="skill.name">
                                        <i :class="ICONS.skill" class="me-1" aria-hidden="true"></i>{{ skill.icon }} {{ skill.name }}
                                    </span>
                                    <span v-if="agentsWith(tool).length === 0 && skillsNeeding(tool).length === 0">{{ t('assistant.tool.unused') }}</span>
                                </div>
                                <details v-if="provider.source === 'plugin'" class="text-xs">
                                    <summary class="fg-2">{{ t('assistant.tool.changeEffect') }}</summary>
                                    <p class="fg-2 my-1">
                                        {{
                                            t('assistant.tool.changeEffectHint', {
                                                effect: t(EFFECT_LABEL[tool.declared.effect]),
                                                external: tool.declared.external ? t('assistant.tool.externalFlag') : ''
                                            })
                                        }}
                                    </p>
                                    <div class="d-flex flex-wrap align-items-center gap-2">
                                        <select
                                            class="form-control form-control-sm w-auto"
                                            :value="tool.effect"
                                            :disabled="state.busy"
                                            :aria-label="t('assistant.tool.changeEffect')"
                                            @change="setNature(tool, { effect: ($event.target as HTMLSelectElement).value as ToolEffect })"
                                        >
                                            <option v-for="effect in TOOL_EFFECTS" :key="effect" :value="effect">{{ t(EFFECT_LABEL[effect]) }}</option>
                                        </select>
                                        <label class="d-flex align-items-center gap-1">
                                            <input
                                                type="checkbox"
                                                class="check"
                                                :checked="tool.external"
                                                :disabled="state.busy"
                                                @change="setNature(tool, { external: ($event.target as HTMLInputElement).checked })"
                                            />
                                            {{ t(EFFECT_LABEL.external) }}
                                        </label>
                                        <button
                                            v-if="changed(tool)"
                                            type="button"
                                            class="btn-outline theme-secondary btn-sm"
                                            :disabled="state.busy"
                                            @click="setNature(tool, { effect: null, external: null })"
                                        >
                                            {{ t('assistant.tool.reset') }}
                                        </button>
                                    </div>
                                </details>
                            </div>
                            <div class="d-flex align-items-center gap-2 pt-1" :title="tool.enabled ? t('assistant.tool.onHint') : t('assistant.tool.offHint')">
                                <span class="switch">
                                    <input
                                        :id="`tool-${tool.name}`"
                                        type="checkbox"
                                        role="switch"
                                        :checked="tool.enabled"
                                        :disabled="state.busy"
                                        @change="setEnabled(tool, ($event.target as HTMLInputElement).checked)"
                                    />
                                </span>
                                <label :for="`tool-${tool.name}`" class="text-sm">{{ tool.enabled ? t('assistant.tool.on') : t('assistant.tool.off') }}</label>
                            </div>
                        </li>
                    </ul>
                </div>
            </section>
        </div>
        <p class="form-text text-xs mt-3">{{ t('assistant.tool.pluginsHint') }}</p>
    </template>
</template>

<style scoped>
.provider-icon {
    font-size: 1.25rem;
}

.tool-off .flex-grow-1 {
    opacity: 0.6;
}

.used-by {
    padding: 0 0.4rem;
    border-radius: 1rem;
    background: var(--bs-bg-2);
}

summary {
    cursor: pointer;
}
</style>
