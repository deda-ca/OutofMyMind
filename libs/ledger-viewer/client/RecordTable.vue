<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import type { CollectionsView, RecordFilter, RecordsPage } from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import type { ViewerLocation } from './location.ts';
import { readPreviews, writePreviews } from './preferences.ts';
import { ownText, type Describe, type Translate } from './text.ts';
import { formatBytes, formatTime } from './typed.ts';

/**
 * A collection's records, a page at a time by cursor (docs/ledger-viewer.md, Records): each row its header from the
 * index, a click opens it; one filter; previews a switch, off by default, remembered in this browser.
 */
const props = withDefaults(defineProps<{ source: ViewerSource; view: CollectionsView | null; modelValue: ViewerLocation; t?: Translate; describe?: Describe; reload?: number }>(), {
    t: undefined,
    describe: undefined,
    reload: 0
});
const emit = defineEmits<{ 'update:modelValue': [location: ViewerLocation] }>();

const tr = computed<Translate>(() => props.t ?? ownText);
const collection = computed(() => props.view?.collections.find((row) => row.name === props.modelValue.collection) ?? null);
const page = ref<RecordsPage | null>(null);
const loading = ref(false);
const error = ref('');
const previewsAllowed = computed(() => props.view?.options.previews ?? false);
const previews = ref(readPreviews());

type Kind = RecordFilter['kind'];
const kind = ref<Kind>('none');
const field = ref('');
const value = ref('');
const sortField = ref('');

function syncForm(): void {
    const filter = props.modelValue.filter ?? { kind: 'none' };
    kind.value = filter.kind;
    field.value = filter.kind === 'field' ? filter.field : '';
    value.value = filter.kind === 'field' ? filter.value : filter.kind === 'contains' ? filter.text : filter.kind === 'id' ? String(filter.id) : filter.kind === 'parent' ? String(filter.parent) : '';
    sortField.value = props.modelValue.sort ?? '';
}

function describeError(caught: unknown): string {
    return props.describe ? props.describe(caught) : tr.value('viewer.failed');
}

async function load(cursor: { after?: number; before?: number } = {}): Promise<void> {
    const name = props.modelValue.collection;
    if (!name) return;
    loading.value = true;
    error.value = '';
    try {
        page.value = await props.source.records(name, {
            filter: props.modelValue.filter,
            order: props.modelValue.order,
            sort: props.modelValue.sort,
            previews: previewsAllowed.value && previews.value,
            ...cursor
        });
    } catch (caught) {
        page.value = null;
        error.value = describeError(caught);
    } finally {
        loading.value = false;
    }
}

watch(
    () => [props.modelValue.collection, JSON.stringify(props.modelValue.filter ?? null), props.modelValue.order, props.modelValue.sort, props.reload, previews.value],
    () => {
        syncForm();
        void load();
    },
    { immediate: true }
);

function setPreviews(on: boolean): void {
    previews.value = on;
    writePreviews(on);
}

function apply(): void {
    let filter: RecordFilter | undefined;
    const text = value.value.trim();
    const id = Number(text);
    if (kind.value === 'id' && Number.isSafeInteger(id) && id > 0) filter = { kind: 'id', id };
    if (kind.value === 'parent' && Number.isSafeInteger(id) && id > 0) filter = { kind: 'parent', parent: id };
    if (kind.value === 'deleted') filter = { kind: 'deleted' };
    if (kind.value === 'field' && field.value.trim()) filter = { kind: 'field', field: field.value.trim(), value: value.value };
    if (kind.value === 'contains' && text) filter = { kind: 'contains', text };
    const next: ViewerLocation = { ...props.modelValue, filter, sort: sortField.value.trim() || undefined, id: undefined };
    if (!filter) delete next.filter;
    if (!next.sort) delete next.sort;
    delete next.id;
    emit('update:modelValue', next);
}

function clear(): void {
    const next: ViewerLocation = { ...props.modelValue };
    delete next.filter;
    delete next.sort;
    delete next.id;
    emit('update:modelValue', next);
}

function setOrder(order: 'asc' | 'desc'): void {
    emit('update:modelValue', { ...props.modelValue, order });
}

function open(id: number): void {
    emit('update:modelValue', { ...props.modelValue, id });
}

const order = computed(() => props.modelValue.order ?? 'desc');
const needsValue = computed(() => kind.value === 'id' || kind.value === 'parent' || kind.value === 'field' || kind.value === 'contains');
</script>

