<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import type { EngineListView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import EngineCard from './EngineCard.vue';
import { LIST_POLL_MS } from './common/engine.ts';

// AI → Engines (docs/engines.md): the engines in the engines file, refreshed every 2 seconds while the screen is open.

const view = ref<EngineListView | null>(null);
const loading = ref(false);
const reloading = ref(false);
const error = ref('');
const reloaded = ref(false);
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

onMounted(load);
onUnmounted(() => {
    open = false;
    clearTimeout(timer);
});
</script>

<template>
    <PageHeader :title="t('menu.item.engine')" :icon="ICONS.engine">
        <span v-if="reloaded" class="fg-success text-sm" role="status">{{ t('ai.engine.reloaded') }}</span>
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
            <EngineCard v-for="(engine, index) in view.engines" :key="engine.id" :engine="engine" :index="index" @changed="load" />
        </div>
    </template>
</template>
