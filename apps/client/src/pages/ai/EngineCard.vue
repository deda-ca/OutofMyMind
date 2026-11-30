<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { EngineView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';
import { LOG_POLL_MS, MODEL_STATE_LABELS, STATUS_LABELS, STATUS_THEMES, TASK_LABELS, appendLog, canStart, canStop, runningFor } from './common/engine.ts';

// One engine on AI → Engines (docs/engines.md): its status, Start and Stop, the URLs to copy, its models, and its log.

const props = defineProps<{ engine: EngineView }>();
const emit = defineEmits<{ changed: [] }>();

const busy = ref<'start' | 'stop' | null>(null);
const error = ref('');
const copied = ref<string | null>(null);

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
const logBox = ref<HTMLElement | null>(null);
let logOffset: number | undefined;
let logTimer: ReturnType<typeof setTimeout> | undefined;

function resetLog() {
    logText.value = '';
    logOffset = undefined;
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
                <button v-if="canStart(engine)" type="button" class="btn-solid theme-primary btn-sm text-nowrap" :disabled="busy !== null" @click="act('start')">
                    <i class="fa-solid fa-play me-1" aria-hidden="true"></i>{{ busy === 'start' ? t('ai.engine.starting') : t('ai.engine.start') }}
                </button>
                <button v-if="canStop(engine)" type="button" class="btn-outline theme-danger btn-sm text-nowrap" :disabled="busy !== null" @click="act('stop')">
                    <i class="fa-solid fa-stop me-1" aria-hidden="true"></i>{{ busy === 'stop' ? t('ai.engine.stopping') : t('ai.engine.stop') }}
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
                        <td class="d-flex align-items-center gap-2">
                            <span class="font-monospace text-sm text-break">{{ engine.urls[api] }}</span>
                            <button
                                type="button"
                                class="btn-icon btn-sm"
                                :aria-label="t('ai.engine.copy')"
                                :title="copied === engine.urls[api] ? t('ai.engine.copied') : t('ai.engine.copy')"
                                @click="copy(engine.urls[api]!)"
                            >
                                <i class="fa-solid" :class="copied === engine.urls[api] ? 'fa-check fg-success' : 'fa-copy'" aria-hidden="true"></i>
                            </button>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row" class="text-nowrap">{{ t('ai.engine.models') }}</th>
                        <td>
                            <ul v-if="engine.models.length > 0" class="list-unstyled mb-0">
                                <li v-for="model in engine.models" :key="model.ref" class="d-flex flex-wrap align-items-center gap-1">
                                    <span class="font-monospace text-sm">{{ model.name }}</span>
                                    <span v-if="model.task" class="badge theme-secondary text-xs">{{ t(TASK_LABELS[model.task]) }}</span>
                                    <span
                                        v-if="model.state"
                                        class="badge text-xs"
                                        :class="model.state === 'loaded' ? 'theme-success' : model.state === 'failed' ? 'theme-danger' : 'theme-secondary'"
                                        >{{ t(MODEL_STATE_LABELS[model.state]) }}</span
                                    >
                                    <span v-if="model.source === 'file'" class="fg-2 text-xs">{{ t('ai.engine.fromFile') }}</span>
                                </li>
                            </ul>
                            <span v-else class="fg-2 text-sm">{{ t('ai.engine.noModels') }}</span>
                        </td>
                    </tr>
                </tbody>
            </table>

            <template v-if="engine.managed">
                <button type="button" class="btn-text btn-sm px-0" :aria-expanded="logOpen" @click="logOpen = !logOpen">
                    <i class="fa-solid me-1" :class="logOpen ? 'fa-chevron-down' : 'fa-chevron-right'" aria-hidden="true"></i>{{ logOpen ? t('ai.engine.hideLog') : t('ai.engine.showLog') }}
                </button>
                <template v-if="logOpen">
                    <div v-if="logError" class="alert theme-danger mt-2" role="alert">{{ logError }}</div>
                    <pre ref="logBox" class="engine-log text-xs bg-2 border rounded p-2 mt-2 mb-0">{{ logText || t('ai.engine.logEmpty') }}</pre>
                </template>
            </template>
        </div>
    </section>
</template>

<style scoped>
/* Bootstrap has no height cap for a scrolling block. */
.engine-log {
    max-height: 24rem;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-all;
}
</style>
