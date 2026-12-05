<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import {
    TOOL_EFFECTS,
    type Agent,
    type Skill,
    type ToolAsk,
    type ToolEffect,
    type ToolEffects,
    type ToolListView,
    type ProviderSecretView,
    type ProviderSettingView,
    type ProviderSource,
    type ToolNotice,
    type ToolProviderView,
    type ToolView
} from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { has, t, type TranslationKey } from '../../i18n/index.ts';
import { whenText } from './common/notification.ts';
import { EFFECT_HINT, EFFECT_LABEL, EFFECT_THEME, effectAllowed } from './common/tools.ts';
import { onScreenEvent } from '../../alerts.ts';

/**
 * Assistant → Tools (docs/tools.md, The Tools screen): the effects' switches, then every provider (built in, a plugin,
 * on or off, or an MCP server) with its tools: what each does, who has it, and its On/Off switch. A plugin's card switch
 * turns the plugin itself on or off. An MCP tool's effect can be changed. Reload finds
 * the MCP servers again; MCP settings opens the configuration at `tools.mcp`.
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

const SWITCHES: (keyof ToolEffects)[] = [...TOOL_EFFECTS, 'external'];

/** A provider's notice (a search API refusing, or its searches this month), in words, with since when in this browser's time. */
function noticeText(notice: ToolNotice): string {
    const values = { ...notice.params, ...(notice.since ? { since: whenText(notice.since) } : {}) };
    return has(notice.key) ? t(notice.key, values) : notice.key;
}

/** What isn't working, shown as warnings; and how it is going, as a line under them. */
const warnings = (provider: ToolProviderView) => provider.notices.filter((notice) => notice.level === 'warning');
const infos = (provider: ToolProviderView) => provider.notices.filter((notice) => notice.level === 'info');

const STORAGE = 'jarvis.assistant.tool.collapsed';

/** The providers shown closed, remembered in this browser. */
function readCollapsed(): Set<string> {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? '[]');
        return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);
    } catch {
        return new Set();
    }
}

const collapsed = ref(readCollapsed());

function persist(): void {
    try {
        localStorage.setItem(STORAGE, JSON.stringify([...collapsed.value]));
    } catch {
        // Not remembered; the page still works.
    }
}

/** What the search box holds: while it holds something, the matching cards are open and show only what matches. */
const search = ref('');
const query = computed(() => search.value.trim().toLowerCase());

/** The groups, in this order, each A–Z by name: where a provider comes from says what it is (a plugin can be off, an MCP server is a program of its own). */
const SOURCES: ProviderSource[] = ['builtin', 'plugin', 'mcp'];
const GROUP_LABEL: Record<ProviderSource, TranslationKey> = { builtin: 'assistant.tool.groupBuiltin', plugin: 'assistant.tool.groupPlugin', mcp: 'assistant.tool.groupMcp' };

/** Whether a text holds the search. */
const matches = (...texts: (string | undefined)[]) => texts.some((text) => text?.toLowerCase().includes(query.value));

/** A provider's tools as shown: all of them, or while searching those that match (all, when the provider's own name or description does). */
function visibleTools(provider: ToolProviderView): ToolView[] {
    if (!query.value || matches(provider.name, provider.description)) return provider.tools;
    return provider.tools.filter((tool) => matches(tool.name, tool.description));
}

/** The providers by group, A–Z by name within each; while searching, only those with something that matches. A group with none isn't shown. */
const groups = computed(() =>
    SOURCES.map((source) => ({
        source,
        providers: (state.view?.providers ?? [])
            .filter((provider) => provider.source === source)
            .filter((provider) => !query.value || matches(provider.name, provider.description) || visibleTools(provider).length > 0)
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    })).filter((group) => group.providers.length > 0)
);

/** A card is closed when the owner closed it, never while searching. */
const isCollapsed = (id: string) => !query.value && collapsed.value.has(id);

function toggle(id: string): void {
    if (!collapsed.value.delete(id)) collapsed.value.add(id);
    persist();
}

function setAllOpen(open: boolean): void {
    collapsed.value = new Set(open ? [] : (state.view?.providers ?? []).map((provider) => provider.id));
    persist();
}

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

