<script setup lang="ts">
// One labelled bar: what it measures, how full it is, and the figure beside it.
defineProps<{
    label: string;
    /** 0 to 100. */
    percent: number;
    /** The figure shown at the right (`4.0 GB / 16.0 GB`). */
    value: string;
    /** The Bootstrap theme of the bar. */
    theme: string;
}>();
</script>

<template>
    <div class="d-flex align-items-center gap-2 text-sm">
        <span class="fg-2 meter-label">{{ label }}</span>
        <div class="progress flex-grow-1" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" :aria-label="label" style="--bs-progress-height: 0.5rem">
            <div class="progress-bar" :class="`theme-${theme}`" :style="{ width: `${percent}%` }"></div>
        </div>
        <span class="text-end text-nowrap meter-value">{{ value }}</span>
    </div>
</template>

<style scoped>
.meter-label {
    width: 5.5rem;
    flex: none;
}
.meter-value {
    min-width: 8.5rem;
    font-variant-numeric: tabular-nums;
}
</style>
