<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { EngineModelInfo, EngineView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';
import AudioModelsDialog from './AudioModelsDialog.vue';
import LlamaModelsDialog from './LlamaModelsDialog.vue';
import { LOG_POLL_MS, MODEL_STATE_LABELS, STATUS_LABELS, STATUS_THEMES, TASK_LABELS, appendLog, canStart, canStop, logLines, runningFor } from './common/engine.ts';

// One engine on AI → Engines (docs/engines.md): its status, Start and Stop, a link to its settings in the configuration,
// the URLs to open or copy, its models (a llama.cpp or audio.cpp preset's can be opened to edit and turned On or Off, and a
// llama.cpp one set to load at startup, here), and its log.

const props = defineProps<{
    engine: EngineView;
    /** Its place in the `ai.engines` list of the configuration, which is where its settings are. */
    index: number;
}>();
const emit = defineEmits<{ changed: [] }>();

const busy = ref<'start' | 'stop' | null>(null);
const modelsDialog = ref<InstanceType<typeof LlamaModelsDialog> | InstanceType<typeof AudioModelsDialog> | null>(null);
/** The model whose On/Off or Startup button was just pressed, until the answer. */
const modelBusy = ref<string | null>(null);
const error = ref('');
const copied = ref<string | null>(null);

/** Whether any model has a Startup or an On/Off button: only then is there a column for it. */
const hasStartup = computed(() => props.engine.models.some((model) => model.loadOnStartup !== null));
const hasToggle = computed(() => props.engine.models.some((model) => model.enabled !== null));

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

/** Turns a preset model On or Off, as the button says. A clash with another model that is On is the error shown above. */
async function setModel(model: EngineModelInfo) {
    if (model.enabled === null) return;
    modelBusy.value = model.id;
    error.value = '';
    try {
        await api.engine.setModelEnabled(props.engine.id, model.id, !model.enabled);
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
        await api.engine.setModelStartup(props.engine.id, model.id, !model.loadOnStartup);
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        modelBusy.value = null;
        emit('changed');
    }
}

/** The theme of a model's state badge. */
function stateTheme(state: EngineModelInfo['state']): string {
    return state === 'loaded' ? 'theme-success' : state === 'failed' ? 'theme-danger' : 'theme-secondary';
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
    <section class="card" :aria-labelledby="`engine-${engine.id}`">
        <div class="card-header flex-row align-items-center flex-wrap gap-2">
            <h2 :id="`engine-${engine.id}`" class="h6 fw-semibold mb-0">{{ engine.name }}</h2>
            <span class="badge theme-secondary font-monospace">{{ engine.kind }}</span>
            <span class="badge" :class="STATUS_THEMES[engine.status]">{{ t(STATUS_LABELS[engine.status]) }}</span>
            <span v-if="engine.elsewhere" class="badge theme-warning" :title="t('ai.engine.elsewhereHint')">{{ t('ai.engine.elsewhere') }}</span>
            <span v-if="engine.outdated" class="badge theme-warning" :title="t('ai.engine.outdatedHint')">{{ t('ai.engine.outdated') }}</span>
            <span v-if="engine.autoStart" class="badge theme-info">{{ t('ai.engine.autoStart') }}</span>
            <span v-if="!engine.managed" class="badge theme-secondary" :title="t('ai.engine.notManagedHint')">{{ t('ai.engine.notManaged') }}</span>
            <div class="ms-auto d-flex gap-2">
                <RouterLink :to="{ name: 'system-config', query: { focus: `ai.engines[${index}]` } }" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('ai.engine.editSettingsTitle')">
                    <i class="fa-solid fa-gear me-1" aria-hidden="true"></i>{{ t('ai.engine.editSettings') }}
                </RouterLink>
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
            </div>
        </div>
        <div class="card-body">
            <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
            <div v-if="engine.status === 'failed' && engine.error" class="alert theme-danger" role="alert">
                {{ t(engine.error as TranslationKey) }}<span v-if="engine.exitCode !== null"> ({{ t('ai.engine.exitCode', { code: engine.exitCode }) }})</span>
            </div>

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

            <!-- The models: the name and aliases first; then, lined up in columns, what it is and its state, and its switches. -->
            <div class="table-responsive mb-2">
                <table class="table table-sm align-middle mb-0">
                    <thead>
                        <tr>
                            <th scope="col">{{ t('ai.engine.models') }}</th>
                            <th scope="col" class="text-end">
                                <span class="visually-hidden">{{ t('ai.engine.modelStatus') }}</span>
                            </th>
                            <th v-if="hasStartup" scope="col" class="text-center text-nowrap engine-col">{{ t('ai.engine.startupColumn') }}</th>
                            <th v-if="hasToggle" scope="col" class="text-center text-nowrap engine-col">{{ t('ai.engine.routerColumn') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="model in engine.models" :key="model.ref" :class="{ 'engine-model-off': model.enabled === false }">
                            <td class="ps-4">
                                <div class="d-flex flex-wrap align-items-center gap-1">
                                    <!-- A preset model opens in the dialog, at that model; the pencil says it can be edited here. -->
                                    <button
                                        v-if="model.enabled !== null"
                                        type="button"
                                        class="btn-text btn-sm p-0 font-monospace text-sm"
                                        :title="t('ai.engine.editModel')"
                                        @click="modelsDialog?.open(model.id)"
                                    >
                                        <i class="fa-solid fa-pen-to-square me-2 fg-2" aria-hidden="true"></i>{{ model.name }}
                                    </button>
                                    <span v-else class="font-monospace text-sm">{{ model.name }}</span>
                                    <span v-for="alias in model.aliases" :key="alias" class="badge theme-info text-xs font-monospace">{{ t('ai.engine.aliasShort', { alias }) }}</span>
                                </div>
                            </td>
                            <td class="text-end">
                                <div class="d-flex flex-wrap align-items-center justify-content-end gap-1">
                                    <span v-if="model.source === 'file' && model.enabled !== false" class="badge theme-secondary text-xs">{{ t('ai.engine.fromFile') }}</span>
                                    <span v-if="model.task" class="badge theme-secondary text-xs">{{ t(TASK_LABELS[model.task]) }}</span>
                                    <span v-if="model.state" class="badge text-xs" :class="stateTheme(model.state)">{{ t(MODEL_STATE_LABELS[model.state]) }}</span>
                                </div>
                            </td>
                            <td v-if="hasStartup" class="text-center">
                                <button
                                    v-if="model.loadOnStartup !== null"
                                    type="button"
                                    class="btn-sm text-nowrap w-100"
                                    :class="model.loadOnStartup ? 'btn-solid theme-info' : 'btn-outline theme-secondary'"
                                    :aria-pressed="model.loadOnStartup"
                                    :disabled="modelBusy !== null"
                                    :title="model.loadOnStartup ? t('ai.engine.startupOnHint') : t('ai.engine.startupOffHint')"
                                    @click="setStartup(model)"
                                >
                                    <i class="fa-solid me-1" :class="model.loadOnStartup ? 'fa-bolt' : 'fa-hourglass-half'" aria-hidden="true"></i
                                    >{{ model.loadOnStartup ? t('ai.engine.startupOn') : t('ai.engine.startupOff') }}
                                </button>
                            </td>
                            <td v-if="hasToggle" class="text-center">
                                <button
                                    v-if="model.enabled !== null"
                                    type="button"
                                    class="btn-sm text-nowrap w-100"
                                    :class="model.enabled ? 'btn-solid theme-success' : 'btn-outline theme-secondary'"
                                    :aria-pressed="model.enabled"
                                    :disabled="modelBusy !== null"
                                    :title="model.enabled ? t('ai.engine.modelOnHint') : t('ai.engine.modelOffHint')"
                                    @click="setModel(model)"
                                >
                                    <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ model.enabled ? t('ai.engine.modelOn') : t('ai.engine.modelOff') }}
                                </button>
                            </td>
                        </tr>
                        <tr v-if="engine.models.length === 0">
                            <td :colspan="2 + (hasStartup ? 1 : 0) + (hasToggle ? 1 : 0)" class="fg-2 text-sm">{{ t('ai.engine.noModels') }}</td>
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
                    <pre ref="logBox" class="engine-log text-xs bg-2 border rounded p-2 mt-2 mb-0"><template v-if="logText"><span v-for="(row, i) in logRows" :key="i" :class="row.level === 'error' ? 'fg-danger' : row.level === 'warn' ? 'fg-warning' : ''">{{ row.text }}</span></template><template v-else>{{ t('ai.engine.logEmpty') }}</template></pre>
                </template>
            </template>
        </div>
        <AudioModelsDialog v-if="engine.preset && engine.kind === 'audiocpp'" ref="modelsDialog" :engine-id="engine.id" :engine-name="engine.name" @saved="emit('changed')" />
        <LlamaModelsDialog v-else-if="engine.preset" ref="modelsDialog" :engine-id="engine.id" :engine-name="engine.name" @saved="emit('changed')" />
    </section>
</template>

<style scoped>
/* A model that is Off: the whole row faded, still there to turn on or to open. */
.engine-model-off {
    opacity: 0.35;
}
/* The switch columns: as narrow as their buttons, which fill them so they line up from row to row. */
.engine-col {
    width: 1%;
    min-width: 7.5rem;
}
/* Bootstrap has no height cap for a scrolling block. */
.engine-log {
    max-height: 24rem;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-all;
}
</style>
