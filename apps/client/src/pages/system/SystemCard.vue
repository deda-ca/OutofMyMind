<script setup lang="ts">
import { computed } from 'vue';
import type { SystemStats } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { formatBytes } from './common/maintenance.ts';
import { formatRate, loadTheme, percentOf } from './common/monitor.ts';
import CoreStrip from './CoreStrip.vue';
import MeterBar from './MeterBar.vue';

// The machine's CPU (overall and per core), memory and disk, as they are now (docs/monitor.md): the small card at the
// bottom of the System monitor card.

const props = defineProps<{ stats: SystemStats }>();

const ram = computed(() => percentOf(props.stats.ram.usedBytes, props.stats.ram.totalBytes));
const disk = computed(() => percentOf(props.stats.disk.usedBytes, props.stats.disk.totalBytes));
const hasThroughput = computed(() => props.stats.disk.readMBs !== null || props.stats.disk.writeMBs !== null);
</script>

<template>
    <div class="border rounded p-3 d-flex flex-column gap-2">
        <span class="fw-semibold">{{ t('system.monitor.system') }}</span>
        <div class="d-flex flex-column gap-2">
            <MeterBar :label="t('system.monitor.cpu')" :percent="stats.cpu.overallPercent" :value="`${stats.cpu.overallPercent}%`" :theme="loadTheme(stats.cpu.overallPercent)" />
            <CoreStrip :per-core="stats.cpu.perCore" :core-count="stats.cpu.coreCount" />
        </div>
        <MeterBar :label="t('system.monitor.ram')" :percent="ram" :value="`${formatBytes(stats.ram.usedBytes)} / ${formatBytes(stats.ram.totalBytes)}`" theme="info" />
        <div class="d-flex flex-column gap-1">
            <MeterBar :label="t('system.monitor.disk')" :percent="disk" :value="`${formatBytes(stats.disk.usedBytes)} / ${formatBytes(stats.disk.totalBytes)}`" theme="accent" />
            <div v-if="hasThroughput" class="d-flex gap-3 text-sm fg-2">
                <span :title="t('system.monitor.diskRead')"><i class="fa-solid fa-arrow-down me-1" aria-hidden="true"></i>{{ formatRate(stats.disk.readMBs) }}</span>
                <span :title="t('system.monitor.diskWrite')"><i class="fa-solid fa-arrow-up me-1" aria-hidden="true"></i>{{ formatRate(stats.disk.writeMBs) }}</span>
            </div>
        </div>
    </div>
</template>

