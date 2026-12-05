<script setup lang="ts">
import { computed } from 'vue';
import type { MemoryUsageView } from '@jarvis/api';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import MiniMeter from './MiniMeter.vue';
import { formatBytes } from './common/maintenance.ts';
import { formatUsage, formatUsageExact, loadTheme, percentOf } from './common/monitor.ts';
import { collectionRows, databaseEstimate, heldTotals, historyMinutes, memoryLines, memoryRows, type MemoryRow } from './common/memory-usage.ts';

// Maintenance → Memory (docs/backup.md, Memory): the machine's RAM, Jarvis's share by process, what is inside the server,
// and the Ledger DB's estimate.

const props = defineProps<{ view: MemoryUsageView }>();

const CHART_WIDTH = 300;
const CHART_HEIGHT = 48;

const machine = computed(() => props.view.machine);
const ramPercent = computed(() => percentOf(machine.value.usedBytes, machine.value.totalBytes));
const swapPercent = computed(() => (machine.value.swap ? percentOf(machine.value.swap.usedBytes, machine.value.swap.totalBytes) : 0));
const jarvisPercent = computed(() => percentOf(props.view.jarvisBytes, machine.value.totalBytes));
const rows = computed(() => memoryRows(props.view));
const lines = computed(() => memoryLines(props.view.history, machine.value.totalBytes, CHART_WIDTH, CHART_HEIGHT));
const minutes = computed(() => historyMinutes(props.view.history));
const held = computed(() => heldTotals(props.view.database.collections));
const estimate = computed(() => databaseEstimate(props.view.database));
const collections = computed(() => collectionRows(props.view.database.collections));

function rowName(row: MemoryRow): string {
    return row.kind === 'server' ? t('system.memoryUsage.rowServer') : row.name;
}

function rowKind(row: MemoryRow): string {
    if (row.kind === 'engine') return t('system.memoryUsage.rowEngine');
    return row.kind === 'other' ? t('system.memoryUsage.rowOther') : '';
}
</script>

