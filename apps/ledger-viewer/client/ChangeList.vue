<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import type { ChangeRow, CollectionsView } from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import MetaCells from './MetaCells.vue';
import type { ChangesFilter, ViewerLocation } from './location.ts';
import { ownText, type Describe, type Linker, type Translate } from './text.ts';
import { formatTime } from './typed.ts';

/**
 * The changes, newest first, a page at a time by cursor (docs/ledger-viewer.md, Changes): the host's meta columns, how
 * many records and where, and marks for an undo, a purge and a change of the collections. Filters: the host's meta
 * filters, a collection, a record, a time range.
 */
const props = withDefaults(defineProps<{ source: ViewerSource; view: CollectionsView | null; modelValue: ViewerLocation; t?: Translate; describe?: Describe; link?: Linker; reload?: number }>(), {
    t: undefined,
    describe: undefined,
    link: undefined,
    reload: 0
});
const emit = defineEmits<{ 'update:modelValue': [location: ViewerLocation] }>();

const tr = computed<Translate>(() => props.t ?? ownText);
const columns = computed(() => props.view?.options.meta.columns ?? []);
const metaFilters = computed(() => props.view?.options.meta.filters ?? []);
const collectionNames = computed(() => (props.view?.collections ?? []).filter((row) => row.n !== 1).map((row) => row.name));
const rows = ref<ChangeRow[]>([]);
const next = ref<number | null>(null);
/** The cursor the page shown was loaded with; the ones before it, to go back. */
const cursors = ref<(number | undefined)[]>([]);
let current: number | undefined;
const loading = ref(false);
const error = ref('');

const filter = computed<ChangesFilter>(() => props.modelValue.changes ?? {});
const form = ref<ChangesFilter>({});

