<script setup lang="ts">
import { shallowRef } from 'vue';
import { t } from '../../i18n/index.ts';
import { nextMonitorMode, readMonitorMode, writeMonitorMode } from './common/monitor.ts';
import MonitorGauges from './MonitorGauges.vue';
import MonitorPanel from './MonitorPanel.vue';

// The system monitor at the bottom of the menu (docs/monitor.md), in three states: full, mini, and gauges (one small
// gauge per graphics card and the CPU). A double click anywhere on it goes to the next state, remembered in this browser.
// In the icon strip (`rail`) there is room only for the gauges, so they show whatever the state.

defineProps<{ rail?: boolean }>();

const mode = shallowRef(readMonitorMode());

function next(): void {
    mode.value = nextMonitorMode(mode.value);
    writeMonitorMode(mode.value);
}
</script>

<template>
    <MonitorGauges v-if="rail" class="monitor-surface" />
    <MonitorGauges v-else-if="mode === 'gauges'" class="monitor-surface" :title="t('system.monitor.next')" @dblclick="next" />
    <MonitorPanel v-else :mini="mode === 'mini'" class="monitor-surface" :title="t('system.monitor.next')" @dblclick="next" />
</template>

<style scoped>
.monitor-surface {
    user-select: none;
}
</style>
