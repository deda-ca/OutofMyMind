<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import type { CollectionsView, RecordView, Shown, VersionView } from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import DiffView from './DiffView.vue';
import JsonTree from './JsonTree.vue';
import MetaCells from './MetaCells.vue';
import type { ViewerLocation } from './location.ts';
import { ownText, type Describe, type Linker, type Translate } from './text.ts';
import { formatBytes, formatNumber, formatTime } from './typed.ts';

/**
 * A record (docs/ledger-viewer.md, A record): its value as the app reads it today, its header from the index, every
 * version (a body read only when opened), any two compared, its parent and its children's counts. A purged record is its
 * purge only.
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
const record = ref<RecordView | null>(null);
const error = ref('');
const tab = ref<'json' | 'versions' | 'children'>('json');
const opened = ref<VersionView | null>(null);
const left = ref<number | null>(null);
const right = ref<number | null>(null);
const compared = ref<{ before: Shown | null; after: Shown | null } | null>(null);
const copied = ref(false);

async function load(): Promise<void> {
    const { collection, id } = props.modelValue;
    if (!collection || id === undefined) return;
    error.value = '';
    opened.value = null;
    compared.value = null;
    try {
        record.value = await props.source.record(collection, id);
        const versions = record.value.versions;
        right.value = versions.at(-1)?.v ?? null;
        left.value = versions.at(-2)?.v ?? right.value;
    } catch (caught) {
        record.value = null;
        error.value = props.describe ? props.describe(caught) : tr.value('viewer.failed');
    }
}

watch(() => [props.modelValue.collection, props.modelValue.id, props.reload], load, { immediate: true });

async function openVersion(v: number): Promise<void> {
    if (!record.value) return;
    try {
        opened.value = await props.source.version(record.value.collection, record.value.id, v);
    } catch (caught) {
        error.value = props.describe ? props.describe(caught) : tr.value('viewer.failed');
    }
}

async function compare(): Promise<void> {
    if (!record.value || left.value === null || right.value === null) return;
    try {
        const [a, b] = await Promise.all([props.source.version(record.value.collection, record.value.id, left.value), props.source.version(record.value.collection, record.value.id, right.value)]);
        compared.value = { before: a.value, after: b.value };
    } catch (caught) {
        error.value = props.describe ? props.describe(caught) : tr.value('viewer.failed');
    }
}

async function copy(): Promise<void> {
    if (!record.value) return;
    await navigator.clipboard?.writeText(JSON.stringify(record.value.value, null, 2));
    copied.value = true;
    setTimeout(() => (copied.value = false), 1500);
}

function go(location: ViewerLocation): void {
    emit('update:modelValue', location);
}

function close(): void {
    const next = { ...props.modelValue };
    delete next.id;
    emit('update:modelValue', next);
}

const header = computed(() => record.value?.header ?? null);
</script>

<template>
    <div class="border rounded p-2 mt-2">
        <div class="d-flex align-items-center gap-2 flex-wrap mb-2">
            <h2 class="h6 mb-0 font-monospace">{{ tr('record.title', { id: modelValue.id ?? '' }) }}</h2>
            <template v-if="header && record">
                <span class="fg-2 text-sm">{{ tr('record.of', { v: header.v, count: record.versions.length }) }}</span>
                <span class="fg-2 text-sm">· {{ tr('record.schemaVersion') }} v{{ header.currentSchema }}</span>
                <span v-if="header.schemaVersion !== header.currentSchema" class="badge theme-warning">{{
                    tr('record.schemaShown', { written: header.schemaVersion, current: header.currentSchema })
                }}</span>
            </template>
            <div class="ms-auto d-flex gap-1">
                <button v-if="record && !record.purged" type="button" class="btn-text btn-sm" @click="go({ view: 'changes', changes: { collection: record.collection, id: record.id } })">
                    <i class="fa-solid fa-list me-1" aria-hidden="true"></i>{{ tr('record.changes') }}
                </button>
                <button type="button" class="btn-text btn-icon btn-sm" :title="tr('record.close')" :aria-label="tr('record.close')" @click="close">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
            </div>
        </div>

        <div v-if="error" class="alert theme-danger text-sm">{{ error }}</div>

        <div v-if="record?.purged" class="alert theme-warning text-sm">
            {{ tr('record.purged', { change: record.purged.change, at: formatTime(record.purged.at) }) }}
            <button type="button" class="btn-text btn-sm" @click="go({ view: 'changes', change: record.purged.change })">{{ tr('changes.open', { id: record.purged.change }) }}</button>
        </div>

        <template v-else-if="record && header">
            <div v-if="record.masked" class="alert theme-info text-sm py-1">{{ tr('record.masked') }}</div>
            <dl class="lv-header text-sm mb-2">
                <dt>{{ tr('record.version') }}</dt>
                <dd>{{ header.v }}</dd>
                <dt>{{ tr('record.change') }}</dt>
                <dd>
                    <button type="button" class="btn-text btn-sm p-0 font-monospace" @click="go({ view: 'changes', change: header.change })">{{ header.change }}</button>
                </dd>
                <dt>{{ tr('record.at') }}</dt>
                <dd :title="header.at ?? ''">{{ formatTime(header.at) }}</dd>
                <dt>{{ tr('record.bytes') }}</dt>
                <dd>{{ formatBytes(header.bytes) }}</dd>
                <dt>{{ tr('record.offset') }}</dt>
                <dd class="font-monospace">{{ formatNumber(header.offset) }}</dd>
                <dt>{{ tr('record.type') }}</dt>
                <dd>{{ header.type }}</dd>
                <template v-if="record.parent">
                    <dt>{{ tr('record.parent') }}</dt>
                    <dd>
                        <button type="button" class="btn-text btn-sm p-0 font-monospace" @click="go({ view: 'records', collection: record.parent.collection, id: record.parent.id })">
                            {{ record.parent.collection }} {{ record.parent.id }}
                        </button>
                    </dd>
                </template>
            </dl>

            <ul class="nav nav-tabs mb-2">
                <li class="nav-item">
                    <button type="button" class="nav-link" :class="{ active: tab === 'json' }" @click="tab = 'json'">{{ tr('record.json') }}</button>
                </li>
                <li class="nav-item">
                    <button type="button" class="nav-link" :class="{ active: tab === 'versions' }" @click="tab = 'versions'">{{ tr('record.versions') }} ({{ record.versions.length }})</button>
                </li>
                <li class="nav-item">
                    <button type="button" class="nav-link" :class="{ active: tab === 'children' }" @click="tab = 'children'">{{ tr('record.children') }}</button>
                </li>
            </ul>

            <div v-if="tab === 'json'">
                <div class="d-flex align-items-center gap-2 mb-1">
                    <span v-if="record.value === null" class="fg-2 text-sm">{{ tr('record.deleted') }}</span>
                    <span v-if="record.cut" class="badge theme-warning">{{ tr('record.cut') }}</span>
                    <button v-if="record.value !== null" type="button" class="btn-text btn-sm ms-auto" @click="copy">
                        <i class="fa-solid fa-copy me-1" aria-hidden="true"></i>{{ copied ? tr('record.copied') : tr('record.copy') }}
                    </button>
                </div>
                <JsonTree v-if="record.value !== null" :value="record.value" :t="t" />
            </div>

            <div v-else-if="tab === 'versions'">
                <div v-if="!record.keepsHistory" class="fg-2 text-sm mb-1">{{ tr('record.noHistory') }}</div>
                <div class="table-responsive">
                    <table class="table table-sm text-sm align-middle mb-2">
                        <thead>
                            <tr>
                                <th class="text-end">{{ tr('record.version') }}</th>
                                <th>{{ tr('record.at') }}</th>
                                <th>{{ tr('record.change') }}</th>
                                <th v-for="field in columns" :key="field">{{ field }}</th>
                                <th class="text-end">{{ tr('record.bytes') }}</th>
                                <th class="text-end">{{ tr('record.schemaVersion') }}</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="version in [...record.versions].reverse()" :key="version.v" :class="{ 'bg-2': opened?.v === version.v }">
                                <td class="text-end">{{ version.v }}</td>
                                <td class="text-nowrap" :title="version.at ?? ''">{{ formatTime(version.at) }}</td>
                                <td class="text-nowrap">
                                    <button type="button" class="btn-text btn-sm p-0 font-monospace" @click="go({ view: 'changes', change: version.change })">{{ version.change }}</button>
                                    <span v-if="version.deleted" class="badge theme-danger ms-1">{{ tr('record.deletedVersion') }}</span>
                                    <span v-if="version.undoes" class="badge theme-info ms-1">{{ tr('record.undoes', { change: version.undoes }) }}</span>
                                </td>
                                <MetaCells :meta="version.meta" :columns="columns" :link="link" />
                                <td class="text-end">{{ formatBytes(version.bytes) }}</td>
                                <td class="text-end">{{ version.schemaVersion }}</td>
                                <td class="text-end">
                                    <button v-if="!version.deleted" type="button" class="btn-text btn-sm" @click="openVersion(version.v)">{{ tr('record.open') }}</button>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <div v-if="opened" class="mb-2">
                    <div class="fw-semibold text-sm mb-1">{{ tr('record.versionTitle', { v: opened.v }) }}</div>
                    <JsonTree v-if="opened.value !== null" :value="opened.value" :t="t" />
                </div>
                <form v-if="record.versions.length > 1" class="d-flex flex-wrap align-items-center gap-2 text-sm mb-2" @submit.prevent="compare">
                    <span>{{ tr('record.compare') }}</span>
                    <select v-model.number="left" class="form-control form-control-sm lv-v" :aria-label="tr('record.compare')">
                        <option v-for="version in record.versions" :key="version.v" :value="version.v">v{{ version.v }}</option>
                    </select>
                    <span>{{ tr('record.with') }}</span>
                    <select v-model.number="right" class="form-control form-control-sm lv-v" :aria-label="tr('record.with')">
                        <option v-for="version in record.versions" :key="version.v" :value="version.v">v{{ version.v }}</option>
                    </select>
                    <button type="submit" class="btn-subtle btn-sm">{{ tr('record.compare') }}</button>
                </form>
                <DiffView v-if="compared" :before="compared.before ?? undefined" :after="compared.after ?? undefined" :t="t" />
            </div>

            <div v-else>
                <div v-if="!record.children.length" class="fg-2 text-sm">{{ tr('record.noChildren') }}</div>
                <ul class="list-unstyled text-sm mb-0">
                    <li v-for="child in record.children" :key="child.collection">
                        <button type="button" class="btn-text btn-sm" @click="go({ view: 'records', collection: child.collection, filter: { kind: 'parent', parent: record.id } })">
                            {{ tr('record.childCount', { count: formatNumber(child.count), collection: child.collection }) }}
                        </button>
                    </li>
                </ul>
            </div>
        </template>
    </div>
</template>

<style scoped>
.lv-header {
    display: grid;
    grid-template-columns: max-content 1fr max-content 1fr max-content 1fr;
    gap: 0.1rem 0.75rem;
}
.lv-header dt {
    font-weight: normal;
    color: var(--bs-fg-2);
}
.lv-header dd {
    margin: 0;
}
.lv-v {
    width: auto;
}
</style>
