<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { loadTheme, monitorGauges, type MonitorGauge } from './common/monitor.ts';
import { useMonitor } from './common/use-monitor.ts';

// The monitor's tiniest view (docs/monitor.md): one gauge for everything, the same size however many cards there are.
// The outer ring, a circle open at the bottom, is split into one section per graphics card, each filled as far as that
// card's load; the CPU is the inner ring. Each part is coloured as the bars are; the tooltip lists them all. It reads
// the machine while mounted.

/** `small` for the menu's icon strip. */
defineProps<{ small?: boolean }>();

const { view } = useMonitor();

const gauges = computed(() => (view.value ? monitorGauges(view.value.gpus, view.value.system.cpu.overallPercent, t('system.monitor.cpu')) : []));

const START = 135; // degrees, clockwise from the right: the bottom left
const SWEEP = 270; // to the bottom right, over the top
const GAP = 8; // degrees between two cards' sections

/** An arc of radius r around (20, 20) from angle a to b (degrees, clockwise from the right). */
function arc(r: number, a: number, b: number): string {
    const point = (deg: number) => {
        const rad = (deg * Math.PI) / 180;
        return `${(20 + r * Math.cos(rad)).toFixed(2)} ${(20 + r * Math.sin(rad)).toFixed(2)}`;
    };
    return `M ${point(a)} A ${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${point(b)}`;
}

interface Part extends MonitorGauge {
    d: string;
    theme: string;
}

function part(gauge: MonitorGauge, d: string): Part {
    return { ...gauge, d, theme: gauge.percent === null ? 'secondary' : loadTheme(gauge.percent) };
}

const parts = computed(() => {
    const cards = gauges.value.filter((gauge) => gauge.key !== 'cpu');
    const cpu = gauges.value.find((gauge) => gauge.key === 'cpu');
    const each = (SWEEP - GAP * (cards.length - 1)) / Math.max(cards.length, 1);
    const outer = cards.map((card, i) => part(card, arc(15.5, START + i * (each + GAP), START + i * (each + GAP) + each)));
    return { outer, inner: cpu ? part(cpu, arc(cards.length ? 8.5 : 15.5, START, START + SWEEP)) : null };
});

const title = computed(() =>
    gauges.value
        .map((gauge) => {
            const name = gauge.key === 'cpu' ? gauge.name : `${gauge.label} (${gauge.name})`;
            return gauge.percent === null ? t('system.monitor.gaugeNone', { name }) : t('system.monitor.gauge', { name, percent: gauge.percent });
        })
        .join('\n')
);
</script>

<template>
    <div class="d-flex py-2 border-top" :class="small ? 'justify-content-center px-2' : 'justify-content-start px-3'">
        <svg viewBox="0 0 40 40" class="monitor-rings" :class="{ small }" role="img" :aria-label="title">
            <title>{{ title }}</title>
            <g v-for="item in [...parts.outer, ...(parts.inner ? [parts.inner] : [])]" :key="item.key" :class="`theme-${item.theme}`">
                <path :d="item.d" pathLength="100" class="ring-track" />
                <path v-if="item.percent" :d="item.d" pathLength="100" class="ring-fill" :stroke-dasharray="`${item.percent} 100`" />
            </g>
        </svg>
    </div>
</template>

<style scoped>
.monitor-rings {
    width: 2.25rem;
    height: 2.25rem;
    display: block;
}

.monitor-rings.small {
    width: 1.75rem;
    height: 1.75rem;
}

.ring-track,
.ring-fill {
    fill: none;
    stroke-width: 5;
}

.ring-track {
    stroke: var(--bs-border-color);
}

.ring-fill {
    stroke: var(--bs-theme-base);
    transition: stroke-dasharray 0.4s ease;
}

@media (prefers-reduced-motion: reduce) {
    .ring-fill {
        transition: none;
    }
}
</style>
