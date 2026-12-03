<script setup lang="ts">
import { shallowRef } from 'vue';
import { t } from '../../i18n/index.ts';
import { nextMonitorMode, readMonitorMode, writeMonitorMode } from './common/monitor.ts';
import MonitorGauges from './MonitorGauges.vue';
import MonitorPanel from './MonitorPanel.vue';
import MonitorRings from './MonitorRings.vue';

// The system monitor at the bottom of the menu (docs/monitor.md), in four states: full, mini, gauges (one small
// gauge per graphics card and the CPU) and rings (all of them in one gauge). A double click anywhere on it goes to the next state, remembered in this browser.
// In the icon strip (`rail`) there is room only for the gauges, one under the other, or the rings when that is the state.

defineProps<{ rail?: boolean }>();

const mode = shallowRef(readMonitorMode());

function next(): void {
    mode.value = nextMonitorMode(mode.value);
    writeMonitorMode(mode.value);
}
</script>

<template>
    <MonitorRings v-if="rail && mode === 'rings'" small class="monitor-surface" />
    <MonitorGauges v-else-if="rail" vertical class="monitor-surface" />
    <MonitorRings v-else-if="mode === 'rings'" class="monitor-surface" :title="t('system.monitor.next')" @dblclick="next" />
    <MonitorGauges v-else-if="mode === 'gauges'" class="monitor-surface" :title="t('system.monitor.next')" @dblclick="next" />
    <MonitorPanel v-else :mini="mode === 'mini'" class="monitor-surface" :title="t('system.monitor.next')" @dblclick="next" />
</template>

<style scoped>
.monitor-surface {
    user-select: none;
}
</style>
