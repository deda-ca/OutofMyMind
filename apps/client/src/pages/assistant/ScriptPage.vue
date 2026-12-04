<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, useTemplateRef, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import type { Id, ScriptDetailView, ScriptListView, ScriptRule, ScriptRun, ScriptRunKind, ScriptView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { onScreenEvent } from '../../alerts.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { useScreen } from '../../screen.ts';
import { formatBytes } from '../system/common/maintenance.ts';
import { whenText } from './common/notification.ts';
import {
    APPROVAL_LABEL,
    KIND_LABEL,
    STATUS_LOOK,
    TAB_LABEL,
    byText,
    canUndo,
    changeCount,
    durationText,
    filterRuns,
    isGoing,
    limitsText,
    needsList,
    needsOk,
    ruleText,
    ruleWhere,
    runArgs,
    runLine,
    scriptScreen,
    type ScriptTab
} from './common/script.ts';

/**
 * Assistant → Scripts (docs/scripts.md, The Scripts screen): the saved scripts, every run, and what you allowed. Scripts
 * are written and run by talking to Jarvis; here they are run with your OK, stopped, undone, and the rules taken back.
 * It reloads on a `script` event, and every 10 seconds.
 */
const RELOAD_MS = 10_000;
const TABS: ScriptTab[] = ['scripts', 'runs', 'allowed'];

const route = useRoute();
const tab = ref<ScriptTab>('scripts');
const view = ref<ScriptListView | null>(null);
const runs = ref<ScriptRun[]>([]);
const rules = ref<ScriptRule[]>([]);
const error = ref('');
const notice = ref('');
const busy = ref(false);
const kind = ref<ScriptRunKind | null>(null);

/** The script open on the right, with its code and versions. */
const selectedName = ref<string | null>(typeof route.query.script === 'string' ? route.query.script : null);
const detail = ref<ScriptDetailView | null>(null);
const values = reactive<Record<string, string>>({});
const version = ref('');
let reload: ReturnType<typeof setInterval> | null = null;
const offs: (() => void)[] = [];

const scripts = computed(() => view.value?.scripts ?? []);
const selected = computed(() => scripts.value.find((script) => script.name === selectedName.value) ?? null);
const scriptRuns = computed(() => (selected.value ? runs.value.filter((run) => run.kind === 'script' && run.script === selected.value!.name).slice(0, 10) : []));
const shownRuns = computed(() => filterRuns(runs.value, kind.value));

async function load(): Promise<void> {
    try {
        const [list, runList, ruleList] = await Promise.all([api.script.list(), api.script.runs({ limit: 200 }), api.script.rules()]);
        view.value = list;
        runs.value = runList.runs;
        rules.value = ruleList.rules;
        if (!selectedName.value && list.scripts.length) selectedName.value = list.scripts[0]!.name;
        if (selectedName.value) await loadDetail(selectedName.value);
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

async function loadDetail(name: string): Promise<void> {
    try {
        const found = await api.script.get(name);
        if (selectedName.value === name) detail.value = found;
    } catch (caught) {
        if (selectedName.value === name) detail.value = null;
        error.value = errorMessage(caught);
    }
}

onMounted(() => {
    void load();
    reload = setInterval(() => void load(), RELOAD_MS);
    // Told by the event stream: a run queued, started or ended, a script saved, a rule changed.
    offs.push(onScreenEvent('script', () => void load()));
});
onUnmounted(() => {
    for (const off of offs) off();
    if (reload) clearInterval(reload);
});

watch(selectedName, (name) => {
    detail.value = null;
    version.value = '';
    for (const key of Object.keys(values)) delete values[key];
    if (name) void loadDetail(name);
});

/** Runs an action, then reloads; its error is shown. */
async function act(run: () => Promise<unknown>): Promise<void> {
    busy.value = true;
    notice.value = '';
    try {
        await run();
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = false;
        await load();
    }
}

// ------------------------------------------------------------------ Run, with your OK

const okDialog = useTemplateRef<HTMLDialogElement>('okDialog');
const always = ref(true);
const argsError = ref('');

/** Run: straight away when it needs nothing new; else the dialog says what it needs, Always ticked. */
function startRun(script: ScriptView): void {
    const { missing } = runArgs(script, values);
    argsError.value = missing ? t('assistant.script.argMissing', { name: missing }) : '';
    if (missing) return;
    if (needsOk(script)) {
        always.value = true;
        okDialog.value?.showModal();
        return;
    }
    void runNow(script, true);
}

async function runNow(script: ScriptView, keep: boolean): Promise<void> {
    okDialog.value?.close();
    await act(() => api.script.run(script.name, { args: runArgs(script, values).args, always: keep }));
}

// ------------------------------------------------------------------ a run, opened

const runDialog = useTemplateRef<HTMLDialogElement>('runDialog');
const opened = ref<{ run: ScriptRun; output: string } | null>(null);
const selectedRun = ref<ScriptRun | null>(null);

async function openRun(run: ScriptRun): Promise<void> {
    selectedRun.value = run;
    opened.value = { run, output: '' };
    runDialog.value?.showModal();
    try {
        opened.value = await api.script.runDetail(run._id);
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

async function undo(id: Id): Promise<void> {
    if (!window.confirm(t('assistant.script.undoConfirm'))) return;
    await act(async () => {
        const result = await api.script.undo(id);
        notice.value = t('assistant.script.undone', { restored: result.restored.length, deleted: result.deleted.length, skipped: result.skipped.length });
    });
    if (opened.value?.run._id === id) opened.value = await api.script.runDetail(id).catch(() => opened.value);
}

async function stop(id: Id): Promise<void> {
    await act(() => api.script.stop(id));
}

async function removeRule(rule: ScriptRule): Promise<void> {
    if (!window.confirm(t('assistant.script.removeConfirm', { rule: ruleText(rule) }))) return;
    await act(async () => {
        const result = await api.script.removeRule(rule._id);
        if (result.schedules.length) notice.value = t('assistant.script.removedSchedules', { schedules: result.schedules.join(', ') });
    });
}

async function restore(script: ScriptView): Promise<void> {
    if (!version.value) return;
    await act(() => api.script.restore(script.name, version.value));
}

function statusTitle(run: ScriptRun): string {
    return t(STATUS_LOOK[run.status].label);
}

useScreen(() => (view.value ? scriptScreen(tab.value, scripts.value, runs.value, selected.value, selectedRun.value) : null));
</script>

<template>
    <PageHeader :title="t('menu.item.script')" :icon="ICONS.script">
        <RouterLink :to="{ name: 'system-config', query: { focus: 'script' } }" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('assistant.script.settingsTitle')">
            <i class="fa-solid fa-gear me-1" aria-hidden="true"></i>{{ t('assistant.script.settings') }}
        </RouterLink>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('assistant.script.intro') }}</p>
    <div v-if="view && !view.sandbox.ok" class="alert theme-warning" role="alert">{{ t('assistant.script.noSandbox', { reason: view.sandbox.error ?? '' }) }}</div>
    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <div v-if="notice" class="alert theme-info" role="status">{{ notice }}</div>

    <ul class="nav nav-tabs mb-3">
        <li v-for="item in TABS" :key="item" class="nav-item">
            <button type="button" :class="['nav-link', { active: tab === item }]" @click="tab = item">{{ t(TAB_LABEL[item]) }}</button>
        </li>
    </ul>

    <p v-if="!view && !error" class="fg-2">{{ t('assistant.script.loading') }}</p>

    <!-- Scripts: the list, and the one selected -->
    <div v-else-if="tab === 'scripts' && view" class="scripts-layout">
        <p v-if="scripts.length === 0" class="fg-2">{{ t('assistant.script.empty') }}</p>
        <ul v-else class="list-group" :aria-label="t('assistant.script.tabScripts')">
            <li
                v-for="script in scripts"
                :key="script.name"
                class="list-group-item d-grid gap-1 script-row"
                :class="{ 'is-selected': script.name === selectedName }"
                :aria-current="script.name === selectedName"
                tabindex="0"
                @click="selectedName = script.name"
                @keydown.enter.self="selectedName = script.name"
            >
                <div class="d-flex align-items-center gap-2">
                    <span class="fw-semibold font-monospace">{{ script.name }}</span>
                    <i v-if="script.needs.programs.length" class="fa-solid fa-gear fg-2" :title="script.needs.programs.join(', ')" aria-hidden="true"></i>
                    <i v-if="script.needs.network" class="fa-solid fa-globe fg-2" :title="t('assistant.script.network')" aria-hidden="true"></i>
                    <i v-if="script.problems.length" class="fa-solid fa-triangle-exclamation fg-warning" :title="script.problems.join(' ')" aria-hidden="true"></i>
                    <span class="ms-auto text-xs">
                        <template v-if="script.running"><i :class="[STATUS_LOOK.running.icon, STATUS_LOOK.running.theme]" aria-hidden="true"></i> {{ t('assistant.script.statusRunning') }}</template>
                        <template v-else-if="script.last">
                            <i :class="[STATUS_LOOK[script.last.status].icon, STATUS_LOOK[script.last.status].theme]" :title="statusTitle(script.last)" aria-hidden="true"></i>
                            {{ whenText(script.last.queuedAt) }}
                        </template>
                    </span>
                </div>
                <div class="text-xs fg-2 text-truncate">{{ script.description.split('\n')[0] }}</div>
            </li>
        </ul>

        <section v-if="selected" class="card">
            <div class="card-body d-grid gap-3">
                <div class="d-flex flex-wrap align-items-start gap-2">
                    <div class="flex-grow-1 min-w-0">
                        <h2 class="h5 font-monospace mb-1">{{ selected.name }}</h2>
                        <div class="text-sm text-pre">{{ selected.description }}</div>
                    </div>
                    <button v-if="selected.running" type="button" class="btn-outline theme-danger btn-sm" :disabled="busy" @click="stop(selected.running._id)">
                        <i class="fa-solid fa-stop me-1" aria-hidden="true"></i>{{ t('assistant.script.stop') }}
                    </button>
                    <button v-else type="button" class="btn-solid theme-primary btn-sm" :disabled="busy || !view.sandbox.ok" @click="startRun(selected)">
                        <i class="fa-solid fa-play me-1" aria-hidden="true"></i>{{ t('assistant.script.run') }}
                    </button>
                </div>

                <div v-if="selected.problems.length" class="alert theme-warning text-sm mb-0" role="alert">
                    <div v-for="problem in selected.problems" :key="problem">{{ problem }}</div>
                </div>
                <div v-if="selected.changedSinceAllowed" class="text-sm fg-warning">{{ t('assistant.script.changedSinceAllowed') }}</div>

                <div class="d-flex flex-wrap align-items-center gap-2 text-sm">
                    <span
                        v-for="need in needsList(selected)"
                        :key="need.key"
                        class="need-chip"
                        :class="need.allowed ? 'is-allowed' : 'is-missing'"
                        :title="need.allowed ? t('assistant.script.allowed') : t('assistant.script.notAllowedYet')"
                    >
                        <i :class="need.icon" class="me-1" aria-hidden="true"></i>{{ need.text }}
                        <i :class="need.allowed ? 'fa-solid fa-check fg-success' : 'fa-solid fa-question fg-warning'" class="ms-1" aria-hidden="true"></i>
                    </span>
                    <span class="fg-2">{{ limitsText(selected) }}</span>
                </div>

                <div v-if="selected.args.length" class="d-grid gap-2">
                    <div v-for="arg in selected.args" :key="arg.name" class="d-grid gap-1">
                        <label class="form-label text-sm mb-0" :for="`script-arg-${arg.name}`">
                            <span class="font-monospace">{{ arg.name }}</span>
                            <span v-if="arg.optional" class="fg-2"> ({{ t('assistant.script.optional') }})</span>
                            <span v-if="arg.description" class="fg-2">: {{ arg.description }}</span>
                        </label>
                        <input :id="`script-arg-${arg.name}`" v-model="values[arg.name]" class="form-control form-control-sm font-monospace" maxlength="1000" />
                    </div>
                    <div v-if="argsError" class="text-sm fg-danger">{{ argsError }}</div>
                </div>

                <div v-if="selected.schedules.length">
                    <h3 class="h6">{{ t('assistant.script.schedules') }}</h3>
                    <ul class="list-unstyled text-sm mb-0">
                        <li v-for="schedule in selected.schedules" :key="schedule.id">
                            <RouterLink :to="{ name: 'assistant-schedule' }">{{ schedule.title }}</RouterLink>
                            <span class="fg-2">
                                · {{ schedule.repeat }}<template v-if="!schedule.enabled"> · {{ t('assistant.script.paused') }}</template></span
                            >
                        </li>
                    </ul>
                </div>

                <div>
                    <h3 class="h6">{{ t('assistant.script.tabRuns') }}</h3>
                    <p v-if="!scriptRuns.length" class="text-sm fg-2 mb-0">{{ t('assistant.script.noRuns') }}</p>
                    <ul v-else class="list-unstyled d-grid gap-1 text-sm mb-0">
                        <li v-for="run in scriptRuns" :key="run._id" class="d-flex align-items-center gap-2">
                            <i :class="[STATUS_LOOK[run.status].icon, STATUS_LOOK[run.status].theme]" :title="statusTitle(run)" aria-hidden="true"></i>
                            <button type="button" class="btn-text btn-sm text-start flex-grow-1 min-w-0 text-truncate" @click="openRun(run)">
                                {{ whenText(run.queuedAt) }} · {{ byText(run) }} · {{ statusTitle(run) }} {{ durationText(run.durationMs) }}
                                <template v-if="run.args.length"> · {{ run.args.join(' ') }}</template>
                            </button>
                            <button v-if="canUndo(run)" type="button" class="btn-outline theme-secondary btn-sm" :disabled="busy" @click="undo(run._id)">{{ t('assistant.script.undo') }}</button>
                        </li>
                    </ul>
                </div>

                <div>
                    <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
                        <h3 class="h6 mb-0 me-auto">{{ t('assistant.script.code') }}</h3>
                        <RouterLink :to="{ name: 'assistant-workspace', query: { path: selected.path } }" class="btn-outline theme-secondary btn-sm">
                            <i class="fa-solid fa-folder-open me-1" aria-hidden="true"></i>{{ t('assistant.script.editInWorkspace') }}
                        </RouterLink>
                        <template v-if="detail?.versions.length">
                            <select v-model="version" class="form-control form-control-sm version-select" :aria-label="t('assistant.script.versions')">
                                <option value="">{{ t('assistant.script.versions') }}</option>
                                <option v-for="item in detail.versions" :key="item.id" :value="item.id">{{ whenText(item.at) }} · {{ formatBytes(item.bytes) }}</option>
                            </select>
                            <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="busy || !version || !!selected.running" @click="restore(selected)">
                                {{ t('assistant.script.restore') }}
                            </button>
                        </template>
                    </div>
                    <div class="text-xs fg-2 mb-1">{{ selected.path }} · {{ formatBytes(selected.bytes) }} · {{ t('assistant.script.changed', { at: whenText(selected.updatedAt) }) }}</div>
                    <pre class="code text-sm bg-2 border rounded p-2 mb-0">{{ detail?.code ?? '' }}</pre>
                </div>
            </div>
        </section>
    </div>

    <!-- Runs: every run, newest first -->
    <div v-else-if="tab === 'runs' && view" class="d-grid gap-2">
        <div class="d-flex align-items-center gap-2">
            <label class="text-sm fg-2" for="script-run-kind">{{ t('assistant.script.show') }}</label>
            <select id="script-run-kind" v-model="kind" class="form-control form-control-sm kind-select">
                <option :value="null">{{ t('assistant.script.allRuns') }}</option>
                <option v-for="(label, key) in KIND_LABEL" :key="key" :value="key">{{ t(label) }}</option>
            </select>
        </div>
        <p v-if="!shownRuns.length" class="fg-2">{{ t('assistant.script.noRuns') }}</p>
        <ul v-else class="list-group">
            <li v-for="run in shownRuns" :key="run._id" class="list-group-item d-flex align-items-center gap-3">
                <i :class="[STATUS_LOOK[run.status].icon, STATUS_LOOK[run.status].theme, 'status-icon']" :title="statusTitle(run)" aria-hidden="true"></i>
                <button type="button" class="row-toggle flex-grow-1 min-w-0 text-start" @click="openRun(run)">
                    <span class="d-block font-monospace text-sm text-truncate">{{ runLine(run) }}</span>
                    <span class="d-flex flex-wrap gap-2 text-xs fg-2">
                        <span>{{ whenText(run.queuedAt) }}</span>
                        <span>· {{ t(KIND_LABEL[run.kind]) }}</span>
                        <span>· {{ statusTitle(run) }} {{ durationText(run.durationMs) }}</span>
                        <span>· {{ byText(run) }}</span>
                        <span v-if="changeCount(run)">· {{ t('assistant.script.changes', { count: changeCount(run) }) }}</span>
                        <span v-if="run.undo.undoneAt">· {{ t('assistant.script.undoneShort') }}</span>
                    </span>
                </button>
                <button v-if="isGoing(run)" type="button" class="btn-outline theme-danger btn-sm" :disabled="busy" @click="stop(run._id)">{{ t('assistant.script.stop') }}</button>
                <button v-else-if="canUndo(run)" type="button" class="btn-outline theme-secondary btn-sm" :disabled="busy" @click="undo(run._id)">{{ t('assistant.script.undo') }}</button>
            </li>
        </ul>
    </div>

    <!-- Allowed: the folders and the rules -->
    <div v-else-if="tab === 'allowed' && view" class="d-grid gap-4">
        <section>
            <h2 class="h6">{{ t('assistant.script.folders') }}</h2>
            <ul class="list-group">
                <li v-for="folder in view.folders" :key="folder._id" class="list-group-item d-flex flex-wrap align-items-center gap-2">
                    <RouterLink :to="{ name: 'assistant-workspace' }" class="font-monospace">{{ folder.path }}/</RouterLink>
                    <span class="text-sm fg-2">{{ folder.access === 'write' ? t('assistant.script.readWrite') : t('assistant.script.readOnly') }}</span>
                    <span class="text-xs fg-2 ms-auto">{{ t('assistant.script.undoSpace', { size: formatBytes(folder.undoBytes) }) }}</span>
                </li>
            </ul>
            <p class="form-text">{{ t('assistant.script.foldersHint') }}</p>
        </section>
        <section>
            <h2 class="h6">{{ t('assistant.script.rules') }}</h2>
            <p v-if="!rules.length" class="fg-2 text-sm">{{ t('assistant.script.noRules') }}</p>
            <ul v-else class="list-group">
                <li v-for="rule in rules" :key="rule._id" class="list-group-item d-flex flex-wrap align-items-center gap-2">
                    <i :class="rule.kind === 'script' ? 'fa-solid fa-file-code' : 'fa-solid fa-gear'" class="fg-2" aria-hidden="true"></i>
                    <span class="font-monospace">{{ ruleText(rule) }}</span>
                    <i v-if="rule.network" class="fa-solid fa-globe fg-2" :title="t('assistant.script.network')" aria-hidden="true"></i>
                    <span class="text-xs fg-2">
                        {{ t('assistant.script.ruleGiven', { at: whenText(rule.at), where: ruleWhere(rule) }) }} ·
                        {{ t('assistant.script.ruleUses', { count: rule.uses }) }}
                    </span>
                    <button type="button" class="btn-outline theme-danger btn-sm ms-auto" :disabled="busy" @click="removeRule(rule)">{{ t('assistant.script.remove') }}</button>
                </li>
            </ul>
            <p class="form-text">{{ t('assistant.script.rulesHint') }}</p>
        </section>
    </div>

    <!-- Run's OK: what the script needs that has no rule yet -->
    <dialog ref="okDialog" class="dialog" aria-labelledby="script-ok-title">
        <div class="dialog-header">
            <h2 id="script-ok-title" class="dialog-title h5">{{ t('assistant.script.okTitle', { name: selected?.name ?? '' }) }}</h2>
            <button type="button" class="btn-close" :aria-label="t('assistant.script.close')" @click="okDialog?.close()"></button>
        </div>
        <div v-if="selected" class="dialog-body d-grid gap-2">
            <p class="mb-0">{{ t('assistant.script.okNeeds') }}</p>
            <ul class="mb-0">
                <li v-for="program in selected.missing.programs" :key="program">{{ t('assistant.script.okProgram', { name: program }) }}</li>
                <li v-if="selected.missing.network">{{ t('assistant.script.okNetwork') }}</li>
            </ul>
            <label class="d-flex align-items-center gap-2">
                <input v-model="always" type="checkbox" class="check" />
                <span>{{ t('assistant.script.okAlways') }}</span>
            </label>
        </div>
        <div class="dialog-footer">
            <button type="button" class="btn-outline theme-secondary" @click="okDialog?.close()">{{ t('assistant.script.cancel') }}</button>
            <button v-if="selected" type="button" class="btn-solid theme-primary" :disabled="busy" @click="runNow(selected, always)">{{ t('assistant.script.run') }}</button>
        </div>
    </dialog>

    <!-- A run, opened: its whole output, errors, changes -->
    <dialog ref="runDialog" class="dialog dialog-xl dialog-scrollable" aria-labelledby="script-run-title" @close="opened = null">
        <div class="dialog-header">
            <div class="min-w-0">
                <h2 id="script-run-title" class="dialog-title h5 text-truncate">
                    <i v-if="opened" :class="[STATUS_LOOK[opened.run.status].icon, STATUS_LOOK[opened.run.status].theme]" class="me-2" aria-hidden="true"></i>
                    {{ opened ? runLine(opened.run, 80) : '' }}
                </h2>
                <div v-if="opened" class="text-sm fg-2">
                    {{ t('assistant.script.runNumber', { id: opened.run._id }) }} · {{ t(KIND_LABEL[opened.run.kind]) }} · {{ whenText(opened.run.queuedAt) }} · {{ statusTitle(opened.run) }}
                    {{ durationText(opened.run.durationMs) }}
                </div>
            </div>
            <button type="button" class="btn-close" :aria-label="t('assistant.script.close')" @click="runDialog?.close()"></button>
        </div>
        <div v-if="opened" class="dialog-body d-grid gap-3">
            <div class="text-sm d-flex flex-wrap gap-2">
                <span>{{ byText(opened.run) }}</span>
                <RouterLink v-if="opened.run.by.kind === 'conversation' && opened.run.by.id" :to="{ name: 'assistant-conversation', params: { id: opened.run.by.id } }">{{
                    t('assistant.script.openConversation')
                }}</RouterLink>
                <RouterLink v-if="opened.run.by.kind === 'schedule'" :to="{ name: 'assistant-schedule' }">{{ t('assistant.script.openSchedule') }}</RouterLink>
                <span v-if="opened.run.needs.programs.length" class="fg-2">· {{ opened.run.needs.programs.join(', ') }}</span>
                <span v-if="opened.run.needs.network" class="fg-2">· {{ t('assistant.script.network') }}</span>
                <span class="fg-2">· {{ t(APPROVAL_LABEL[opened.run.approval.how]) }}</span>
                <span v-if="opened.run.exitCode !== null" class="fg-2">· {{ t('assistant.script.exitCode', { code: opened.run.exitCode }) }}</span>
            </div>
            <div v-if="opened.run.note" class="alert theme-warning text-sm mb-0">{{ opened.run.note }}</div>
            <div v-if="opened.run.kind !== 'script' && opened.run.code">
                <h3 class="h6">{{ opened.run.kind === 'command' ? t('assistant.script.line') : t('assistant.script.code') }}</h3>
                <pre class="code text-sm bg-2 border rounded p-2 mb-0">{{ opened.run.code }}</pre>
            </div>
            <div v-else-if="opened.run.args.length" class="text-sm">
                <span class="fg-2">{{ t('assistant.script.args') }}: </span><span class="font-monospace">{{ opened.run.args.join(' ') }}</span>
            </div>
            <div>
                <h3 class="h6">{{ t('assistant.script.output') }}</h3>
                <pre class="code text-sm bg-2 border rounded p-2 mb-0">{{ opened.output || opened.run.output || t('assistant.script.nothingPrinted') }}</pre>
            </div>
            <div v-if="opened.run.errors">
                <h3 class="h6 fg-danger">{{ t('assistant.script.errors') }}</h3>
                <pre class="code text-sm bg-2 border rounded p-2 mb-0">{{ opened.run.errors }}</pre>
            </div>
            <div v-if="changeCount(opened.run)">
                <h3 class="h6">{{ t('assistant.script.changesTitle') }}</h3>
                <ul class="list-unstyled text-sm mb-0 d-grid gap-1">
                    <li v-for="path in opened.run.changes.created" :key="`c:${path}`">
                        <span class="fg-success">+</span> <RouterLink :to="{ name: 'assistant-workspace', query: { path } }">{{ path }}</RouterLink>
                    </li>
                    <li v-for="path in opened.run.changes.changed" :key="`m:${path}`">
                        <span class="fg-warning">~</span> <RouterLink :to="{ name: 'assistant-workspace', query: { path } }">{{ path }}</RouterLink>
                    </li>
                    <li v-for="path in opened.run.changes.inPlace" :key="`i:${path}`">
                        <span class="fg-warning">~</span> <RouterLink :to="{ name: 'assistant-workspace', query: { path } }">{{ path }}</RouterLink>
                        <span class="fg-2"> ({{ t('assistant.script.inPlace') }})</span>
                    </li>
                    <li v-for="path in opened.run.changes.deleted" :key="`d:${path}`"><span class="fg-danger">−</span> {{ path }}</li>
                </ul>
            </div>
            <div class="text-xs fg-2">
                <template v-if="opened.run.undo.undoneAt">{{ t('assistant.script.undoneAt', { at: whenText(opened.run.undo.undoneAt) }) }}</template>
                <template v-else-if="opened.run.undo.kept">{{ t('assistant.script.undoKept', { files: opened.run.undo.files, ms: opened.run.undo.ms ?? 0 }) }}</template>
                <template v-else-if="opened.run.undo.note">{{ opened.run.undo.note }}</template>
            </div>
        </div>
        <div class="dialog-footer">
            <button v-if="opened && isGoing(opened.run)" type="button" class="btn-outline theme-danger" :disabled="busy" @click="stop(opened.run._id)">{{ t('assistant.script.stop') }}</button>
            <button v-if="opened && canUndo(opened.run)" type="button" class="btn-outline theme-secondary" :disabled="busy" @click="undo(opened.run._id)">{{ t('assistant.script.undo') }}</button>
            <button type="button" class="btn-outline theme-secondary" @click="runDialog?.close()">{{ t('assistant.script.close') }}</button>
        </div>
    </dialog>
</template>

<style scoped>
.scripts-layout {
    display: grid;
    gap: 1rem;
    grid-template-columns: minmax(14rem, 1fr) 2fr;
    align-items: start;
}

@media (max-width: 768px) {
    .scripts-layout {
        grid-template-columns: 1fr;
    }
}

.script-row {
    cursor: pointer;
}

/* The script open on the right: what "this script" means when talking to Jarvis. */
.is-selected {
    background: var(--bs-bg-3);
    outline: 2px solid var(--bs-primary-bg);
    outline-offset: -2px;
}

.need-chip {
    padding: 0.05rem 0.5rem;
    border-radius: 1rem;
    background: var(--bs-bg-2);
}

.need-chip.is-missing {
    outline: 1px dashed var(--bs-warning-bg);
}

.code {
    max-height: 24rem;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.text-pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.row-toggle {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
}

.status-icon {
    width: 1.25rem;
    text-align: center;
}

.version-select,
.kind-select {
    width: auto;
}
</style>