<template>
    <div>
        <form class="d-flex flex-wrap align-items-center gap-2 mb-2" @submit.prevent="apply">
            <select v-model="kind" class="form-control form-control-sm lv-kind" :aria-label="tr('records.filter')">
                <option value="none">{{ tr('records.filterNone') }}</option>
                <option value="id">{{ tr('records.filterId') }}</option>
                <option v-if="collection?.parent" value="parent">{{ tr('records.filterParent') }}</option>
                <option value="field">{{ tr('records.filterField') }}</option>
                <option value="contains">{{ tr('records.filterContains') }}</option>
                <option value="deleted">{{ tr('records.filterDeleted') }}</option>
            </select>
            <input
                v-if="kind === 'field'"
                v-model="field"
                type="text"
                class="form-control form-control-sm lv-input"
                :placeholder="tr('records.fieldPlaceholder')"
                :aria-label="tr('records.fieldPlaceholder')"
            />
            <input
                v-if="needsValue"
                v-model="value"
                type="text"
                class="form-control form-control-sm lv-input"
                :placeholder="tr(kind === 'contains' ? 'records.textPlaceholder' : kind === 'field' ? 'records.valuePlaceholder' : 'records.idPlaceholder')"
                :aria-label="tr(kind === 'contains' ? 'records.textPlaceholder' : kind === 'field' ? 'records.valuePlaceholder' : 'records.idPlaceholder')"
            />
            <input
                v-if="collection?.load === 'start'"
                v-model="sortField"
                type="text"
                class="form-control form-control-sm lv-sort"
                :placeholder="tr('records.sortById')"
                :aria-label="tr('records.sortBy')"
                :title="tr('records.sortHint')"
            />
            <button type="submit" class="btn-subtle btn-sm">{{ tr('records.apply') }}</button>
            <button v-if="modelValue.filter || modelValue.sort" type="button" class="btn-text btn-sm" @click="clear">{{ tr('records.clear') }}</button>
            <div class="btn-group btn-group-sm" role="group">
                <button type="button" class="btn-outline theme-secondary btn-sm" :class="{ active: order === 'desc' }" @click="setOrder('desc')">{{ tr('records.newest') }}</button>
                <button type="button" class="btn-outline theme-secondary btn-sm" :class="{ active: order === 'asc' }" @click="setOrder('asc')">{{ tr('records.oldest') }}</button>
            </div>
            <label v-if="previewsAllowed" class="d-flex align-items-center gap-2 text-sm text-nowrap m-0 ms-auto" :title="tr('records.previewsHint')">
                <span class="switch"><input :checked="previews" type="checkbox" role="switch" @change="setPreviews(($event.target as HTMLInputElement).checked)" /></span>{{ tr('records.previews') }}
            </label>
        </form>

        <div v-if="error" class="alert theme-danger text-sm">{{ error }}</div>
        <div v-else-if="loading && !page" class="fg-2 text-sm">{{ tr('viewer.loading') }}</div>
        <template v-if="page">
            <div v-if="page.scanned !== undefined" class="d-flex align-items-center gap-2 text-sm fg-2 mb-1">
                {{ tr('records.scanned', { scanned: page.scanned, total: page.total, found: page.rows.length }) }}
                <button v-if="page.more && page.next !== null" type="button" class="btn-subtle btn-sm" @click="load({ after: page.next })">{{ tr('records.goOn') }}</button>
            </div>
            <div class="table-responsive">
                <table class="table table-sm table-hover text-sm align-middle mb-1">
                    <thead>
                        <tr>
                            <th>{{ tr('records.id') }}</th>
                            <th class="text-end">{{ tr('records.v') }}</th>
                            <th>{{ tr('records.changed') }}</th>
                            <th class="text-end">{{ tr('records.bytes') }}</th>
                            <th v-if="collection?.parent">{{ tr('records.parent') }}</th>
                            <th v-if="previewsAllowed && previews">{{ tr('records.preview') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="row in page.rows" :key="row.id" class="lv-row" :class="{ 'bg-2': modelValue.id === row.id }" @click="open(row.id)">
                            <td class="font-monospace">
                                <button type="button" class="btn-text btn-sm p-0 font-monospace" :aria-label="tr('records.open', { id: row.id })" @click.stop="open(row.id)">{{ row.id }}</button>
                                <span v-if="row.deleted" class="badge theme-danger ms-1">{{ tr('records.deleted') }}</span>
                            </td>
                            <td class="text-end">{{ row.v }}</td>
                            <td class="text-nowrap" :title="row.at ?? ''">{{ formatTime(row.at) }}</td>
                            <td class="text-end text-nowrap">{{ formatBytes(row.bytes) }}</td>
                            <td v-if="collection?.parent" class="font-monospace">{{ row.parent ?? '' }}</td>
                            <td v-if="previewsAllowed && previews" class="font-monospace text-truncate lv-preview" :title="row.preview">{{ row.preview }}</td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <div v-if="!page.rows.length" class="fg-2 text-sm mb-2">{{ tr('records.empty') }}</div>
            <div class="d-flex align-items-center gap-2 text-sm">
                <span class="fg-2">{{ tr('records.count', { shown: page.rows.length, total: page.total }) }}</span>
                <div class="ms-auto d-flex gap-2">
                    <button type="button" class="btn-subtle btn-sm" :disabled="page.prev === null || loading" @click="load({ before: page.prev ?? undefined })">
                        <i class="fa-solid fa-chevron-left me-1" aria-hidden="true"></i>{{ tr('records.previous') }}
                    </button>
                    <button v-if="page.scanned === undefined" type="button" class="btn-subtle btn-sm" :disabled="page.next === null || loading" @click="load({ after: page.next ?? undefined })">
                        {{ tr('records.next') }}<i class="fa-solid fa-chevron-right ms-1" aria-hidden="true"></i>
                    </button>
                </div>
            </div>
        </template>
    </div>
</template>

<style scoped>
.lv-row {
    cursor: pointer;
}
.lv-kind {
    width: auto;
}
.lv-input {
    width: 12rem;
}
.lv-sort {
    width: 8rem;
}
.lv-preview {
    max-width: 32rem;
}
</style>
