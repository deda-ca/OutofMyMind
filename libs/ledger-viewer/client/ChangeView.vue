<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import type { ChangeRecordRow, ChangeView, CollectionsView } from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import DiffView from './DiffView.vue';
import JsonTree from './JsonTree.vue';
import type { ViewerLocation } from './location.ts';
import { ownText, type Describe, type Linker, type Translate } from './text.ts';
import { formatTime } from './typed.ts';

/**
 * A change (docs/ledger-viewer.md, Changes): its meta, and each record it wrote, 50 at a time, as a diff of before and
 * after (an insert its value after, a delete its value before); a purge its ids. Linked to each record, and to the host's
 * places (History, a conversation) when the host links them.
 */
const props = withDefaults(defineProps<{ source: ViewerSource; view: CollectionsView | null; modelValue: ViewerLocation; t?: Translate; describe?: Describe; link?: Linker; reload?: number }>(), {
    t: undefined,
    describe: undefined,
    link: undefined,
    reload: 0
});
const emit = defineEmits<{ 'update:modelValue': [location: ViewerLocation] }>();

const tr = computed<Translate>(() => props.t ?? ownText);
const change = ref<ChangeView | null>(null);
const records = ref<ChangeRecordRow[]>([]);
const error = ref('');

async function load(after?: number): Promise<void> {
    const id = props.modelValue.change;
    if (id === undefined) return;
    error.value = '';
    try {
        const page = await props.source.change(id, { after });
        change.value = page;
        records.value = after ? [...records.value, ...page.records] : page.records;
    } catch (caught) {
        change.value = null;
        error.value = props.describe ? props.describe(caught) : tr.value('viewer.failed');
    }
}

watch(
    () => [props.modelValue.change, props.reload],
    () => void load(),
    { immediate: true }
);

const historyHref = computed(() => (change.value && props.link ? props.link({ change: change.value.change.id }) : null));

function metaHref(field: string, value: unknown): string | null {
    return props.link ? props.link({ meta: field, value }) : null;
}

function close(): void {
    const next = { ...props.modelValue };
    delete next.change;
    emit('update:modelValue', next);
}

function openRecord(row: { collection: string; id: number }): void {
    if (row.collection === 'system.collection') {
        const name = props.view?.collections.find((item) => item.n === row.id)?.name;
        emit('update:modelValue', name ? { view: 'schema', collection: name } : { view: 'schema' });
    } else emit('update:modelValue', { view: 'records', collection: row.collection, id: row.id });
}
</script>

<template>
    <div class="border rounded p-2 mt-2">
        <div class="d-flex align-items-center gap-2 flex-wrap mb-2">
            <h2 class="h6 mb-0 font-monospace">{{ tr('change.title', { id: modelValue.change ?? '' }) }}</h2>
            <template v-if="change">
                <span class="fg-2 text-sm" :title="change.change.at ?? ''">{{ formatTime(change.change.at) }}</span>
                <span v-if="change.change.undoes" class="badge theme-info">{{ tr('changes.undo', { change: change.change.undoes }) }}</span>
                <span v-if="change.change.purge" class="badge theme-danger">{{ tr('changes.purge') }}</span>
                <a v-if="historyHref" :href="historyHref" class="text-sm">{{ tr('changes.history') }}</a>
            </template>
            <button type="button" class="btn-text btn-icon btn-sm ms-auto" :title="tr('change.close')" :aria-label="tr('change.close')" @click="close">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
        </div>

        <div v-if="error" class="alert theme-danger text-sm">{{ error }}</div>

        <template v-if="change">
            <div v-if="change.change.meta" class="d-flex flex-wrap gap-3 text-sm mb-2">
                <span class="fg-2">{{ tr('change.meta') }}</span>
                <span v-for="(value, field) in change.change.meta" :key="field">
                    <span class="fg-2">{{ field }}:</span>
                    <a v-if="metaHref(String(field), value)" :href="metaHref(String(field), value)!">{{ value }}</a>
                    <template v-else>{{ typeof value === 'string' ? value : JSON.stringify(value) }}</template>
                </span>
            </div>
            <div v-if="change.change.undoes" class="text-sm mb-2">
                <button type="button" class="btn-text btn-sm p-0" @click="emit('update:modelValue', { view: 'changes', change: change.change.undoes })">
                    {{ tr('changes.open', { id: change.change.undoes }) }}
                </button>
            </div>

            <div v-if="change.purged?.length" class="mb-2">
                <div class="fw-semibold text-sm">{{ tr('change.purged') }}</div>
                <div v-for="item in change.purged" :key="`${item.collection}:${item.id}`" class="font-monospace text-sm">{{ item.collection }} {{ item.id }}</div>
            </div>

            <div v-for="row in records" :key="`${row.collection}:${row.id}:${row.v}`" class="border-top pt-2 mt-2">
                <div class="d-flex align-items-center gap-2 text-sm mb-1">
                    <button type="button" class="btn-text btn-sm p-0 font-monospace" :title="tr('change.openRecord')" @click="openRecord(row)">{{ row.collection }} {{ row.id }}</button>
                    <span class="fg-2">v{{ row.v }}</span>
                    <span v-if="row.before === null" class="badge theme-success">{{ tr('change.inserted') }}</span>
                    <span v-else-if="row.after === null" class="badge theme-danger">{{ tr('change.deleted') }}</span>
                    <span v-else-if="row.before === undefined" class="badge theme-secondary">{{ tr('change.notKept') }}</span>
                    <i v-if="row.masked" class="fa-solid fa-lock fg-3" :title="tr('collections.masked')" :aria-label="tr('collections.masked')"></i>
                </div>
                <JsonTree v-if="row.before === null && row.after !== null" :value="row.after" :open="1" :t="t" />
                <JsonTree v-else-if="row.after === null && row.before !== null && row.before !== undefined" :value="row.before" :open="1" :t="t" />
                <JsonTree v-else-if="row.before === undefined && row.after !== null" :value="row.after" :open="1" :t="t" />
                <DiffView v-else-if="row.before !== null && row.after !== null" :before="row.before" :after="row.after" :masked-changed="row.maskedChanged" :t="t" />
            </div>
            <button v-if="change.next !== null" type="button" class="btn-subtle btn-sm mt-2" @click="load(change.next)">{{ tr('change.more') }}</button>
        </template>
    </div>
</template>