/** A provider's state changed on the server (a download's progress, the browser opened or closed): the list again, quietly. */
async function refresh(): Promise<void> {
    if (state.loading || state.busy) return;
    try {
        state.view = await api.tool.list();
    } catch {
        // The next change, or a reload, shows it.
    }
}

let stopEvents: (() => void) | null = null;
onMounted(() => {
    void load();
    stopEvents = onScreenEvent('tool', () => void refresh());
});
onUnmounted(() => stopEvents?.());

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

/** A plugin's own secrets (Telegram's bot token): what is typed, and which set ones are being replaced, by `<provider>/<name>`. */
const secretInput = reactive<Record<string, string>>({});
const replacing = reactive<Record<string, boolean>>({});
const secretKey = (provider: ToolProviderView, secret: ProviderSecretView) => `${provider.id}/${secret.name}`;
/** Keeps the typed secret in the Vault; the box empties, and only "set" is shown again. */
async function saveSecret(provider: ToolProviderView, secret: ProviderSecretView): Promise<void> {
    const key = secretKey(provider, secret);
    const value = (secretInput[key] ?? '').trim();
    if (!value) return;
    await change(() => api.tool.setSecret(provider.id, secret.name, value));
    if (!state.error) {
        secretInput[key] = '';
        replacing[key] = false;
    }
}
const removeSecret = (provider: ToolProviderView, secret: ProviderSecretView) => change(() => api.tool.removeSecret(provider.id, secret.name));

/** A plugin's settings on its card (Weather's home): what is typed, by `<provider>/<key>`; absent, the saved value is shown. */
const settingInput = reactive<Record<string, string>>({});
const settingKey = (provider: ToolProviderView, setting: ProviderSettingView) => `${provider.id}/${setting.key}`;
const settingValue = (provider: ToolProviderView, setting: ProviderSettingView) => settingInput[settingKey(provider, setting)] ?? setting.value;
/** Saves one of the card's settings, applied at once; the box then shows what was saved. */
async function saveSetting(provider: ToolProviderView, setting: ProviderSettingView): Promise<void> {
    const key = settingKey(provider, setting);
    await change(() => api.plugin.setSetting(provider.id, setting.key, settingValue(provider, setting).trim()));
    if (!state.error) delete settingInput[key];
}

/** One of a provider's actions (the browser's Open and Close). */
const act = (provider: ToolProviderView, action: string) => change(() => api.tool.act(provider.id, action));
const setEnabled = (tool: ToolView, enabled: boolean) => change(() => api.tool.update(tool.name, { enabled }));
/** A card's switch: a plugin's turns the plugin on or off (saved in the configuration, applied at once); any other's, its tools as a group. */
const setProvider = (provider: ToolProviderView, enabled: boolean) =>
    change(() => (provider.source === 'plugin' ? api.plugin.update(provider.id, { enabled }) : api.tool.setProvider(provider.id, enabled)));
const isPlugin = (provider: ToolProviderView) => provider.source === 'plugin';
/** The switch's hint: what On and Off mean for a plugin, or for a group of tools. */
function switchHint(provider: ToolProviderView): string {
    if (isPlugin(provider)) return t(provider.enabled ? 'assistant.tool.pluginOnHint' : 'assistant.tool.pluginOffHint');
    return t(provider.enabled ? 'assistant.tool.providerOnHint' : 'assistant.tool.providerOffHint');
}
const setAll = (provider: ToolProviderView, enabled: boolean) =>
    change(() => Promise.all(provider.tools.filter((tool) => tool.enabled !== enabled).map((tool) => api.tool.update(tool.name, { enabled }))));
const setEffect = (name: keyof ToolEffects, on: boolean) => change(() => api.tool.setEffects({ [name]: on }));
/** Asking before acting (docs/tools.md): '' is as the tool says. */
const setAsk = (tool: ToolView, ask: string) => change(() => api.tool.update(tool.name, { ask: ask ? (ask as ToolAsk) : null }));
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

