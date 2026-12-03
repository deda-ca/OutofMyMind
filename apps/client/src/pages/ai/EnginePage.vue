<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import type { EngineListView, EngineView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import EngineCard from './EngineCard.vue';
import EngineDialog from './EngineDialog.vue';
import { LIST_POLL_MS } from './common/engine.ts';
import { forgetEngine, setEnginesCollapsed } from './common/engine-collapse.ts';

// AI → Engines (docs/engines.md): the engines in the config file, refreshed every 2 seconds while the screen is open, and
// the dialog that adds or edits one.

const view = ref<EngineListView | null>(null);
const loading = ref(false);
const reloading = ref(false);
const error = ref('');
const reloaded = ref(false);
/** What was just done (saved, deleted), shown for a moment. */
const notice = ref('');
const dialog = ref<InstanceType<typeof EngineDialog> | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let open = true;

async function load() {
    clearTimeout(timer);
    loading.value = true;
    try {
        view.value = await api.engine.list();
        error.value = '';
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        loading.value = false;
        if (open) timer = setTimeout(() => void load(), LIST_POLL_MS);
    }
}

async function reload() {
    reloading.value = true;
    reloaded.value = false;
    try {
        const { issues } = await api.engine.reload();
        reloaded.value = !issues.some((issue) => issue.level === 'error');
        setTimeout(() => (reloaded.value = false), 2500);
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        reloading.value = false;
        await load();
    }
}

function openDialog(engine: EngineView | null) {
    void dialog.value?.open(engine, view.value?.engines.map((item) => item.id) ?? []);
}

function done(message: string) {
    notice.value = message;
    setTimeout(() => {
        if (notice.value === message) notice.value = '';
    }, 3000);
    void load();
}

function deleted(id: string, message: string) {
    forgetEngine(id);
    done(message);
}

function collapseAll(collapse: boolean) {
    setEnginesCollapsed(view.value?.engines.map((engine) => engine.id) ?? [], collapse);
}

onMounted(load);
onUnmounted(() => {
    open = false;
    clearTimeout(timer);
});
</script>

<template>
    <PageHeader :title="t('menu.item.engine')" :icon="ICONS.engine">
        <span v-if="reloaded" class="fg-success text-sm" role="status">{{ t('ai.engine.reloaded') }}</span>
        <span v-if="notice" class="fg-success text-sm" role="status">{{ notice }}</span>
        <button type="button" class="btn-solid theme-primary btn-sm text-nowrap" :title="t('ai.engine.addTitle')" @click="openDialog(null)">
            <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('ai.engine.add') }}
        </button>
        <template v-if="view && view.engines.length > 0">
            <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" @click="collapseAll(false)">
                <i class="fa-solid fa-angles-down me-1" aria-hidden="true"></i>{{ t('ai.engine.expandAll') }}
            </button>
            <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" @click="collapseAll(true)">
                <i class="fa-solid fa-angles-up me-1" aria-hidden="true"></i>{{ t('ai.engine.collapseAll') }}
            </button>
        </template>
        <RouterLink :to="{ name: 'system-config', query: { focus: 'ai.engines' } }" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('ai.engine.editAllTitle')">
            <i class="fa-solid fa-gear me-1" aria-hidden="true"></i>{{ t('ai.engine.editAll') }}
        </RouterLink>
        <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="reloading" :title="t('ai.engine.reloadTitle')" @click="reload">
            <i class="fa-solid fa-file-arrow-up me-1" :class="{ 'fa-fade': reloading }" aria-hidden="true"></i>{{ t('ai.engine.reload') }}
        </button>
    </PageHeader>

    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <p v-if="loading && !view" class="fg-2">{{ t('ai.engine.loading') }}</p>

    <template v-if="view">
        <p class="fg-2 text-sm mb-3">
            {{ t('ai.engine.file') }}: <span class="font-monospace text-break">{{ view.file }}</span>
            <br />
            <template v-if="view.gateway">
                {{ t('ai.engine.gateway') }}: <span class="font-monospace text-break">{{ view.gateway.url }}</span> ·
                {{ t(view.gateway.network ? 'ai.engine.gatewayNetwork' : 'ai.engine.gatewayLocal') }}<template v-if="view.gateway.keyRequired"> · {{ t('ai.engine.gatewayKey') }}</template>
            </template>
            <span v-else :title="t('ai.engine.gatewayOffHint')">{{ t('ai.engine.gatewayOff') }}</span>
        </p>

        <div v-if="view.issues.length > 0" class="alert" :class="view.issues.some((issue) => issue.level === 'error') ? 'theme-danger' : 'theme-warning'" role="alert">
            <div class="fw-semibold">{{ t('ai.engine.issues') }}</div>
            <ul class="mb-0">
                <li v-for="(issue, index) in view.issues" :key="index">
                    <span v-if="issue.path" class="font-monospace">{{ issue.path }}</span><span v-if="issue.path">: </span>{{ issue.message }}
                </li>
            </ul>
            <div v-if="view.issues.some((issue) => issue.level === 'error')" class="mt-1 text-sm">{{ t('ai.engine.issuesKept') }}</div>
        </div>

        <p v-if="view.engines.length === 0" class="fg-2">{{ t('ai.engine.noEngines') }}</p>

        <div class="d-grid gap-3">
            <EngineCard
                v-for="(engine, index) in view.engines"
                :key="engine.id"
                :engine="engine"
                :index="index"
                @changed="load"
                @edit="openDialog"
                @deleted="(message) => deleted(engine.id, message)"
            />
        </div>
    </template>
    <EngineDialog ref="dialog" @saved="done" />
</template>
