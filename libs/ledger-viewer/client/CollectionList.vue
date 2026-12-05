<script setup lang="ts">
import { computed, ref } from 'vue';

import type { CollectionRow, CollectionsView } from '../api/index.ts';
import type { ViewerLocation } from './location.ts';
import { ownText, type Translate } from './text.ts';
import { formatBytes, formatNumber } from './typed.ts';

/**
 * The collections (docs/ledger-viewer.md, Collections): a list by number with counts and marks (`list`, for a panel),
 * or the overview table (`table`). Choosing collection 0 opens the schemas, 1 the changes, any other its records.
 */
const props = withDefaults(defineProps<{ view: CollectionsView | null; modelValue: ViewerLocation; mode?: 'list' | 'table'; t?: Translate }>(), { mode: 'list', t: undefined });
const emit = defineEmits<{ 'update:modelValue': [location: ViewerLocation] }>();

const tr = computed<Translate>(() => props.t ?? ownText);
const search = ref('');
const rows = computed(() => {
    const text = search.value.trim().toLowerCase();
    return (props.view?.collections ?? []).filter((row) => !text || row.name.toLowerCase().includes(text) || String(row.n) === text);
});
const wanted = computed(() => {
    const file = props.view?.file;
    return file && file.size ? Math.round((file.wanted / file.size) * 100) : 100;
});

function choose(row: CollectionRow): void {
    if (row.n === 0) emit('update:modelValue', { view: 'schema' });
    else if (row.n === 1) emit('update:modelValue', { view: 'changes' });
    else emit('update:modelValue', { view: 'records', collection: row.name });
}

/** What a collection keeps of its history: all, none, or the days. */
function historyText(row: CollectionRow): string {
    if (row.history === 'none') return tr.value('collections.noHistory');
    return typeof row.history === 'object' ? tr.value('collections.days', { days: row.history.days }) : tr.value('collections.forever');
}

function active(row: CollectionRow): boolean {
    const location = props.modelValue;
    if (row.n === 1) return location.view === 'changes' && !location.changes?.collection;
    if (row.n === 0) return location.view === 'schema' && !location.collection;
    return location.collection === row.name && (location.view === 'records' || location.view === 'schema');
}
</script>

<template>
    <div v-if="mode === 'list'" class="d-flex flex-column">
        <div class="p-2">
            <input v-model="search" type="search" class="form-control form-control-sm" :placeholder="tr('collections.filter')" :aria-label="tr('collections.filter')" />
        </div>
        <div class="list-group list-group-flush">
            <button
                v-for="row in rows"
                :key="row.n"
                type="button"
                class="list-group-item list-group-item-action d-flex align-items-center gap-2 text-sm py-1"
                :class="{ active: active(row) }"
                :title="row.name"
                @click="choose(row)"
            >
                <span class="fg-3 text-end lv-n">{{ row.n }}</span>
                <span class="text-truncate">{{ row.name }}</span>
                <i v-if="row.masked" class="fa-solid fa-lock fg-3" :title="tr('collections.masked')" :aria-label="tr('collections.masked')"></i>
                <i v-if="row.kind !== 'system' && row.history !== 'none'" class="fa-solid fa-clock-rotate-left fg-3" :title="historyText(row)" :aria-label="historyText(row)"></i>
                <span v-if="row.kind !== 'system'" class="fg-3 text-xs" :title="tr(row.load === 'start' ? 'collections.start' : 'collections.demand')">{{ row.load === 'start' ? 'S' : 'D' }}</span>
                <span class="ms-auto fg-2">{{ formatNumber(row.documents) }}</span>
            </button>
            <div v-if="!rows.length" class="p-2 fg-2 text-sm">{{ tr('collections.empty') }}</div>
        </div>
        <div v-if="view" class="p-2 fg-2 text-xs border-top">
            <div>{{ tr('collections.file', { size: formatBytes(view.file.size), wanted }) }}</div>
            <div>
                <i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i> {{ tr('collections.keyHistory') }} · {{ tr('collections.keyStart') }} ·
                <i class="fa-solid fa-lock" aria-hidden="true"></i> {{ tr('collections.keyMasked') }}
            </div>
        </div>
    </div>

    <div v-else class="table-responsive">
        <table class="table table-sm table-hover text-sm align-middle">
            <thead>
                <tr>
                    <th class="text-end">{{ tr('collections.number') }}</th>
                    <th>{{ tr('collections.name') }}</th>
                    <th>{{ tr('collections.kind') }}</th>
                    <th>{{ tr('collections.rules') }}</th>
                    <th>{{ tr('collections.parent') }}</th>
                    <th class="text-end">{{ tr('collections.version') }}</th>
                    <th class="text-end">{{ tr('collections.documents') }}</th>
                    <th class="text-end">{{ tr('collections.versions') }}</th>
                    <th class="text-end">{{ tr('collections.size') }}</th>
                    <th class="text-end">{{ tr('collections.historySize') }}</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="row in rows" :key="row.n" class="lv-row" @click="choose(row)">
                    <td class="text-end fg-3">{{ row.n }}</td>
                    <td>
                        <button type="button" class="btn-text btn-sm p-0" @click.stop="choose(row)">{{ row.name }}</button>
                        <i v-if="row.masked" class="fa-solid fa-lock fg-3 ms-1" :title="tr('collections.masked')" :aria-label="tr('collections.masked')"></i>
                    </td>
                    <td>{{ row.kind === 'system' ? tr('viewer.system') : row.kind }}</td>
                    <td>
                        <template v-if="row.kind !== 'system'">{{ historyText(row) }}, {{ tr(row.load === 'start' ? 'collections.start' : 'collections.demand') }}</template>
                    </td>
                    <td>
                        <button v-if="row.parent" type="button" class="btn-text btn-sm p-0" @click.stop="emit('update:modelValue', { view: 'records', collection: row.parent.collection })">
                            {{ row.parent.field }} → {{ row.parent.collection }}
                        </button>
                    </td>
                    <td class="text-end">
                        <button v-if="row.kind !== 'system'" type="button" class="btn-text btn-sm p-0" @click.stop="emit('update:modelValue', { view: 'schema', collection: row.name })">
                            v{{ row.version }}
                        </button>
                    </td>
                    <td class="text-end">
                        {{ formatNumber(row.documents) }}
                        <div v-if="row.deleted" class="fg-3 text-xs">{{ tr('collections.deletedCount', { count: formatNumber(row.deleted) }) }}</div>
                    </td>
                    <td class="text-end">{{ formatNumber(row.versions) }}</td>
                    <td class="text-end">{{ formatBytes(row.currentBytes) }}</td>
                    <td class="text-end">{{ formatBytes(row.historyBytes) }}</td>
                </tr>
            </tbody>
        </table>
    </div>
</template>

<style scoped>
.lv-n {
    min-width: 1.75rem;
}
.lv-row {
    cursor: pointer;
}
</style>
