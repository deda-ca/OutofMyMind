<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { monitorGauges } from './common/monitor.ts';
import { useMonitor } from './common/use-monitor.ts';
import MiniGauge from './MiniGauge.vue';

// The monitor's smallest view (docs/monitor.md): one gauge per graphics card and one for the CPU, their load only (no
// memory, no disk): side by side in the open menu, one under the other (`vertical`) in the icon strip. It reads the
// machine while mounted.

defineProps<{ vertical?: boolean }>();

const { view } = useMonitor();

const gauges = computed(() => (view.value ? monitorGauges(view.value.gpus, view.value.system.cpu.overallPercent, t('system.monitor.cpu')) : []));
</script>

<template>
    <div class="d-flex align-items-center gap-1 py-2 border-top" :class="vertical ? 'flex-column' : 'flex-wrap justify-content-start px-3'">
        <MiniGauge v-for="gauge in gauges" :key="gauge.key" :label="gauge.label" :name="gauge.name" :percent="gauge.percent" />
    </div>
</template>
