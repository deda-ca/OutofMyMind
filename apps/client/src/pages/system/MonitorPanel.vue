<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { HOT_C, figureWidth, formatPcie, formatUsage, formatUsageExact, loadTheme, percentOf } from './common/monitor.ts';
import { useMonitor } from './common/use-monitor.ts';
import CoreStrip from './CoreStrip.vue';
import MiniMeter from './MiniMeter.vue';

// The monitor's bars (docs/monitor.md): each graphics card's memory and utilization with its temperature, power and PCIe
// link, then the System's RAM, CPU with its cores, and disk. `mini` drops the temperature/power/PCIe line, the cores and
// the disk. It reads the machine only while it is mounted, so MiniMonitor mounts it only when it is not docked.

const props = defineProps<{ mini: boolean }>();

const { view } = useMonitor();

const ram = computed(() => (view.value ? percentOf(view.value.system.ram.usedBytes, view.value.system.ram.totalBytes) : 0));
const MB = 1024 ** 2;

// The figures the bars show, for the width of their column: the longest one.
const width = computed(() => {
    const v = view.value;
    if (!v) return figureWidth([]);
    const figures = v.gpus.flatMap((gpu) => [formatUsage(gpu.memoryUsedMb * MB, gpu.memoryTotalMb * MB), gpu.utilizationPct !== null ? `${gpu.utilizationPct}%` : '']);
    figures.push(formatUsage(v.system.ram.usedBytes, v.system.ram.totalBytes), `${v.system.cpu.overallPercent}%`);
    if (!props.mini) figures.push(formatUsage(v.system.disk.usedBytes, v.system.disk.totalBytes));
    return figureWidth(figures);
});

const disk = computed(() => (view.value ? percentOf(view.value.system.disk.usedBytes, view.value.system.disk.totalBytes) : 0));
</script>

<template>
    <div class="d-flex flex-column gap-2 px-3 py-2 border-top" :style="{ '--mini-figure-width': width }">
        <template v-if="view">
            <div v-for="gpu in view.gpus" :key="gpu.id" class="d-flex flex-column gap-1">
                <div class="d-flex align-items-center justify-content-between gap-2">
                    <span class="mini-text fw-semibold text-truncate" :title="gpu.name">{{ gpu.name }}</span>
                    <span v-if="!mini" class="badge theme-secondary flex-shrink-0 mini-pill"
                        >{{ t(gpu.vendor === 'nvidia' ? 'system.monitor.vendorNvidia' : 'system.monitor.vendorAmd') }} {{ gpu.index }}</span
                    >
                </div>
                <MiniMeter
                    :label="t('system.monitor.miniMemory')"
                    :name="t('system.monitor.memory')"
                    :percent="percentOf(gpu.memoryUsedMb, gpu.memoryTotalMb)"
                    :value="formatUsage(gpu.memoryUsedMb * MB, gpu.memoryTotalMb * MB)"
                    :detail="formatUsageExact(gpu.memoryUsedMb * MB, gpu.memoryTotalMb * MB)"
                    theme="info"
                />
                <MiniMeter
                    v-if="gpu.utilizationPct !== null"
                    :label="t('system.monitor.miniUtilization')"
                    :name="t('system.monitor.utilization')"
                    :percent="gpu.utilizationPct"
                    :theme="loadTheme(gpu.utilizationPct)"
                />
                <div v-if="!mini" class="d-flex flex-wrap justify-content-between gap-x-2 mini-text">
                    <span v-if="gpu.temperatureC !== null" :class="{ 'fg-danger': gpu.temperatureC > HOT_C }">
                        <span class="fg-2 me-1">{{ t('system.monitor.temperature') }}</span>{{ Math.round(gpu.temperatureC) }}°C
                    </span>
                    <span v-if="gpu.powerDrawW !== null"
                        ><span class="fg-2 me-1">{{ t('system.monitor.power') }}</span
                        >{{ Math.round(gpu.powerDrawW) }} W</span
                    >
                    <span v-if="formatPcie(gpu.pcieGen, gpu.pcieWidth)">{{ formatPcie(gpu.pcieGen, gpu.pcieWidth) }}</span>
                </div>
            </div>
            <div class="d-flex flex-column gap-1">
                <span class="mini-text fw-semibold">{{ t('system.monitor.system') }}</span>
                <MiniMeter
                    :label="t('system.monitor.miniRam')"
                    :name="t('system.monitor.ram')"
                    :percent="ram"
                    :value="formatUsage(view.system.ram.usedBytes, view.system.ram.totalBytes)"
                    :detail="formatUsageExact(view.system.ram.usedBytes, view.system.ram.totalBytes)"
                    theme="info"
                />
                <MiniMeter :label="t('system.monitor.cpu')" :name="t('system.monitor.cpu')" :percent="view.system.cpu.overallPercent" :theme="loadTheme(view.system.cpu.overallPercent)" />
                <CoreStrip v-if="!mini" compact :per-core="view.system.cpu.perCore" :core-count="view.system.cpu.coreCount" />
                <MiniMeter
                    v-if="!mini"
                    :label="t('system.monitor.miniDisk')"
                    :name="t('system.monitor.disk')"
                    :percent="disk"
                    :value="formatUsage(view.system.disk.usedBytes, view.system.disk.totalBytes)"
                    :detail="formatUsageExact(view.system.disk.usedBytes, view.system.disk.totalBytes)"
                    theme="accent"
                />
            </div>
        </template>
    </div>
</template>

<style scoped>
.mini-text {
    font-size: 0.65rem;
}
.mini-pill {
    --bs-badge-font-size: 0.5rem;
    min-height: 0;
    padding: 0.1rem 0.35rem;
    line-height: 1;
}
</style>