<template>
    <section class="card" aria-labelledby="maintenance-memory">
        <div class="card-header">
            <h2 id="maintenance-memory" class="h6 fw-semibold mb-0"><i :class="ICONS.ram" class="me-2 fg-primary" aria-hidden="true"></i>{{ t('system.memoryUsage.title') }}</h2>
        </div>
        <div class="card-body">
            <!-- The machine -->
            <div class="mb-3">
                <div class="d-flex justify-content-between text-sm mb-1">
                    <span>{{ t('system.memoryUsage.machine') }}</span>
                    <span>{{
                        t('system.memoryUsage.machineValue', { used: formatBytes(machine.usedBytes), available: formatBytes(machine.availableBytes), total: formatBytes(machine.totalBytes) })
                    }}</span>
                </div>
                <MiniMeter
                    :label="t('system.memoryUsage.ram')"
                    :name="t('system.memoryUsage.ram')"
                    :percent="ramPercent"
                    :theme="loadTheme(ramPercent)"
                    :value="formatUsage(machine.usedBytes, machine.totalBytes)"
                    :detail="formatUsageExact(machine.usedBytes, machine.totalBytes)"
                    style="--mini-figure-width: 8ch"
                />
                <MiniMeter
                    v-if="machine.swap && machine.swap.totalBytes > 0"
                    :label="t('system.memoryUsage.swap')"
                    :name="t('system.memoryUsage.swap')"
                    :percent="swapPercent"
                    :theme="loadTheme(swapPercent)"
                    :value="formatUsage(machine.swap.usedBytes, machine.swap.totalBytes)"
                    :detail="formatUsageExact(machine.swap.usedBytes, machine.swap.totalBytes)"
                    style="--mini-figure-width: 8ch"
                />
                <p v-if="!machine.availableExact" class="text-sm fg-2 mt-1 mb-0">{{ t('system.memoryUsage.freeOnly') }}</p>
            </div>

            <!-- Jarvis, and over time -->
            <div class="mb-3">
                <div class="d-flex justify-content-between text-sm mb-1">
                    <span class="fw-semibold">{{ t('system.memoryUsage.jarvis') }}</span>
                    <span>{{ t('system.memoryUsage.jarvisValue', { bytes: formatBytes(view.jarvisBytes), percent: jarvisPercent }) }}</span>
                </div>
                <MiniMeter
                    :label="t('system.memoryUsage.jarvisShort')"
                    :name="t('system.memoryUsage.jarvis')"
                    :percent="jarvisPercent"
                    theme="info"
                    :value="formatUsage(view.jarvisBytes, machine.totalBytes)"
                    :detail="formatUsageExact(view.jarvisBytes, machine.totalBytes)"
                    style="--mini-figure-width: 8ch"
                />
                <template v-if="lines.machine">
                    <svg
                        class="w-100 mt-2 d-block"
                        :viewBox="`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`"
                        preserveAspectRatio="none"
                        :height="CHART_HEIGHT"
                        role="img"
                        :aria-label="t('system.memoryUsage.chartLabel')"
                    >
                        <polyline :points="lines.machine" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" class="fg-3" />
                        <polyline :points="lines.jarvis" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" class="fg-info" />
                    </svg>
                    <div class="d-flex justify-content-between text-xs fg-2">
                        <span>{{ t('system.memoryUsage.chart', { minutes }) }}</span>
                        <span>
                            <span class="fg-3">━</span> {{ t('system.memoryUsage.chartMachine') }} · <span class="fg-info">━</span>
                            {{ t('system.memoryUsage.chartJarvis') }}
                        </span>
                    </div>
                </template>
                <p v-else class="text-xs fg-2 mt-1 mb-0">{{ t('system.memoryUsage.chartWaiting') }}</p>
            </div>

            <!-- By process -->
            <h3 class="h6 fw-semibold text-sm mb-1">{{ t('system.memoryUsage.breakdown') }}</h3>
            <table class="table table-sm mb-1">
                <tbody>
                    <tr v-for="row in rows" :key="`${row.kind}:${row.name}`">
                        <th scope="row" class="fw-normal">
                            {{ rowName(row) }}
                            <span v-if="rowKind(row)" class="fg-2 text-xs"> · {{ rowKind(row) }}</span>
                            <span v-if="row.count > 1" class="fg-2 text-xs"> · {{ t('system.memoryUsage.processes', { count: row.count }) }}</span>
                            <div v-if="row.fileBytes" class="fg-2 text-xs">{{ t('system.memoryUsage.mapped', { bytes: formatBytes(row.fileBytes) }) }}</div>
                        </th>
                        <td class="text-end text-nowrap">{{ formatBytes(row.rssBytes) }}</td>
                    </tr>
                </tbody>
            </table>
            <p v-if="view.processes === null" class="text-xs fg-2 mb-1">{{ t('system.memoryUsage.noProcesses') }}</p>
            <p class="text-xs fg-2 mb-3">{{ t('system.memoryUsage.processNote') }}</p>

            <!-- Inside the server -->
            <h3 class="h6 fw-semibold text-sm mb-1">{{ t('system.memoryUsage.serverTitle') }}</h3>
            <table class="table table-sm mb-3">
                <tbody>
                    <tr>
                        <th scope="row" class="fw-normal">
                            {{ t('system.memoryUsage.rss') }}
                            <div class="fg-2 text-xs">{{ t('system.memoryUsage.rssHelp') }}</div>
                        </th>
                        <td class="text-end text-nowrap">{{ formatBytes(view.server.rssBytes) }}</td>
                    </tr>
                    <tr>
                        <th scope="row" class="fw-normal">
                            {{ t('system.memoryUsage.heap') }}
                            <div class="fg-2 text-xs">{{ t('system.memoryUsage.heapHelp') }}</div>
                        </th>
                        <td class="text-end text-nowrap">
                            {{ t('system.memoryUsage.heapValue', { used: formatBytes(view.server.heapUsedBytes), total: formatBytes(view.server.heapTotalBytes) }) }}
                        </td>
                    </tr>
                    <tr>
                        <th scope="row" class="fw-normal ps-4">
                            {{ t('system.memoryUsage.database') }}
                            <div class="fg-2 text-xs">{{ t('system.memoryUsage.databaseHelp') }}</div>
                        </th>
                        <td class="text-end text-nowrap">{{ t('system.memoryUsage.databaseValue', { low: formatBytes(estimate.low), high: formatBytes(estimate.high) }) }}</td>
                    </tr>
                    <tr>
                        <th scope="row" class="fw-normal">
                            {{ t('system.memoryUsage.external') }}
                            <div class="fg-2 text-xs">{{ t('system.memoryUsage.externalHelp') }}</div>
                        </th>
                        <td class="text-end text-nowrap">{{ formatBytes(view.server.externalBytes) }}</td>
                    </tr>
                    <tr>
                        <th scope="row" class="fw-normal ps-4">
                            {{ t('system.memoryUsage.arrayBuffers') }}
                            <div class="fg-2 text-xs">{{ t('system.memoryUsage.arrayBuffersHelp') }}</div>
                        </th>
                        <td class="text-end text-nowrap">{{ formatBytes(view.server.arrayBuffersBytes) }}</td>
                    </tr>
                </tbody>
            </table>

            <!-- The Ledger DB -->
            <h3 class="h6 fw-semibold text-sm mb-1"><i :class="ICONS.database" class="me-1 fg-2" aria-hidden="true"></i>{{ t('system.memoryUsage.database') }}</h3>
            <table class="table table-sm mb-2">
                <tbody>
                    <tr>
                        <th scope="row" class="fw-normal">{{ t('system.memoryUsage.file') }}</th>
                        <td class="text-end text-nowrap">{{ formatBytes(view.database.fileBytes) }}</td>
                    </tr>
                    <tr>
                        <th scope="row" class="fw-normal">
                            {{ t('system.memoryUsage.index') }}
                            <div class="fg-2 text-xs">
                                {{ t('system.memoryUsage.indexHelp', { versions: view.database.versions, records: view.database.records, changes: view.database.changes }) }}
                            </div>
                        </th>
                        <td class="text-end text-nowrap">{{ t('system.memoryUsage.indexValue', { bytes: formatBytes(view.database.indexBytes) }) }}</td>
                    </tr>
                    <tr>
                        <th scope="row" class="fw-normal">
                            {{ t('system.memoryUsage.held') }}
                            <div class="fg-2 text-xs">{{ t('system.memoryUsage.heldHelp') }}</div>
                        </th>
                        <td class="text-end text-nowrap">{{ t('system.memoryUsage.heldValue', { count: held.held, bytes: formatBytes(held.bodyBytes) }) }}</td>
                    </tr>
                    <tr>
                        <th scope="row" class="fw-normal">{{ t('system.memoryUsage.changeBodies') }}</th>
                        <td class="text-end">{{ view.database.changeBodies }}</td>
                    </tr>
                </tbody>
            </table>
            <details>
                <summary class="text-sm">{{ t('system.memoryUsage.collections') }}</summary>
                <table class="table table-sm mt-1 mb-0 text-sm">
                    <thead>
                        <tr>
                            <th scope="col">{{ t('system.memoryUsage.collection') }}</th>
                            <th scope="col" class="text-end">{{ t('system.memoryUsage.records') }}</th>
                            <th scope="col" class="text-end">{{ t('system.memoryUsage.heldCount') }}</th>
                            <th scope="col" class="text-end">{{ t('system.memoryUsage.heldBytes') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="item in collections" :key="item.name">
                            <td class="font-monospace text-xs">{{ item.name }}</td>
                            <td class="text-end">{{ item.records }}</td>
                            <td class="text-end">
                                <span v-if="item.load === 'demand'" class="fg-2 text-xs">{{ t('system.memoryUsage.onDemand') }}</span>
                                <template v-else>{{ item.held }}</template>
                            </td>
                            <td class="text-end text-nowrap">{{ item.load === 'demand' ? '—' : formatBytes(item.heldBodyBytes) }}</td>
                        </tr>
                    </tbody>
                </table>
            </details>
        </div>
    </section>
</template>
