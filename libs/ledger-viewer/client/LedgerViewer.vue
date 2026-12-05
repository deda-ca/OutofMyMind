<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

import type { CollectionsView } from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import CollectionList from './CollectionList.vue';
import ViewerMain from './ViewerMain.vue';
import { fromHash, toHash, type ViewerLocation } from './location.ts';
import { ownText, type Describe, type Linker, type Translate } from './text.ts';

/**
 * All of the viewer in one, for a project with no layout of its own: the collections beside the page, where it is kept
 * in the URL's hash (back, forward, a reload and a pasted link work).
 */
const props = withDefaults(defineProps<{ source: ViewerSource; t?: Translate; describe?: Describe; link?: Linker }>(), { t: undefined, describe: undefined, link: undefined });

const tr = computed<Translate>(() => props.t ?? ownText);
const view = ref<CollectionsView | null>(null);
const error = ref('');
const reload = ref(0);
const location = ref<ViewerLocation>(fromHash(globalThis.location?.hash ?? ''));

async function load(): Promise<void> {
    error.value = '';
    try {
        view.value = await props.source.collections();
    } catch (caught) {
        error.value = props.describe ? props.describe(caught) : tr.value('viewer.failed');
    }
}

function refresh(): void {
    reload.value++;
    void load();
}

function go(next: ViewerLocation): void {
    location.value = next;
    if (globalThis.location) globalThis.location.hash = toHash(next);
}

function fromUrl(): void {
    location.value = fromHash(globalThis.location?.hash ?? '');
}

onMounted(() => {
    void load();
    globalThis.addEventListener?.('hashchange', fromUrl);
});
onBeforeUnmount(() => globalThis.removeEventListener?.('hashchange', fromUrl));
</script>

<template>
    <div class="d-flex gap-3">
        <aside class="lv-aside border-end flex-shrink-0">
            <div class="d-flex align-items-center px-2 py-1">
                <span class="fw-semibold">{{ tr('collections.title') }}</span>
                <button type="button" class="btn-text btn-icon btn-sm ms-auto" :title="tr('viewer.refresh')" :aria-label="tr('viewer.refresh')" @click="refresh">
                    <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                </button>
            </div>
            <CollectionList :model-value="location" :view="view" :t="t" @update:model-value="go" />
        </aside>
        <main class="flex-grow-1 min-w-0">
            <div v-if="error" class="alert theme-danger text-sm">{{ error }}</div>
            <ViewerMain :model-value="location" :source="source" :view="view" :t="t" :describe="describe" :link="link" :reload="reload" @update:model-value="go" />
        </main>
    </div>
</template>

<style scoped>
.lv-aside {
    width: 18rem;
}
</style>
