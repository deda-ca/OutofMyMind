<script setup lang="ts">
import { computed } from 'vue';
import type { SystemStats } from '@jarvis/api';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { formatBytes } from './common/maintenance.ts';
import { formatRate, loadTheme, percentOf } from './common/monitor.ts';
import MeterBar from './MeterBar.vue';

// The machine's CPU (overall and per core), memory and disk, as they are now (docs/monitor.md).

const props = defineProps<{ stats: SystemStats | null }>();

const ram = computed(() => (props.stats ? percentOf(props.stats.ram.usedBytes, props.stats.ram.totalBytes) : 0));
const disk = computed(() => (props.stats ? percentOf(props.stats.disk.usedBytes, props.stats.disk.totalBytes) : 0));
const hasThroughput = computed(() => props.stats?.disk.readMBs != null || props.stats?.disk.writeMBs != null);
</script>

<template>
    <section class="card" aria-labelledby="monitor-system">
        <div class="card-header">
            <h2 id="monitor-system" class="h6 fw-semibold mb-0"><i :class="ICONS.system" class="me-2 fg-primary" aria-hidden="true"></i>{{ t('system.monitor.system') }}</h2>
        </div>
        <div class="card-body d-flex flex-column gap-3">
            <p v-if="!stats" class="fg-2 mb-0">{{ t('system.monitor.collecting') }}</p>
            <template v-else>
                <div class="d-flex flex-column gap-2">
                    <MeterBar :label="t('system.monitor.cpu')" :percent="stats.cpu.overallPercent" :value="`${stats.cpu.overallPercent}%`" :theme="loadTheme(stats.cpu.overallPercent)" />
                    <div class="cores d-flex align-items-end gap-1 bg-1 rounded px-2 py-1" role="img" :aria-label="t('system.monitor.cores', { count: stats.cpu.coreCount })">
                        <div
                            v-for="(percent, core) in stats.cpu.perCore"
                            :key="core"
                            class="core"
                            :class="`theme-${loadTheme(percent)}`"
                            :style="{ height: `${Math.max(4, percent)}%` }"
                            :title="t('system.monitor.core', { core, percent })"
                        ></div>
                    </div>
                </div>
                <MeterBar :label="t('system.monitor.ram')" :percent="ram" :value="`${formatBytes(stats.ram.usedBytes)} / ${formatBytes(stats.ram.totalBytes)}`" theme="info" />
                <div class="d-flex flex-column gap-1">
                    <MeterBar :label="t('system.monitor.disk')" :percent="disk" :value="`${formatBytes(stats.disk.usedBytes)} / ${formatBytes(stats.disk.totalBytes)}`" theme="accent" />
                    <div v-if="hasThroughput" class="d-flex gap-3 text-sm fg-2">
                        <span :title="t('system.monitor.diskRead')"><i class="fa-solid fa-arrow-down me-1" aria-hidden="true"></i>{{ formatRate(stats.disk.readMBs) }}</span>
                        <span :title="t('system.monitor.diskWrite')"><i class="fa-solid fa-arrow-up me-1" aria-hidden="true"></i>{{ formatRate(stats.disk.writeMBs) }}</span>
                    </div>
                </div>
            </template>
        </div>
    </section>
</template>

<style scoped>
.cores {
    height: 1.75rem;
    overflow-x: auto;
}
.core {
    flex: 1 0 3px;
    min-width: 3px;
    max-width: 8px;
    border-radius: 1px;
    background-color: var(--bs-theme-bg);
    transition: height 0.5s ease;
}
</style>
