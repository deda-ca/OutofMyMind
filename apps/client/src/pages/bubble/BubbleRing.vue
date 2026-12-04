<script setup lang="ts">
import { computed } from 'vue';

/**
 * A thin ring round the Jarvis bubble (docs/bubble.md, Step 4): it fills as a reading goes on, sentence by sentence, is
 * whole while a reply is said, and pulses while Jarvis speaks. Only drawn: the bubble under it takes the clicks.
 */
const props = defineProps<{
    /** 0 to 1. */
    progress: number;
    /** Jarvis is speaking now (not paused). */
    pulsing: boolean;
}>();

const RADIUS = 33;
const LENGTH = 2 * Math.PI * RADIUS;
const offset = computed(() => LENGTH * (1 - Math.min(1, Math.max(0, props.progress))));
</script>

<template>
    <svg class="bubble-ring" :class="{ 'is-pulsing': pulsing }" viewBox="0 0 72 72" aria-hidden="true">
        <circle class="ring-track" cx="36" cy="36" :r="RADIUS" />
        <circle class="ring-fill" cx="36" cy="36" :r="RADIUS" :stroke-dasharray="LENGTH" :stroke-dashoffset="offset" />
    </svg>
</template>

<style scoped>
/* Centred on the 56 px bubble, a little outside it. */
.bubble-ring {
    position: absolute;
    inset: -8px;
    width: 72px;
    height: 72px;
    pointer-events: none;
    /* From the top, clockwise. */
    transform: rotate(-90deg);
}

.bubble-ring circle {
    fill: none;
    stroke-width: 3;
}

.ring-track {
    stroke: color-mix(in srgb, var(--bs-primary-border) 45%, transparent);
}

.ring-fill {
    stroke: var(--bs-primary-fg);
    stroke-linecap: round;
    transition: stroke-dashoffset 0.4s ease;
}

.is-pulsing {
    animation: ring-pulse 1.8s ease-in-out infinite;
}

@keyframes ring-pulse {
    50% {
        opacity: 0.55;
        filter: drop-shadow(0 0 4px var(--bs-primary-fg));
    }
}

@media (prefers-reduced-motion: reduce) {
    .is-pulsing,
    .ring-fill {
        animation: none;
        transition: none;
    }
}
</style>
