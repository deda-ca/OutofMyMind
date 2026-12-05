<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { getAt, resolvePath, type Scope } from '../../core/data.ts';
import { chartSeries, chartSource, formatValue } from '../../core/format.ts';
import { isBinding } from '../../core/functions.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, useSurface } from '../context.ts';

/**
 * Chart (Jarvis's catalog; docs/a2ui.md, Chart: drawn by Mermaid): the rows bound now turned into Mermaid source (only
 * numbers and escaped labels), drawn by the host's `drawDiagram`. Without one, or when it can't, the points as a small table.
 */
type Kind = 'line' | 'bar' | 'pie';
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
const where = computed(() => ({ locale: surface.locale.value, timeZone: surface.timeZone.value }));

const rows = computed(() => {
    const list = isBinding(props.component.rows) ? getAt(surface.data.value, resolvePath(props.component.rows['@path'], props.scope)) : undefined;
    return Array.isArray(list) ? (list.filter((row) => row !== null && typeof row === 'object') as Record<string, unknown>[]) : [];
});
const chart = computed(() => ({
    kind: props.component.kind as Kind,
    x: String(props.component.x),
    y: props.component.y as string | string[],
    ...(props.component.groupBy ? { groupBy: props.component.groupBy as { by: 'day' | 'week' | 'month'; value?: 'sum' | 'avg' | 'last' } } : {}),
    ...(typeof props.component.label === 'string' ? { label: props.component.label } : {}),
    ...(typeof props.component.unit === 'string' ? { unit: props.component.unit } : {})
}));
const series = computed(() => chartSeries(rows.value, chart.value, where.value));
const source = computed(() => chartSource(chart.value, series.value));
const height = computed(() => (typeof props.component.height === 'number' ? props.component.height : 240));

const svg = ref('');
const failed = ref(false);
const drawing = ref(false);
let asked = 0;

watch(
    [source, () => surface.drawDiagram.value],
    async ([text, draw]) => {
        const mine = ++asked;
        svg.value = '';
        failed.value = false;
        if (!draw || rows.value.length === 0) return;
        drawing.value = true;
        try {
            const result = await draw(text);
            if (mine !== asked) return;
            if ('svg' in result) svg.value = result.svg;
            else failed.value = true;
        } catch {
            if (mine === asked) failed.value = true;
        } finally {
            if (mine === asked) drawing.value = false;
        }
    },
    { immediate: true }
);
</script>

<template>
    <figure class="mb-0" v-bind="ariaOf(surface, component, scope)">
        <figcaption v-if="component.label && !svg" class="text-sm fw-semibold mb-1">{{ component.label }}</figcaption>
        <div v-if="rows.length === 0" class="text-sm fg-2">{{ surface.t.value('chart.none') }}</div>
        <!-- eslint-disable-next-line vue/no-v-html -- the host's drawing, already cleaned (docs/a2ui.md, Chart: drawn by Mermaid) -->
        <div v-else-if="svg" class="a2ui-chart" :style="{ maxHeight: `${height}px` }" role="img" :aria-label="String(component.label ?? component.id)" v-html="svg"></div>
        <div v-else-if="drawing" class="text-sm fg-2">{{ surface.t.value('chart.drawing') }}</div>
        <template v-else>
            <div v-if="failed" class="text-xs fg-2 mb-1">{{ surface.t.value('chart.failed') }}</div>
            <table class="table table-sm text-sm mb-0">
                <thead>
                    <tr>
                        <th scope="col">{{ chart.x }}</th>
                        <th v-for="line in series.series" :key="line.name" scope="col" class="text-end">{{ line.name }}{{ chart.unit ? ` (${chart.unit})` : '' }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="(label, index) in series.labels" :key="index">
                        <td>{{ label }}</td>
                        <td v-for="line in series.series" :key="line.name" class="text-end">{{ formatValue(line.values[index], 'number', where) }}</td>
                    </tr>
                </tbody>
            </table>
        </template>
    </figure>
</template>

<style scoped>
.a2ui-chart :deep(svg) {
    max-width: 100%;
    height: auto;
}
</style>
