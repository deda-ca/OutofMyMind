<script setup lang="ts">
// The menu's small bar: a short label (a letter, or CPU), the bar, and its figure after it (`9.6/24G`, or the percent when
// none is given). The label and the figure have fixed widths, so every bar starts and ends at the same place. `name` is the
// full name, for screen readers and the tooltip.
defineProps<{
    label: string;
    name: string;
    /** 0 to 100. */
    percent: number;
    /** The Bootstrap theme of the bar. */
    theme: string;
    /** What the bar shows, as text (`9.6/24G`); the percent when left out. */
    value?: string;
}>();
</script>

<template>
    <div class="d-flex align-items-center gap-2 mini-text" :title="value ? `${name}: ${value} (${percent}%)` : `${name}: ${percent}%`">
        <span class="fg-2 mini-label" aria-hidden="true">{{ label }}</span>
        <div class="progress flex-grow-1" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" :aria-label="name" style="--bs-progress-height: 0.4rem">
            <div class="progress-bar" :class="`theme-${theme}`" :style="{ width: `${percent}%` }"></div>
        </div>
        <span class="fg-2 mini-value" aria-hidden="true">{{ value ?? `${percent}%` }}</span>
    </div>
</template>

<style scoped>
.mini-text {
    font-size: 0.65rem;
}
.mini-label {
    width: 2rem;
    flex: none;
}
.mini-value {
    width: 3.75rem;
    flex: none;
    text-align: end;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}
</style>
