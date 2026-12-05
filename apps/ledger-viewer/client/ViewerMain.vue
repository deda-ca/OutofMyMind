<script setup lang="ts">
import { computed } from 'vue';

import type { CollectionsView } from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import ChangeList from './ChangeList.vue';
import ChangeView from './ChangeView.vue';
import CollectionList from './CollectionList.vue';
import HealthView from './HealthView.vue';
import RecordTable from './RecordTable.vue';
import RecordView from './RecordView.vue';
import SchemaView from './SchemaView.vue';
import type { ViewerLocation, ViewerView } from './location.ts';
import { ownText, type Describe, type Linker, type Translate } from './text.ts';

/**
 * The viewer's page part: its tabs (Overview, Records, Changes, Schema, Health) and what each shows for the location. A
 * host puts the collections (`CollectionList`) where it likes, and this beside them; `LedgerViewer` does both.
 */
const props = withDefaults(defineProps<{ source: ViewerSource; view: CollectionsView | null; modelValue: ViewerLocation; t?: Translate; describe?: Describe; link?: Linker; reload?: number }>(), {
    t: undefined,
    describe: undefined,
    link: undefined,
    reload: 0
});
const emit = defineEmits<{ 'update:modelValue': [location: ViewerLocation] }>();

const tr = computed<Translate>(() => props.t ?? ownText);
const location = computed({ get: () => props.modelValue, set: (next: ViewerLocation) => emit('update:modelValue', next) });

const TABS: { view: ViewerView; label: string; needs?: 'collection' }[] = [
    { view: 'overview', label: 'viewer.overview' },
    { view: 'records', label: 'viewer.records', needs: 'collection' },
    { view: 'changes', label: 'viewer.changes' },
    { view: 'schema', label: 'viewer.schema' },
    { view: 'health', label: 'viewer.health' }
];

function tab(view: ViewerView): void {
    const collection = props.modelValue.collection;
    if (view === 'records' || view === 'schema') emit('update:modelValue', collection ? { view, collection } : { view });
    else if (view === 'changes') emit('update:modelValue', collection ? { view, changes: { collection } } : { view });
    else emit('update:modelValue', { view });
}
</script>

<template>
    <div>
        <ul class="nav nav-tabs mb-3">
            <template v-for="item in TABS" :key="item.view">
                <li v-if="item.needs !== 'collection' || modelValue.collection" class="nav-item">
                    <button type="button" class="nav-link" :class="{ active: modelValue.view === item.view }" @click="tab(item.view)">
                        {{ tr(item.label) }}<span v-if="item.needs === 'collection'" class="fg-2 ms-1 font-monospace text-sm">{{ modelValue.collection }}</span>
                    </button>
                </li>
            </template>
        </ul>

        <CollectionList v-if="modelValue.view === 'overview'" v-model="location" :view="view" mode="table" :t="t" />

        <template v-else-if="modelValue.view === 'records'">
            <p v-if="!modelValue.collection" class="fg-2 text-sm">{{ tr('viewer.chooseCollection') }}</p>
            <template v-else>
                <RecordTable v-model="location" :source="source" :view="view" :t="t" :describe="describe" :reload="reload" />
                <RecordView v-if="modelValue.id !== undefined" v-model="location" :source="source" :view="view" :t="t" :describe="describe" :link="link" :reload="reload" />
            </template>
        </template>

        <template v-else-if="modelValue.view === 'changes'">
            <ChangeList v-model="location" :source="source" :view="view" :t="t" :describe="describe" :link="link" :reload="reload" />
            <ChangeView v-if="modelValue.change !== undefined" v-model="location" :source="source" :view="view" :t="t" :describe="describe" :link="link" :reload="reload" />
        </template>

        <SchemaView v-else-if="modelValue.view === 'schema'" v-model="location" :source="source" :view="view" :t="t" :describe="describe" :link="link" :reload="reload" />

        <HealthView v-else-if="modelValue.view === 'health'" :source="source" :view="view" :t="t" :describe="describe" :reload="reload" />
    </div>
</template>
