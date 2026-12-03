<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { loadTheme } from './common/monitor.ts';

// One small gauge of the monitor's gauges (docs/monitor.md): a circle open at the bottom (three quarters of it), filled
// as far as the load, the percent inside and a short label under it (NV0, AMD, CPU). Coloured as the bars are: calm,
// warm, hot.

const props = defineProps<{
    label: string;
    /** The card's or the CPU's full name, for the tooltip and screen readers. */
    name: string;
    /** 0 to 100; null when it isn't reported. */
    percent: number | null;
}>();

// The arc: a circle of radius 14 around (18, 18), from 135° (bottom left) over the top to 45° (bottom right). Its length
// is set to 100, so the filled part is a dash as long as the percent.
const ARC = 'M 8.1 27.9 A 14 14 0 1 1 27.9 27.9';

const theme = computed(() => (props.percent === null ? 'secondary' : loadTheme(props.percent)));
const title = computed(() => (props.percent === null ? t('system.monitor.gaugeNone', { name: props.name }) : t('system.monitor.gauge', { name: props.name, percent: props.percent })));
</script>

<template>
    <div class="d-flex flex-column align-items-center mini-gauge" :title="title" role="meter" :aria-label="title" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="percent ?? undefined">
        <svg viewBox="0 0 36 36" class="mini-gauge-dial" :class="`theme-${theme}`" aria-hidden="true">
            <path :d="ARC" pathLength="100" class="mini-gauge-track" />
            <path v-if="percent !== null && percent > 0" :d="ARC" pathLength="100" class="mini-gauge-fill" :stroke-dasharray="`${percent} 100`" />
            <text x="18" y="21" text-anchor="middle" class="mini-gauge-value">{{ percent ?? '–' }}</text>
        </svg>
        <span class="mini-gauge-label fg-2" aria-hidden="true">{{ label }}</span>
    </div>
</template>

<style scoped>
.mini-gauge {
    width: 2.5rem;
}

.mini-gauge-dial {
    width: 2.25rem;
    height: 2.25rem;
    display: block;
}

.mini-gauge-track,
.mini-gauge-fill {
    fill: none;
    stroke-width: 4;
    stroke-linecap: round;
}

.mini-gauge-track {
    stroke: var(--bs-border-color);
}

.mini-gauge-fill {
    stroke: var(--bs-theme-base);
    transition: stroke-dasharray 0.4s ease;
}

.mini-gauge-value {
    fill: currentColor;
    font-size: 9px;
    font-weight: 600;
}

.mini-gauge-label {
    font-size: 0.55rem;
    line-height: 1;
    margin-top: -0.2rem;
    letter-spacing: 0.02em;
}

@media (prefers-reduced-motion: reduce) {
    .mini-gauge-fill {
        transition: none;
    }
}
</style>
