<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import type { CollectionsView, SchemaView, Shown } from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import DiffView from './DiffView.vue';
import JsonTree from './JsonTree.vue';
import MetaCells from './MetaCells.vue';
import type { ViewerLocation } from './location.ts';
import { ownText, type Describe, type Linker, type Translate } from './text.ts';
import { formatTime, isRecord } from './typed.ts';

/**
 * A collection's schema (docs/ledger-viewer.md, Schema): its JSON Schema now, as a tree, and every version of its record
 * in collection 0 (when, which change, what changed), any two compared; a collection kept in the file, its migration
 * steps. With no collection chosen (collection 0), the collections to choose from.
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
const schema = ref<SchemaView | null>(null);
const error = ref('');
const left = ref<number | null>(null);
const right = ref<number | null>(null);

async function load(): Promise<void> {
    const name = props.modelValue.collection;
    schema.value = null;
    if (!name) return;
    error.value = '';
    try {
        schema.value = await props.source.schema(name);
        const history = schema.value.history;
        right.value = history.at(-1)?.v ?? null;
        left.value = history.at(-2)?.v ?? right.value;
    } catch (caught) {
        error.value = props.describe ? props.describe(caught) : tr.value('viewer.failed');
    }
}

watch(() => [props.modelValue.collection, props.reload], load, { immediate: true });

const recordOf = (v: number | null): Shown | undefined => schema.value?.history.find((item) => item.v === v)?.record ?? undefined;

/** The migration steps of the newest version of its record, by the version they lead to. */
const migrations = computed(() => {
    const record = schema.value?.history.at(-1)?.record;
    const steps = isRecord(record) && isRecord(record.migrations) ? record.migrations : null;
    return steps ? Object.entries(steps).map(([version, list]) => ({ version, steps: list as Shown })) : [];
});

const choices = computed(() => (props.view?.collections ?? []).filter((row) => row.kind !== 'system'));
</script>

<template>
    <div>
        <div v-if="!modelValue.collection">
            <p class="fg-2 text-sm">{{ tr('schema.pick') }}</p>
            <div class="list-group">
                <button
                    v-for="row in choices"
                    :key="row.n"
                    type="button"
                    class="list-group-item list-group-item-action d-flex gap-2 text-sm py-1"
                    @click="emit('update:modelValue', { view: 'schema', collection: row.name })"
                >
                    <span class="fg-3">{{ row.n }}</span>
                    <span>{{ row.name }}</span>
                    <span class="ms-auto fg-2">{{ row.kind }} v{{ row.version }}</span>
                </button>
            </div>
        </div>

        <div v-if="error" class="alert theme-danger text-sm">{{ error }}</div>

        <template v-if="schema">
            <h2 class="h6">{{ tr('schema.title', { name: schema.collection }) }}</h2>
            <div class="fg-2 text-sm mb-2">{{ schema.kind }} · v{{ schema.version }}</div>
            <div class="fw-semibold text-sm">{{ tr('schema.now') }}</div>
            <JsonTree v-if="schema.schema !== null" :value="schema.schema" :t="t" />
            <div v-else class="fg-2 text-sm">{{ tr('schema.none') }}</div>

            <div v-if="migrations.length" class="mt-3">
                <div class="fw-semibold text-sm">{{ tr('schema.migrations') }}</div>
                <div v-for="item in migrations" :key="item.version" class="text-sm">
                    <span class="fg-2">{{ tr('schema.toVersion', { version: item.version }) }}</span>
                    <JsonTree :value="item.steps" :open="3" :t="t" />
                </div>
            </div>

            <div class="fw-semibold text-sm mt-3">{{ tr('schema.history') }}</div>
            <div class="table-responsive">
                <table class="table table-sm text-sm align-middle mb-2">
                    <thead>
                        <tr>
                            <th class="text-end">v</th>
                            <th>{{ tr('changes.at') }}</th>
                            <th>{{ tr('changes.id') }}</th>
                            <th v-for="field in columns" :key="field">{{ field }}</th>
                            <th>{{ tr('schema.changed') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="item in [...schema.history].reverse()" :key="item.v">
                            <td class="text-end">{{ item.v }}</td>
                            <td class="text-nowrap" :title="item.at ?? ''">{{ formatTime(item.at) }}</td>
                            <td>
                                <button type="button" class="btn-text btn-sm p-0 font-monospace" @click="emit('update:modelValue', { view: 'changes', change: item.change })">{{ item.change }}</button>
                            </td>
                            <MetaCells :meta="item.meta" :columns="columns" :link="link" />
                            <td>
                                <span v-if="item.record === null" class="badge theme-danger">{{ tr('schema.dropped') }}</span>
                                <span v-for="key in item.changed" :key="key" class="badge theme-secondary me-1">{{ key }}</span>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <div v-if="schema.history.length > 1" class="d-flex flex-wrap align-items-center gap-2 text-sm mb-2">
                <span>{{ tr('schema.compare') }}</span>
                <select v-model.number="left" class="form-control form-control-sm lv-v" :aria-label="tr('schema.compare')">
                    <option v-for="item in schema.history" :key="item.v" :value="item.v">v{{ item.v }}</option>
                </select>
                <span>{{ tr('schema.with') }}</span>
                <select v-model.number="right" class="form-control form-control-sm lv-v" :aria-label="tr('schema.with')">
                    <option v-for="item in schema.history" :key="item.v" :value="item.v">v{{ item.v }}</option>
                </select>
            </div>
            <DiffView v-if="schema.history.length > 1 && left !== right" :before="recordOf(left)" :after="recordOf(right)" :t="t" />
        </template>
    </div>
</template>

<style scoped>
.lv-v {
    width: auto;
}
</style>