/** A local date (`2026-12-04`) as the start of that day, or the end of it. */
function dayBound(day: string | undefined, end: boolean): string | undefined {
    if (!day) return undefined;
    const date = new Date(`${day}T${end ? '23:59:59.999' : '00:00:00'}`);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

async function load(before?: number): Promise<void> {
    loading.value = true;
    error.value = '';
    try {
        const wanted = filter.value;
        const page = await props.source.changes({
            before,
            collection: wanted.collection,
            id: wanted.id,
            meta: wanted.meta,
            since: dayBound(wanted.since, false),
            until: dayBound(wanted.until, true)
        });
        rows.value = page.rows;
        next.value = page.next;
    } catch (caught) {
        rows.value = [];
        next.value = null;
        error.value = props.describe ? props.describe(caught) : tr.value('viewer.failed');
    } finally {
        loading.value = false;
    }
}

watch(
    () => [JSON.stringify(props.modelValue.changes ?? {}), props.reload],
    () => {
        form.value = { ...filter.value, meta: { ...filter.value.meta } };
        cursors.value = [];
        current = undefined;
        void load();
    },
    { immediate: true }
);

function forward(): void {
    if (next.value === null) return;
    cursors.value.push(current);
    current = next.value;
    void load(current);
}

function back(): void {
    current = cursors.value.pop();
    void load(current);
}

function apply(): void {
    const changes: ChangesFilter = {};
    if (form.value.collection) changes.collection = form.value.collection;
    if (form.value.collection && form.value.id) changes.id = form.value.id;
    if (form.value.since) changes.since = form.value.since;
    if (form.value.until) changes.until = form.value.until;
    const meta = Object.fromEntries(Object.entries(form.value.meta ?? {}).filter(([, value]) => value));
    if (Object.keys(meta).length) changes.meta = meta;
    const location: ViewerLocation = { view: 'changes' };
    if (Object.keys(changes).length) location.changes = changes;
    emit('update:modelValue', location);
}

function clear(): void {
    emit('update:modelValue', { view: 'changes' });
}

function open(id: number): void {
    emit('update:modelValue', { ...props.modelValue, change: id });
}

function setMeta(field: string, value: string): void {
    form.value = { ...form.value, meta: { ...form.value.meta, [field]: value } };
}
</script>

<template>
    <div>
        <form class="d-flex flex-wrap align-items-center gap-2 mb-2" @submit.prevent="apply">
            <select v-model="form.collection" class="form-control form-control-sm lv-select" :aria-label="tr('changes.collections')">
                <option :value="undefined">{{ tr('changes.allCollections') }}</option>
                <option v-for="name in collectionNames" :key="name" :value="name">{{ name }}</option>
            </select>
            <span v-if="filter.id !== undefined" class="badge theme-secondary">{{ tr('changes.record', { id: filter.id, collection: filter.collection ?? '' }) }}</span>
            <input
                v-for="field in metaFilters"
                :key="field"
                :value="form.meta?.[field] ?? ''"
                type="text"
                class="form-control form-control-sm lv-meta"
                :placeholder="tr('changes.any', { field })"
                :aria-label="tr('changes.any', { field })"
                @input="setMeta(field, ($event.target as HTMLInputElement).value)"
            />
            <label class="d-flex align-items-center gap-1 text-sm m-0">
                {{ tr('changes.since') }}
                <input v-model="form.since" type="date" class="form-control form-control-sm" />
            </label>
            <label class="d-flex align-items-center gap-1 text-sm m-0">
                {{ tr('changes.until') }}
                <input v-model="form.until" type="date" class="form-control form-control-sm" />
            </label>
            <button type="submit" class="btn-subtle btn-sm">{{ tr('records.apply') }}</button>
            <button v-if="modelValue.changes" type="button" class="btn-text btn-sm" @click="clear">{{ tr('changes.clear') }}</button>
        </form>

        <div v-if="error" class="alert theme-danger text-sm">{{ error }}</div>
        <div v-else-if="loading && !rows.length" class="fg-2 text-sm">{{ tr('viewer.loading') }}</div>
        <div class="table-responsive">
            <table class="table table-sm table-hover text-sm align-middle mb-1">
                <thead>
                    <tr>
                        <th>{{ tr('changes.at') }}</th>
                        <th>{{ tr('changes.id') }}</th>
                        <th v-for="field in columns" :key="field">{{ field }}</th>
                        <th class="text-end">{{ tr('changes.records') }}</th>
                        <th>{{ tr('changes.collections') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="row in rows" :key="row.id" class="lv-row" :class="{ 'bg-2': modelValue.change === row.id }" @click="open(row.id)">
                        <td class="text-nowrap" :title="row.at ?? ''">{{ formatTime(row.at) }}</td>
                        <td class="text-nowrap">
                            <button type="button" class="btn-text btn-sm p-0 font-monospace" :aria-label="tr('changes.open', { id: row.id })" @click.stop="open(row.id)">{{ row.id }}</button>
                            <span v-if="row.undoes" class="badge theme-info ms-1">{{ tr('changes.undo', { change: row.undoes }) }}</span>
                            <span v-if="row.purge" class="badge theme-danger ms-1">{{ tr('changes.purge') }}</span>
                            <span v-if="row.system" class="badge theme-secondary ms-1">{{ tr('changes.system') }}</span>
                        </td>
                        <MetaCells :meta="row.meta" :columns="columns" :link="link" />
                        <td class="text-end">{{ row.records }}</td>
                        <td class="text-truncate lv-collections" :title="row.collections.join(', ')">{{ row.collections.join(', ') }}</td>
                    </tr>
                </tbody>
            </table>
        </div>
        <div v-if="!loading && !rows.length && !error" class="fg-2 text-sm mb-2">{{ tr('changes.empty') }}</div>
        <div class="d-flex justify-content-end gap-2">
            <button type="button" class="btn-subtle btn-sm" :disabled="!cursors.length || loading" @click="back">
                <i class="fa-solid fa-chevron-left me-1" aria-hidden="true"></i>{{ tr('records.previous') }}
            </button>
            <button type="button" class="btn-subtle btn-sm" :disabled="next === null || loading" @click="forward">
                {{ tr('changes.next') }}<i class="fa-solid fa-chevron-right ms-1" aria-hidden="true"></i>
            </button>
        </div>
    </div>
</template>

<style scoped>
.lv-row {
    cursor: pointer;
}
.lv-select {
    width: auto;
}
.lv-meta {
    width: 8rem;
}
.lv-collections {
    max-width: 20rem;
}
</style>
