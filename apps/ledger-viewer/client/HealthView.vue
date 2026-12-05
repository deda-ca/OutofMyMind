<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import type { CollectionsView, HealthView } from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import { ownText, type Describe, type Translate } from './text.ts';
import { formatBytes, formatNumber, formatTime } from './typed.ts';

/**
 * The file's health (docs/ledger-viewer.md, Health): from the index at once (size, what is wanted, a pending purge, the
 * damage found), and Check on request: the whole file read, read only, one at a time, its report kept until the next.
 */
const props = withDefaults(defineProps<{ source: ViewerSource; view: CollectionsView | null; t?: Translate; describe?: Describe; reload?: number }>(), {
    t: undefined,
    describe: undefined,
    reload: 0
});

const tr = computed<Translate>(() => props.t ?? ownText);
const health = ref<HealthView | null>(null);
const error = ref('');
const checking = ref(false);

async function load(check = false): Promise<void> {
    error.value = '';
    if (check) checking.value = true;
    try {
        health.value = await props.source.health(check);
    } catch (caught) {
        error.value = props.describe ? props.describe(caught) : tr.value('viewer.failed');
    } finally {
        checking.value = false;
    }
}

watch(
    () => props.reload,
    () => void load(),
    { immediate: true }
);

const report = computed(() => health.value?.check ?? null);
const canCheck = computed(() => props.view?.options.check ?? false);
</script>

<template>
    <div>
        <div v-if="error" class="alert theme-danger text-sm">{{ error }}</div>
        <template v-if="health">
            <dl class="lv-facts text-sm">
                <dt>{{ tr('health.size') }}</dt>
                <dd>{{ formatBytes(health.size) }}</dd>
                <dt>{{ tr('health.wanted') }}</dt>
                <dd>{{ formatBytes(health.wanted) }}</dd>
                <dt>{{ tr('health.free') }}</dt>
                <dd>{{ formatBytes(Math.max(0, health.size - health.wanted)) }}</dd>
            </dl>
            <div v-if="health.purgePending" class="alert theme-warning text-sm">{{ tr('health.purgePending') }}</div>
            <div v-if="health.damage.length" class="alert theme-danger text-sm">
                <div class="fw-semibold">{{ tr('health.damage') }}</div>
                <div v-for="item in health.damage" :key="item.offset">
                    {{ item.reason }} <span class="fg-2">({{ tr('health.offset', { offset: formatNumber(item.offset) }) }})</span>
                </div>
            </div>
            <div v-else class="fg-2 text-sm mb-2">{{ tr('health.noDamage') }}</div>

            <div class="d-flex align-items-center gap-2 my-2">
                <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="!canCheck || checking" :title="tr('health.checkHint')" @click="load(true)">
                    <i class="fa-solid fa-stethoscope me-1" aria-hidden="true"></i>{{ checking ? tr('health.checking') : tr('health.check') }}
                </button>
                <span v-if="!canCheck" class="fg-2 text-sm">{{ tr('health.noCheck') }}</span>
                <span v-else-if="report" class="fg-2 text-sm">{{ tr('health.checked', { at: formatTime(report.at) }) }}</span>
            </div>

            <template v-if="report">
                <dl class="lv-facts text-sm">
                    <dt>{{ tr('health.blocks') }}</dt>
                    <dd>{{ formatNumber(report.blocks) }}</dd>
                    <dt>{{ tr('health.changes') }}</dt>
                    <dd>{{ formatNumber(report.changes) }}</dd>
                    <dt>{{ tr('health.unfinished') }}</dt>
                    <dd>{{ formatBytes(report.unfinished) }}</dd>
                    <dt>{{ tr('health.orphans') }}</dt>
                    <dd>{{ formatNumber(report.orphans) }}</dd>
                </dl>
                <div v-if="!report.damaged.length && !report.invalid.length && !report.unfinished" class="alert theme-success text-sm">{{ tr('health.allGood') }}</div>
                <div v-if="report.damaged.length" class="alert theme-danger text-sm">
                    <div v-for="item in report.damaged" :key="item.offset">
                        {{ item.reason }} <span class="fg-2">({{ tr('health.offset', { offset: formatNumber(item.offset) }) }})</span>
                    </div>
                </div>
                <div v-if="report.invalid.length" class="alert theme-warning text-sm">
                    <div class="fw-semibold">{{ tr('health.invalid') }}</div>
                    <div v-for="item in report.invalid" :key="`${item.collection}:${item.id}:${item.v}`">{{ item.collection }} {{ item.id }} v{{ item.v }}: {{ item.reason }}</div>
                </div>
            </template>

            <div class="fw-semibold text-sm mt-3">{{ tr('health.byCollection') }}</div>
            <div class="table-responsive">
                <table class="table table-sm text-sm align-middle">
                    <thead>
                        <tr>
                            <th class="text-end">{{ tr('collections.number') }}</th>
                            <th>{{ tr('collections.name') }}</th>
                            <th class="text-end">{{ tr('collections.documents') }}</th>
                            <th class="text-end">{{ tr('collections.deleted') }}</th>
                            <th class="text-end">{{ tr('collections.versions') }}</th>
                            <th class="text-end">{{ tr('collections.size') }}</th>
                            <th class="text-end">{{ tr('collections.historySize') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="row in health.collections" :key="row.n">
                            <td class="text-end fg-3">{{ row.n }}</td>
                            <td>{{ row.name }}</td>
                            <td class="text-end">{{ formatNumber(row.documents) }}</td>
                            <td class="text-end">{{ formatNumber(row.deleted) }}</td>
                            <td class="text-end">{{ formatNumber(row.versions) }}</td>
                            <td class="text-end">{{ formatBytes(row.currentBytes) }}</td>
                            <td class="text-end">{{ formatBytes(row.historyBytes) }}</td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </template>
        <div v-else-if="!error" class="fg-2 text-sm">{{ tr('viewer.loading') }}</div>
    </div>
</template>

<style scoped>
.lv-facts {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.1rem 1rem;
}
.lv-facts dt {
    font-weight: normal;
    color: var(--bs-fg-2);
}
.lv-facts dd {
    margin: 0;
}
</style>
