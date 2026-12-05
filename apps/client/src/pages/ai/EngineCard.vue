<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { EngineModelInfo, EngineView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';
import AudioModelsDialog from './AudioModelsDialog.vue';
import EngineModelsDialog from './EngineModelsDialog.vue';
import { isEngineCollapsed, toggleEngineCollapsed } from './common/engine-collapse.ts';
import { engineBaseUrl, engineErrorText } from './common/engine-form.ts';
import { LOG_POLL_MS, MODEL_STATE_LABELS, STATUS_LABELS, STATUS_THEMES, STATE_ICONS, TASK_ICONS, TASK_LABELS, appendLog, canStart, canStop, logLines, runningFor } from './common/engine.ts';

// One engine on AI → Engines (docs/engines.md): its On/Off switch (off: dimmed, "Disabled"), its status, Start and Stop (or Test, for one Jarvis doesn't run), Edit and
// Delete, the URLs to open or copy, its models (a llama.cpp or audio.cpp preset's can be opened to edit and turned On or
// Off, and a llama.cpp one set to load at startup, here), and its log. An engine of a plugin's kind whose plugin is off says
// so, with a link to turn it on (docs/engine-plugins.md). It collapses to its header line, remembered here.

const props = defineProps<{
    engine: EngineView;
    /** Its place in the `ai.engines` list of the configuration, which is where its settings are. */
    index: number;
}>();
const emit = defineEmits<{ changed: []; edit: [engine: EngineView]; deleted: [message: string] }>();

const collapsed = computed(() => isEngineCollapsed(props.engine.id));
const cloudTitle = computed(() => (props.engine.cloud ? t('ai.engine.cloudTitle', { provider: props.engine.cloud }) : ''));
/** A cloud engine that answers is said to answer: it has no process to run. */
const statusLabel = computed<TranslationKey>(() => (props.engine.cloud && props.engine.status === 'running' ? 'ai.engine.statusAnswers' : STATUS_LABELS[props.engine.status]));
/** Why it failed or doesn't answer, as a sentence. */
const statusError = computed(() => {
    const { engine } = props;
    if (!engine.error || (engine.status !== 'failed' && engine.status !== 'unreachable')) return null;
    return engineErrorText(engine.error, { name: engine.name, url: engineBaseUrl(engine) }) ?? engine.error;
});
const testing = ref(false);
const testResult = ref<{ ok: boolean; text: string } | null>(null);

const busy = ref<'start' | 'stop' | null>(null);
/** The On/Off switch was pressed, until the answer. */
const switching = ref(false);
const modelsDialog = ref<InstanceType<typeof EngineModelsDialog> | InstanceType<typeof AudioModelsDialog> | null>(null);
/** The model whose On/Off or Startup button was just pressed, until the answer. */
const modelBusy = ref<string | null>(null);
const error = ref('');
const copied = ref<string | null>(null);

/** Whether any model has a Startup or an On/Off button: only then is there a column for it. */
const hasStartup = computed(() => props.engine.models.some((model) => model.loadOnStartup !== null));
const hasToggle = computed(() => props.engine.models.some((model) => model.enabled !== null));
/** Whether any model can be opened to edit: only then is there a column for the pencil. */
const hasEdit = hasToggle;

/** The Start/Stop button: the pressed action stays on screen (disabled, with its "-ing" label) until the status has moved on. */
const powerButton = computed<{ action: 'start' | 'stop'; label: TranslationKey; pending: boolean } | null>(() => {
    const { engine } = props;
    if (!engine.managed) return null;
    if (busy.value === 'start') return { action: 'start', label: 'ai.engine.starting', pending: true };
    if (busy.value === 'stop' || engine.status === 'stopping') return { action: 'stop', label: 'ai.engine.stopping', pending: true };
    if (canStart(engine)) return { action: 'start', label: 'ai.engine.start', pending: false };
    if (canStop(engine)) return { action: 'stop', label: 'ai.engine.stop', pending: false };
    return null;
});

const uptime = computed(() => {
    if (props.engine.status !== 'running' && props.engine.status !== 'starting') return null;
    const parts = runningFor(props.engine.startedAt);
    if (!parts) return null;
    return parts.days > 0 ? t('ai.engine.uptimeValue', parts) : t('ai.engine.uptimeShort', parts);
});

async function act(action: 'start' | 'stop') {
    busy.value = action;
    error.value = '';
    try {
        await api.engine[action](props.engine.id);
        // A new start writes a new log: read it from its end again.
        if (action === 'start' && logOpen.value) resetLog();
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        busy.value = null;
        emit('changed');
    }
}

/** Turns the engine on or off, as the switch says. Off stops it if it runs; on doesn't start it. */
async function setEnabled() {
    switching.value = true;
    error.value = '';
    try {
        await api.engine.setEnabled(props.engine.id, !props.engine.enabled);
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        switching.value = false;
        emit('changed');
    }
}

/** Turns a preset model On or Off, as the button says. A clash with another model that is On is the error shown above. */
async function setModel(model: EngineModelInfo) {
    if (model.enabled === null) return;
    modelBusy.value = model.id;
    error.value = '';
    try {
        await api.engine.setModelEnabled(props.engine.id, model.name, !model.enabled);
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        modelBusy.value = null;
        emit('changed');
    }
}

/** Loads a preset model when the router starts, or not (its `load-on-startup` setting), as the button says. */
async function setStartup(model: EngineModelInfo) {
    if (model.loadOnStartup === null) return;
    modelBusy.value = model.id;
    error.value = '';
    try {
        await api.engine.setModelStartup(props.engine.id, model.name, !model.loadOnStartup);
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        modelBusy.value = null;
        emit('changed');
    }
}

/** Asks an engine Jarvis doesn't run for its models now, with its saved key. */
async function test() {
    testing.value = true;
    testResult.value = null;
    try {
        const { engine } = props;
        const url = engineBaseUrl(engine);
        const result = await api.engine.test({ id: engine.id, kind: engine.kind, url });
        testResult.value = result.ok
            ? { ok: true, text: t('ai.engine.testOk', { count: result.models }) }
            : { ok: false, text: t('ai.engine.testFailed', { reason: (result.error && engineErrorText(result.error, { name: engine.name, url, ...result.params })) ?? t('api.error.unknown') }) };
        setTimeout(() => (testResult.value = null), 6000);
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        testing.value = false;
        emit('changed');
    }
}

async function remove() {
    const { engine } = props;
    if (!window.confirm(t('ai.engine.deleteConfirm', { name: engine.name }))) return;
    error.value = '';
    try {
        await api.engine.remove(engine.id);
        emit('deleted', t('ai.engine.deleted', { name: engine.name }));
    } catch (e) {
        error.value = errorMessage(e);
    }
}

async function copy(text: string) {
    try {
        await navigator.clipboard.writeText(text);
        copied.value = text;
        setTimeout(() => {
            if (copied.value === text) copied.value = null;
        }, 1500);
    } catch {
        // No clipboard (an insecure page, or denied): the URL is on screen to copy by hand.
    }
}

// The log: read from its end when opened, then followed every second while open.
const logOpen = ref(false);
const logText = ref('');
const logError = ref('');
const logRows = computed(() => logLines(logText.value));
const logBox = ref<HTMLElement | null>(null);
let logOffset: number | undefined;
let logTimer: ReturnType<typeof setTimeout> | undefined;

function resetLog() {
    logText.value = '';
    logOffset = undefined;
}

/** Empties the log on screen; the offset stays, so only output from now on shows up. The file is left alone. */
function clearLog() {
    logText.value = '';
}

async function readLog() {
    try {
        const read = await api.engine.log(props.engine.id, logOffset);
        const box = logBox.value;
        const atBottom = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 24;
        logText.value = logOffset === undefined ? read.text : appendLog(logText.value, read);
        logOffset = read.offset;
        logError.value = '';
        // Follow the end, unless the reader has scrolled up.
        if (atBottom && read.text) {
            await nextTick();
            if (logBox.value) logBox.value.scrollTop = logBox.value.scrollHeight;
        }
    } catch (e) {
        logError.value = errorMessage(e);
    }
    if (logOpen.value) logTimer = setTimeout(() => void readLog(), LOG_POLL_MS);
}

watch(logOpen, (open) => {
    clearTimeout(logTimer);
    if (open) {
        resetLog();
        void readLog();
    }
});

onUnmounted(() => {
    logOpen.value = false;
    clearTimeout(logTimer);
});
</script>

<template>
    <section class="card" :class="{ 'engine-off': !engine.enabled }" :aria-labelledby="`engine-${engine.id}`">
        <div class="card-header flex-row align-items-center flex-wrap gap-2">
            <button
                type="button"
                class="btn-text btn-icon btn-sm"
                :aria-expanded="!collapsed"
                :aria-controls="`engine-body-${engine.id}`"
                :aria-label="collapsed ? t('ai.engine.expand', { name: engine.name }) : t('ai.engine.collapse', { name: engine.name })"
                :title="collapsed ? t('ai.engine.expand', { name: engine.name }) : t('ai.engine.collapse', { name: engine.name })"
                @click="toggleEngineCollapsed(engine.id)"
            >
                <i class="fa-solid" :class="collapsed ? 'fa-chevron-right' : 'fa-chevron-down'" aria-hidden="true"></i>
            </button>
            <h2 :id="`engine-${engine.id}`" class="h6 fw-semibold mb-0 engine-name engine-dim" @click="toggleEngineCollapsed(engine.id)">{{ engine.name }}</h2>
            <span class="badge theme-secondary font-monospace engine-dim">{{ engine.kind }}</span>
            <span v-if="engine.cloud" class="badge theme-warning engine-dim" :title="cloudTitle"><span aria-hidden="true">☁️ </span>{{ engine.cloud }}</span>
            <span v-if="!engine.enabled" class="badge theme-secondary" :title="t('ai.engine.disabledHint')">{{ t('ai.engine.disabled') }}</span>
            <span v-else class="badge" :class="STATUS_THEMES[engine.status]">{{ t(statusLabel) }}</span>
            <span v-if="collapsed" class="fg-2 text-sm engine-dim">{{ t('ai.engine.modelCount', { count: engine.models.length }) }}</span>
            <span v-if="engine.key === 'missing'" class="badge theme-danger" :title="t('ai.engine.keyMissing')"><i class="fa-solid fa-key" aria-hidden="true"></i></span>
            <template v-if="!collapsed">
                <span v-if="engine.key === 'vault'" class="fg-2 text-sm" :title="t('ai.engine.keyVault')"
                    ><i class="fa-solid fa-key" aria-hidden="true"></i><span class="visually-hidden">{{ t('ai.engine.keyVault') }}</span></span
                >
                <span v-if="engine.elsewhere" class="badge theme-warning" :title="t('ai.engine.elsewhereHint')">{{ t('ai.engine.elsewhere') }}</span>
                <span v-if="engine.outdated" class="badge theme-warning" :title="t('ai.engine.outdatedHint')">{{ t('ai.engine.outdated') }}</span>
                <span v-if="engine.autoStart" class="badge theme-info engine-dim">{{ t('ai.engine.autoStart') }}</span>
                <span v-if="!engine.managed && !engine.cloud" class="badge theme-secondary" :title="t('ai.engine.notManagedHint')">{{ t('ai.engine.notManaged') }}</span>
            </template>
            <span v-else-if="engine.outdated" class="badge theme-warning" :title="t('ai.engine.outdatedHint')">{{ t('ai.engine.outdated') }}</span>
            <div class="ms-auto d-flex align-items-center gap-2">
                <span v-if="testResult" class="text-sm" :class="testResult.ok ? 'fg-success' : 'fg-danger'" role="status">{{ testResult.text }}</span>
                <!-- On/Off, as a preset model's button: off keeps the engine and its settings, but it is never started and its models can't be chosen. -->
                <button
                    type="button"
                    class="btn-outline btn-sm text-nowrap"
                    :class="engine.enabled ? 'theme-success' : 'theme-secondary'"
                    :aria-pressed="engine.enabled"
                    :disabled="switching"
                    :title="engine.enabled ? t('ai.engine.enabledOnHint') : t('ai.engine.enabledOffHint')"
                    @click="setEnabled"
                >
                    <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ engine.enabled ? t('ai.engine.enabledOn') : t('ai.engine.enabledOff') }}
                </button>
                <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('ai.engine.editTitle')" @click="emit('edit', engine)">
                    <i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('ai.engine.edit') }}
                </button>
                <button v-if="engine.preset" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('ai.engine.editModels')" @click="modelsDialog?.open()">
                    <i class="fa-solid fa-layer-group me-1" aria-hidden="true"></i>{{ t('ai.engine.models') }}
                </button>
                <!-- One button that stays put: Start, Stop, or (disabled) Starting…/Stopping… while it changes, so it never vanishes between states. -->
                <button
                    v-if="powerButton"
                    type="button"
                    class="btn-sm text-nowrap"
                    :class="powerButton.action === 'start' ? 'btn-solid theme-primary' : 'btn-outline theme-danger'"
                    :disabled="powerButton.pending"
                    @click="act(powerButton.action)"
                >
                    <i class="fa-solid me-1" :class="powerButton.action === 'start' ? 'fa-play' : 'fa-stop'" aria-hidden="true"></i>{{ t(powerButton.label) }}
                </button>
                <button
                    v-else-if="!engine.managed && engine.enabled"
                    type="button"
                    class="btn-outline theme-secondary btn-sm text-nowrap"
                    :disabled="testing"
                    :title="t('ai.engine.testTitle')"
                    @click="test"
                >
                    <i class="fa-solid fa-plug me-1" :class="{ 'fa-fade': testing }" aria-hidden="true"></i>{{ testing ? t('ai.engine.testRunning') : t('ai.engine.test') }}
                </button>
                <div>
                    <button
                        type="button"
                        class="btn-text btn-icon btn-sm"
                        data-bs-toggle="menu"
                        data-bs-placement="bottom-end"
                        aria-expanded="false"
                        :title="t('ai.engine.more')"
                        :aria-label="t('ai.engine.more')"
                    >
                        <i class="fa-solid fa-ellipsis" aria-hidden="true"></i>
                    </button>
                    <div class="menu">
                        <RouterLink class="menu-item" :to="{ name: 'system-config', query: { focus: `ai.engines[${index}]` } }" :title="t('ai.engine.editSettingsTitle')">
                            <i class="fa-solid fa-gear" aria-hidden="true"></i>{{ t('ai.engine.openConfig') }}
                        </RouterLink>
                        <hr class="menu-divider" />
                        <button type="button" class="menu-item fg-danger" @click="remove"><i class="fa-solid fa-trash" aria-hidden="true"></i>{{ t('ai.engine.delete') }}</button>
                    </div>
                </div>
            </div>
            <div v-if="collapsed && error" class="w-100 fg-danger text-sm" role="alert">{{ error }}</div>
        </div>
        <div v-if="!collapsed" :id="`engine-body-${engine.id}`" class="card-body engine-dim">
            <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
            <div v-if="engine.plugin && !engine.plugin.on" class="alert theme-warning d-flex align-items-center flex-wrap gap-2" role="status">
                <span class="me-auto">{{ t('ai.engine.pluginOff', { plugin: engine.plugin.name }) }}</span>
                <RouterLink :to="{ name: 'ai-tool' }" class="btn-outline theme-warning btn-sm text-nowrap">{{ t('ai.engine.turnOnPlugin', { plugin: engine.plugin.name }) }}</RouterLink>
            </div>
            <div v-if="statusError" class="alert" :class="engine.status === 'failed' ? 'theme-danger' : 'theme-warning'" role="alert">
                {{ statusError }}<span v-if="engine.exitCode !== null"> ({{ t('ai.engine.exitCode', { code: engine.exitCode }) }})</span>
            </div>
            <p v-if="engine.cloud" class="text-sm mb-2"><span aria-hidden="true">☁️ </span>{{ t('ai.engine.cloudLine', { provider: engine.cloud }) }}</p>

            <table class="table table-sm mb-2">
                <tbody>
                    <tr v-if="engine.pid !== null">
                        <th scope="row" class="text-nowrap">{{ t('ai.engine.pid') }}</th>
                        <td>
                            <span class="font-monospace">{{ engine.pid }}</span>
                            <span v-if="uptime" class="fg-2 text-sm"> · {{ t('ai.engine.uptime') }} {{ uptime }}</span>
                        </td>
                    </tr>
                    <tr v-for="api in (['openai', 'anthropic'] as const).filter((name) => engine.urls[name])" :key="api">
                        <th scope="row" class="text-nowrap">{{ t(`ai.engine.${api}`) }}</th>
                        <td class="d-flex flex-wrap align-items-center gap-2">
                            <a :href="engine.urls[api]!" target="_blank" rel="noopener noreferrer" class="font-monospace text-sm text-break" :title="t('ai.engine.openUrl')">{{ engine.urls[api] }}</a>
                            <button
                                type="button"
                                class="btn-icon btn-sm"
                                :aria-label="t('ai.engine.copy')"
                                :title="copied === engine.urls[api] ? t('ai.engine.copied') : t('ai.engine.copy')"
                                @click="copy(engine.urls[api]!)"
                            >
                                <i class="fa-solid" :class="copied === engine.urls[api] ? 'fa-check fg-success' : 'fa-copy'" aria-hidden="true"></i>
                            </button>
                            <span v-if="engine.directUrls[api] && engine.directUrls[api] !== engine.urls[api]" class="fg-2 text-sm text-break" :title="t('ai.engine.directHint')">
                                {{ t('ai.engine.direct') }} <span class="font-monospace">{{ engine.directUrls[api] }}</span>
                            </span>
                        </td>
                    </tr>
                </tbody>
            </table>

            <!-- The models: its state as a dot, then the name and aliases, what it is as an icon, and its switches; the edit pencil is last. -->
            <div class="table-responsive mb-2">
                <table class="table table-sm table-hover align-middle mb-0">
                    <thead>
                        <tr>
                            <th scope="col" class="engine-col-icon">
                                <span class="visually-hidden">{{ t('ai.engine.modelState') }}</span>
                            </th>
                            <th scope="col">{{ t('ai.engine.models') }}</th>
                            <th scope="col" class="engine-col-icon">
                                <span class="visually-hidden">{{ t('ai.engine.modelStatus') }}</span>
                            </th>
                            <th v-if="hasStartup" scope="col" class="text-center text-nowrap engine-col text-sm fw-normal fg-2">{{ t('ai.engine.startupColumn') }}</th>
                            <th v-if="hasToggle" scope="col" class="text-center text-nowrap engine-col text-sm fw-normal fg-2">{{ t('ai.engine.routerColumn') }}</th>
                            <th v-if="hasEdit" scope="col" class="engine-col-icon">
                                <span class="visually-hidden">{{ t('ai.engine.editModel') }}</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="model in engine.models" :key="model.ref" :class="{ 'engine-model-off': model.enabled === false }">
                            <td class="text-center">
                                <i
                                    v-if="model.state"
                                    class="text-xs"
                                    :class="STATE_ICONS[model.state]"
                                    :title="t(MODEL_STATE_LABELS[model.state])"
                                    role="img"
                                    :aria-label="t(MODEL_STATE_LABELS[model.state])"
                                ></i>
                            </td>
                            <td>
                                <div class="d-flex flex-wrap align-items-center gap-1">
                                    <span class="font-monospace text-sm">{{ model.name }}</span>
                                    <span v-for="alias in model.aliases" :key="alias" class="badge theme-info text-xs font-monospace">{{ t('ai.engine.aliasShort', { alias }) }}</span>
                                    <span v-if="model.source === 'file' && model.enabled !== false" class="badge theme-secondary text-xs">{{ t('ai.engine.fromFile') }}</span>
                                </div>
                            </td>
                            <td class="text-center">
                                <i v-if="model.task" class="fg-2" :class="TASK_ICONS[model.task]" :title="t(TASK_LABELS[model.task])" role="img" :aria-label="t(TASK_LABELS[model.task])"></i>
                            </td>
                            <td v-if="hasStartup" class="text-center">
                                <button
                                    v-if="model.loadOnStartup !== null"
                                    type="button"
                                    class="btn-icon btn-sm"
                                    :class="model.loadOnStartup ? 'fg-info' : 'fg-3'"
                                    :aria-pressed="model.loadOnStartup"
                                    :aria-label="model.loadOnStartup ? t('ai.engine.startupOn') : t('ai.engine.startupOff')"
                                    :disabled="modelBusy !== null"
                                    :title="model.loadOnStartup ? t('ai.engine.startupOnHint') : t('ai.engine.startupOffHint')"
                                    @click="setStartup(model)"
                                >
                                    <i class="fa-solid" :class="model.loadOnStartup ? 'fa-bolt' : 'fa-hourglass-half'" aria-hidden="true"></i>
                                </button>
                            </td>
                            <td v-if="hasToggle" class="text-center">
                                <button
                                    v-if="model.enabled !== null"
                                    type="button"
                                    class="btn-icon btn-sm"
                                    :class="model.enabled ? 'fg-success' : 'fg-3'"
                                    :aria-pressed="model.enabled"
                                    :aria-label="model.enabled ? t('ai.engine.modelOn') : t('ai.engine.modelOff')"
                                    :disabled="modelBusy !== null"
                                    :title="model.enabled ? t('ai.engine.modelOnHint') : t('ai.engine.modelOffHint')"
                                    @click="setModel(model)"
                                >
                                    <i class="fa-solid fa-power-off" aria-hidden="true"></i>
                                </button>
                            </td>
                            <td v-if="hasEdit" class="text-end">
                                <button
                                    v-if="model.enabled !== null"
                                    type="button"
                                    class="btn-icon btn-sm fg-2"
                                    :title="t('ai.engine.editModel')"
                                    :aria-label="t('ai.engine.editModel')"
                                    @click="modelsDialog?.open(model.name)"
                                >
                                    <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
                                </button>
                            </td>
                        </tr>
                        <tr v-if="engine.models.length === 0">
                            <td :colspan="3 + (hasStartup ? 1 : 0) + (hasToggle ? 1 : 0) + (hasEdit ? 1 : 0)" class="fg-2 text-sm">{{ t('ai.engine.noModels') }}</td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <template v-if="engine.managed">
                <div class="d-flex align-items-center">
                    <button type="button" class="btn-text btn-sm px-0" :aria-expanded="logOpen" @click="logOpen = !logOpen">
                        <i class="fa-solid me-1" :class="logOpen ? 'fa-chevron-down' : 'fa-chevron-right'" aria-hidden="true"></i>{{ logOpen ? t('ai.engine.hideLog') : t('ai.engine.showLog') }}
                    </button>
                    <button v-if="logOpen" type="button" class="btn-text btn-sm ms-auto px-0" :title="t('ai.engine.clearLogTitle')" @click="clearLog">
                        <i class="fa-solid fa-eraser me-1" aria-hidden="true"></i>{{ t('ai.engine.clearLog') }}
                    </button>
                </div>
                <template v-if="logOpen">
                    <div v-if="logError" class="alert theme-danger mt-2" role="alert">{{ logError }}</div>
                    <pre
                        ref="logBox"
                        class="engine-log text-xs bg-2 border rounded p-2 mt-2 mb-0"
                    ><template v-if="logText"><span v-for="(row, i) in logRows" :key="i" :class="row.level === 'error' ? 'fg-danger' : row.level === 'warn' ? 'fg-warning' : ''">{{ row.text }}</span></template><template v-else>{{ t('ai.engine.logEmpty') }}</template></pre>
                </template>
            </template>
        </div>
        <AudioModelsDialog v-if="engine.preset && engine.kind === 'audiocpp'" ref="modelsDialog" :engine-id="engine.id" :engine-name="engine.name" @saved="emit('changed')" />
        <EngineModelsDialog
            v-else-if="engine.preset"
            ref="modelsDialog"
            :engine-id="engine.id"
            :engine-name="engine.name"
            :kind="engine.kind"
            :plugin="engine.plugin?.id ?? null"
            @saved="emit('changed')"
        />
    </section>
</template>

<style scoped>
/* The name opens and closes the card, as its caret does. */
.engine-name {
    cursor: pointer;
}
/* An engine that is turned off: its name, badges and body faded; the switch and the buttons stay as they are. */
.engine-off .engine-dim {
    opacity: 0.5;
}
/* A model that is Off: the whole row faded, still there to turn on or to open. */
.engine-model-off {
    opacity: 0.35;
}
/* The switch columns: as narrow as their buttons, which fill them so they line up from row to row. */
.engine-col {
    width: 1%;
    min-width: 4.5rem;
}
/* The icon columns (state, task, edit): as narrow as an icon. */
.engine-col-icon {
    width: 1%;
    white-space: nowrap;
    text-align: center;
}
/* Bootstrap has no height cap for a scrolling block. */
.engine-log {
    max-height: 24rem;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-all;
}
</style>
