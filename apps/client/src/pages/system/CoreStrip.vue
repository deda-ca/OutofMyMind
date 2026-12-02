<script setup lang="ts">
import { loadTheme } from './common/monitor.ts';
import { t } from '../../i18n/index.ts';

// One thin bar per CPU core, as tall as the core is busy (docs/monitor.md). Used by the menu's mini monitor.

defineProps<{ perCore: readonly number[]; coreCount: number; /** Thinner bars with no gaps to speak of, so any number of cores fits a narrow space without a scroll bar. */ compact?: boolean }>();
</script>

<template>
    <div class="cores d-flex align-items-end bg-1 rounded py-1" :class="compact ? 'is-compact px-1' : 'gap-1 px-2'" role="img" :aria-label="t('system.monitor.cores', { count: coreCount })">
        <div
            v-for="(percent, core) in perCore"
            :key="core"
            class="core"
            :class="`theme-${loadTheme(percent)}`"
            :style="{ height: `${Math.max(4, percent)}%` }"
            :title="t('system.monitor.core', { core, percent })"
        ></div>
    </div>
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
.cores.is-compact {
    height: 1.25rem;
    gap: 1px;
    overflow: hidden;
}
.is-compact .core {
    flex: 1 1 0;
    min-width: 0;
    max-width: 6px;
}
</style>
