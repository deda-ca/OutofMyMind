<script setup lang="ts">
// The menu's small bar: a short label (a letter, or CPU) and the bar, with no figure. `name` is the full name, for screen
// readers and the tooltip.
defineProps<{
    label: string;
    name: string;
    /** 0 to 100. */
    percent: number;
    /** The Bootstrap theme of the bar. */
    theme: string;
}>();
</script>

<template>
    <div class="d-flex align-items-center gap-2 mini-text" :title="`${name}: ${percent}%`">
        <span class="fg-2 mini-label" aria-hidden="true">{{ label }}</span>
        <div class="progress flex-grow-1" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" :aria-label="name" style="--bs-progress-height: 0.4rem">
            <div class="progress-bar" :class="`theme-${theme}`" :style="{ width: `${percent}%` }"></div>
        </div>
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
</style>
