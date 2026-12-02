<script setup lang="ts">
import { shallowRef } from 'vue';
import { t } from '../../i18n/index.ts';
import { nextMonitorMode, readMonitorMode, writeMonitorMode } from './common/monitor.ts';
import MonitorPanel from './MonitorPanel.vue';

// The system monitor at the bottom of the open menu (docs/monitor.md), in three states: full, mini and docked (one small
// icon, and nothing is read from the server). A double click anywhere on it goes to the next state; the docked icon is a button, and one click brings the monitor back. The state is remembered
// in this browser.

const mode = shallowRef(readMonitorMode());

function next(): void {
    mode.value = nextMonitorMode(mode.value);
    writeMonitorMode(mode.value);
}
</script>

<template>
    <MonitorPanel v-if="mode !== 'docked'" :mini="mode === 'mini'" class="monitor-surface" :title="t('system.monitor.next')" @dblclick="next" />
    <div v-else class="px-3 py-2 border-top">
        <button type="button" class="btn-text btn-icon btn-sm" :title="t('system.monitor.show')" :aria-label="t('system.monitor.show')" @click="next">
            <i class="fa-solid fa-gauge-high" aria-hidden="true"></i>
        </button>
    </div>
</template>

<style scoped>
.monitor-surface {
    user-select: none;
}
</style>
