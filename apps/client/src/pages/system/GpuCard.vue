<script setup lang="ts">
import type { Gpu } from '@jarvis/api';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { HOT_C, formatMb, formatPcie, loadTheme, percentOf } from './common/monitor.ts';
import MeterBar from './MeterBar.vue';

// Every graphics card, NVIDIA and AMD: its memory, load, temperature, power and PCIe link (docs/monitor.md).

defineProps<{
    /** Null until the first reading. */
    gpus: Gpu[] | null;
}>();
</script>

<template>
    <section class="card" aria-labelledby="monitor-gpu">
        <div class="card-header">
            <h2 id="monitor-gpu" class="h6 fw-semibold mb-0"><i :class="ICONS.gpu" class="me-2 fg-primary" aria-hidden="true"></i>{{ t('system.monitor.gpu') }}</h2>
        </div>
        <div class="card-body d-flex flex-column gap-3">
            <p v-if="!gpus" class="fg-2 mb-0">{{ t('system.monitor.collecting') }}</p>
            <p v-else-if="gpus.length === 0" class="fg-2 mb-0">{{ t('system.monitor.noGpu') }}</p>
            <div v-for="gpu in gpus" v-else :key="gpu.id" class="border rounded p-3 d-flex flex-column gap-2">
                <div class="d-flex align-items-center justify-content-between gap-2">
                    <span class="fw-semibold text-truncate" :title="gpu.name">{{ gpu.name }}</span>
                    <span class="badge theme-secondary flex-shrink-0">{{ t(gpu.vendor === 'nvidia' ? 'system.monitor.vendorNvidia' : 'system.monitor.vendorAmd') }} {{ gpu.index }}</span>
                </div>
                <MeterBar
                    :label="t('system.monitor.memory')"
                    :percent="percentOf(gpu.memoryUsedMb, gpu.memoryTotalMb)"
                    :value="`${formatMb(gpu.memoryUsedMb)} / ${formatMb(gpu.memoryTotalMb)}`"
                    theme="info"
                />
                <MeterBar
                    v-if="gpu.utilizationPct !== null"
                    :label="t('system.monitor.utilization')"
                    :percent="gpu.utilizationPct"
                    :value="`${gpu.utilizationPct}%`"
                    :theme="loadTheme(gpu.utilizationPct)"
                />
                <div class="d-flex flex-wrap gap-3 text-sm">
                    <span v-if="gpu.temperatureC !== null" :class="{ 'fg-danger': gpu.temperatureC > HOT_C }">
                        <span class="fg-2 me-1">{{ t('system.monitor.temperature') }}</span>{{ Math.round(gpu.temperatureC) }}°C
                    </span>
                    <span v-if="gpu.powerDrawW !== null"><span class="fg-2 me-1">{{ t('system.monitor.power') }}</span>{{ Math.round(gpu.powerDrawW) }} W</span>
                    <span v-if="formatPcie(gpu.pcieGen, gpu.pcieWidth)">{{ formatPcie(gpu.pcieGen, gpu.pcieWidth) }}</span>
                </div>
            </div>
        </div>
    </section>
</template>