/** How many tools have the effect and how many of those are on, for the pill: "2/5". */
function effectCount(name: keyof ToolEffects): string {
    const tools = (state.view?.providers ?? []).flatMap((provider) => provider.tools).filter((tool) => (name === 'external' ? tool.external : tool.effect === name));
    return `${tools.filter((tool) => tool.enabled).length}/${tools.length}`;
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
            <div class="card-body d-flex flex-column align-items-start gap-2">
                <h2 id="tool-effects" class="h6 mb-0">{{ t('assistant.tool.effects') }}</h2>
                <div class="d-flex flex-wrap align-items-center justify-content-start gap-4">
                    <div v-for="name in SWITCHES" :key="name" class="d-flex flex-nowrap align-items-center gap-2" :title="t(EFFECT_HINT[name])">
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
                        <label :for="`effect-${name}`" class="badge" :class="name === 'external' ? 'theme-info' : EFFECT_THEME[name]">{{ t(EFFECT_LABEL[name]) }} {{ effectCount(name) }}</label>
                    </div>
                </div>
                <span class="form-text text-xs w-100 mt-0">{{ t('assistant.tool.effectsHint') }}</span>
            </div>
        </section>

        <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
            <input
                v-model="search"
                type="search"
                class="form-control form-control-sm tool-search"
                :placeholder="t('assistant.tool.search')"
                :aria-label="t('assistant.tool.search')"
                @keydown.escape="search = ''"
            />
            <button type="button" class="btn-outline theme-secondary btn-sm" @click="setAllOpen(true)">
                <i class="fa-solid fa-angles-down me-1" aria-hidden="true"></i>{{ t('assistant.tool.expandAll') }}
            </button>
            <button type="button" class="btn-outline theme-secondary btn-sm" @click="setAllOpen(false)">
                <i class="fa-solid fa-angles-up me-1" aria-hidden="true"></i>{{ t('assistant.tool.collapseAll') }}
            </button>
        </div>
        <p v-if="query && groups.length === 0" class="fg-2">{{ t('assistant.tool.noMatch', { search: search.trim() }) }}</p>
        <div v-for="group in groups" :key="group.source" class="d-grid gap-3 mb-4">
            <h2 :id="`group-${group.source}`" class="h6 fg-2 text-uppercase mb-0 mt-2">{{ t(GROUP_LABEL[group.source]) }} ({{ group.providers.length }})</h2>
            <section v-for="provider in group.providers" :key="provider.id" class="card" :class="{ 'provider-off': !provider.enabled }" :aria-labelledby="`provider-${provider.id}`">
                <div class="card-header flex-row align-items-center gap-2 flex-wrap">
                    <button
                        type="button"
                        class="p-0 border-0 bg-transparent fg-2 text-decoration-none"
                        :aria-expanded="!isCollapsed(provider.id)"
                        :aria-controls="`provider-body-${provider.id}`"
                        :title="isCollapsed(provider.id) ? t('assistant.tool.expand') : t('assistant.tool.collapse')"
                        :aria-label="isCollapsed(provider.id) ? t('assistant.tool.expand') : t('assistant.tool.collapse')"
                        @click="toggle(provider.id)"
                    >
                        <i class="fa-solid fa-fw" :class="isCollapsed(provider.id) ? 'fa-caret-right' : 'fa-caret-down'" aria-hidden="true"></i>
                    </button>
                    <span class="provider-icon" aria-hidden="true">{{ provider.icon || '•' }}</span>
                    <h3 :id="`provider-${provider.id}`" class="h6 mb-0">{{ provider.name }}</h3>
                    <span class="badge theme-secondary">{{ t(`assistant.tool.${provider.source}`) }}</span>
                    <span v-if="provider.from" class="text-xs fg-2 font-monospace">{{ t('assistant.tool.from', { from: provider.from }) }}</span>
                    <span v-if="provider.status === 'starting'" class="badge theme-info"
                        ><span class="spinner-border spinner-sm me-1" aria-hidden="true"></span>{{ t('assistant.tool.starting') }}</span
                    >
                    <span v-else-if="provider.status === 'failed'" class="badge theme-danger">{{ t(isPlugin(provider) ? 'assistant.tool.pluginFailed' : 'assistant.tool.notRunning') }}</span>
                    <span class="badge" :class="provider.enabled ? 'theme-success' : 'theme-secondary'">{{ provider.enabled ? t('assistant.tool.on') : t('assistant.tool.off') }}</span>
                    <span class="me-auto"></span>
                    <div class="d-flex align-items-center gap-2" :title="switchHint(provider)">
                        <span class="switch">
                            <input
                                :id="`provider-switch-${provider.id}`"
                                type="checkbox"
                                role="switch"
                                :checked="provider.enabled"
                                :disabled="state.busy"
                                :aria-label="t(isPlugin(provider) ? 'assistant.tool.pluginSwitch' : 'assistant.tool.providerSwitch', { name: provider.name })"
                                @change="setProvider(provider, ($event.target as HTMLInputElement).checked)"
                            />
                        </span>
                    </div>
                </div>
                <div v-show="!isCollapsed(provider.id)" :id="`provider-body-${provider.id}`" class="card-body">
                    <div class="d-flex align-items-start gap-2 mb-2">
                        <p class="mb-0 text-sm me-auto">{{ provider.description }}</p>
                        <button
                            v-for="action in provider.actions"
                            :key="action.id"
                            type="button"
                            class="btn-solid theme-primary btn-sm text-nowrap"
                            :disabled="state.busy"
                            :title="action.hint && has(action.hint) ? t(action.hint) : undefined"
                            @click="act(provider, action.id)"
                        >
                            {{ has(action.key) ? t(action.key) : action.id }}
                        </button>
                        <template v-if="provider.tools.length > 1">
                            <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="state.busy" @click="setAll(provider, true)">{{ t('assistant.tool.allOn') }}</button>
                            <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="state.busy" @click="setAll(provider, false)">
                                {{ t('assistant.tool.allOff') }}
                            </button>
                        </template>
                    </div>
                    <!-- A plugin's settings set here (Weather's home): a text box, or a choice; saved one at a time, applied at once. -->
                    <form v-for="setting in provider.settings" :key="setting.key" class="mb-3" @submit.prevent="saveSetting(provider, setting)">
                        <label class="form-label text-sm" :for="`setting-${provider.id}-${setting.key}`">{{ has(setting.label) ? t(setting.label) : setting.key }}</label>
                        <div class="d-flex flex-wrap gap-2">
                            <select
                                v-if="setting.options"
                                :id="`setting-${provider.id}-${setting.key}`"
                                class="form-control form-control-sm flex-grow-1 w-auto"
                                :value="settingValue(provider, setting)"
                                :disabled="state.busy"
                                @change="settingInput[settingKey(provider, setting)] = ($event.target as HTMLSelectElement).value"
                            >
                                <option v-for="option in setting.options" :key="option" :value="option">{{ option }}</option>
                            </select>
                            <input
                                v-else
                                :id="`setting-${provider.id}-${setting.key}`"
                                type="text"
                                class="form-control form-control-sm flex-grow-1 w-auto"
                                maxlength="1000"
                                :value="settingValue(provider, setting)"
                                :placeholder="setting.placeholder ?? undefined"
                                :disabled="state.busy"
                                @input="settingInput[settingKey(provider, setting)] = ($event.target as HTMLInputElement).value"
                            />
                            <button type="submit" class="btn-solid theme-primary btn-sm text-nowrap" :disabled="state.busy || settingValue(provider, setting).trim() === setting.value">
                                {{ t('assistant.tool.settingSave') }}
                            </button>
                        </div>
                        <div v-if="setting.hint && has(setting.hint)" class="form-text text-xs">{{ t(setting.hint) }}</div>
                    </form>
                    <!-- A plugin's own secrets: typed once, kept in the Vault; afterwards only whether each is set. -->
                    <div v-for="secret in provider.secrets" :key="secret.name" class="mb-3">
                        <label class="form-label text-sm" :for="`secret-${provider.id}-${secret.name}`">{{ has(secret.label) ? t(secret.label) : secret.name }}</label>
                        <div v-if="secret.set && !replacing[secretKey(provider, secret)]" class="d-flex flex-wrap align-items-center gap-2">
                            <span class="text-sm"><i class="fa-solid fa-key me-1 fg-2" aria-hidden="true"></i>{{ t('assistant.tool.secretSet') }}</span>
                            <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="state.busy" @click="replacing[secretKey(provider, secret)] = true">
                                {{ t('assistant.tool.secretReplace') }}
                            </button>
                            <button type="button" class="btn-outline theme-danger btn-sm" :disabled="state.busy" @click="removeSecret(provider, secret)">{{ t('assistant.tool.secretRemove') }}</button>
                        </div>
                        <form v-else class="d-flex flex-wrap gap-2" @submit.prevent="saveSecret(provider, secret)">
                            <input
                                :id="`secret-${provider.id}-${secret.name}`"
                                v-model="secretInput[secretKey(provider, secret)]"
                                type="password"
                                class="form-control form-control-sm font-monospace flex-grow-1 w-auto"
                                maxlength="1000"
                                autocomplete="new-password"
                                :placeholder="t('assistant.tool.secretPlaceholder')"
                                :disabled="state.busy"
                            />
                            <button type="submit" class="btn-solid theme-primary btn-sm text-nowrap" :disabled="state.busy || !(secretInput[secretKey(provider, secret)] ?? '').trim()">
                                {{ t('assistant.tool.secretSave') }}
                            </button>
                            <button
                                v-if="secret.set"
                                type="button"
                                class="btn-text btn-sm"
                                @click="((replacing[secretKey(provider, secret)] = false), (secretInput[secretKey(provider, secret)] = ''))"
                            >
                                {{ t('assistant.tool.secretKeep') }}
                            </button>
                        </form>
                        <div class="form-text text-xs">
                            <template v-if="secret.hint && has(secret.hint)">{{ t(secret.hint) }} </template>{{ t('assistant.tool.secretHint') }}
                        </div>
                    </div>
                    <div v-if="provider.error" class="alert theme-danger text-sm font-monospace text-break mb-2" role="alert">{{ provider.error }}</div>
                    <div v-for="notice in warnings(provider)" :key="noticeText(notice)" class="alert theme-warning text-sm text-break mb-2" role="status">{{ noticeText(notice) }}</div>
                    <p v-if="infos(provider).length" class="text-sm fg-2 mb-2">{{ infos(provider).map(noticeText).join(' ') }}</p>
                    <p v-if="provider.status === 'off'" class="text-sm fg-2 mb-0">{{ t('assistant.tool.pluginOff') }}</p>
                    <p v-else-if="provider.tools.length === 0" class="text-sm fg-2 mb-0">{{ t('assistant.tool.noTools') }}</p>
                    <ul v-else class="list-group list-group-flush">
                        <li v-for="tool in visibleTools(provider)" :key="tool.name" class="list-group-item d-flex align-items-start gap-3 px-0" :class="{ 'tool-off': !tool.enabled }">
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
                                <label class="text-xs fg-2 d-flex flex-wrap align-items-center gap-1" :title="t('assistant.tool.askHint')">
                                    <i class="fa-solid fa-hand" aria-hidden="true"></i>
                                    <span>{{ t('assistant.tool.ask') }}:</span>
                                    <select
                                        class="form-control form-control-sm w-auto py-0 text-xs"
                                        :value="tool.ask ?? ''"
                                        :disabled="state.busy"
                                        @change="setAsk(tool, ($event.target as HTMLSelectElement).value)"
                                    >
                                        <option value="">
                                            {{ t('assistant.tool.askDefault', { default: t(tool.asksByDefault ? 'assistant.tool.askDefaultYes' : 'assistant.tool.askDefaultNo') }) }}
                                        </option>
                                        <option value="always">{{ t('assistant.tool.askAlways') }}</option>
                                        <option
                                            value="never"
                                            :disabled="tool.neverRefused"
                                            :title="tool.neverRefused ? t(tool.alwaysAsks ? 'assistant.tool.askNeverRefused' : 'assistant.tool.askNeverByRule') : undefined"
                                        >
                                            {{ t('assistant.tool.askNever') }}
                                        </option>
                                    </select>
                                </label>
                                <details v-if="provider.source === 'mcp'" class="text-xs">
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
        <p class="form-text text-xs mt-3">{{ t('assistant.tool.mcpHint') }}</p>
    </template>
</template>

<style scoped>
.tool-search {
    max-width: 18rem;
}
.provider-icon {
    font-size: 1.25rem;
}

.provider-off .provider-icon,
.provider-off h2,
.provider-off .card-body {
    opacity: 0.6;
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
