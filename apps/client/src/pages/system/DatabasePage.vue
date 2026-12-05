<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter, type LocationQuery } from 'vue-router';
import type { CollectionsView } from '@jarvis/ledger-viewer/api';
import { CollectionList, ViewerMain, fromQuery, httpSource, toQuery, type LinkTarget, type Translate, type ViewerLocation } from '@jarvis/ledger-viewer/client';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';
import PageHeader from '../../components/PageHeader.vue';
import SidePanel from '../../components/SidePanel.vue';
import { ICONS } from '../../icons.ts';

/**
 * System → Database (docs/ledger-viewer.md): the ledger viewer on Jarvis's database, read only, its secrets masked by the
 * server. The collections are the side panel; the viewer's tabs the page. Where it is is the route's query, so back,
 * forward, a reload and a pasted link work.
 */
const route = useRoute();
const router = useRouter();

/** The viewer's requests, through Jarvis's API client: its token, its base URL and its errors. */
const source = httpSource((path, query) => api.fetch<unknown>('GET', `/system/database${path}`, undefined, { query }));
/** The package's keys are under `ledgerViewer` in en.ts. */
const tr: Translate = (key, params) => t(`ledgerViewer.${key}` as TranslationKey, params);
/** A change's conversation opens on Conversations; a change, in words with its Undo, on System → History. */
function link(target: LinkTarget): string | null {
    if ('meta' in target && target.meta === 'conversationId' && typeof target.value === 'number') return router.resolve({ name: 'assistant-conversation', params: { id: String(target.value) } }).href;
    if ('change' in target) return router.resolve({ name: 'system-change', query: { change: String(target.change) } }).href;
    return null;
}

const view = ref<CollectionsView | null>(null);
const error = ref('');
const reload = ref(0);

function plain(query: LocationQuery): Record<string, string | undefined> {
    return Object.fromEntries(Object.entries(query).map(([key, value]) => [key, typeof value === 'string' ? value : undefined]));
}
const location = computed<ViewerLocation>(() => fromQuery(plain(route.query)));

function go(next: ViewerLocation): void {
    void router.push({ name: 'system-database', query: toQuery(next) });
}

async function load(): Promise<void> {
    error.value = '';
    try {
        view.value = await source.collections();
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

function refresh(): void {
    reload.value++;
    void load();
}

onMounted(load);
</script>

<template>
    <PageHeader :title="t('system.database.title')" :icon="ICONS.database">
        <button type="button" class="btn-text btn-icon btn-sm" :title="t('system.database.refresh')" :aria-label="t('system.database.refresh')" @click="refresh">
            <i class="fa-solid fa-rotate" aria-hidden="true"></i>
        </button>
    </PageHeader>

    <p class="fg-2 text-sm mb-2">{{ t('system.database.lead') }}</p>
    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <ViewerMain :model-value="location" :source="source" :view="view" :t="tr" :describe="errorMessage" :link="link" :reload="reload" @update:model-value="go" />

    <SidePanel :title="t('system.database.collections')">
        <CollectionList :model-value="location" :view="view" :t="tr" @update:model-value="go" />
    </SidePanel>
</template>
