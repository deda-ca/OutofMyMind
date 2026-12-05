<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, childrenOf, useSurface } from '../context.ts';
import A2uiNode from './A2uiNode.vue';

/** Row and Column: children side by side (wrapping on a narrow screen) or one under the other; a child's `weight` is its flex-grow. */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();

const JUSTIFY: Record<string, string> = {
    start: 'justify-content-start',
    center: 'justify-content-center',
    end: 'justify-content-end',
    spaceBetween: 'justify-content-between',
    spaceAround: 'justify-content-around',
    spaceEvenly: 'justify-content-evenly'
};
const ALIGN: Record<string, string> = { start: 'align-items-start', center: 'align-items-center', end: 'align-items-end', stretch: 'align-items-stretch' };

const row = computed(() => props.component.component === 'Row');
const children = computed(() => childrenOf(surface, props.component.children, props.scope));
const classes = computed(() => [
    'd-flex gap-2',
    row.value ? 'flex-row flex-wrap' : 'flex-column',
    JUSTIFY[String(props.component.justify)] ?? '',
    ALIGN[String(props.component.align ?? (row.value ? 'stretch' : 'stretch'))] ?? ''
]);

/** A child's own box: grown by its weight; in a stretched row, every child grows alike. */
function childStyle(id: string): Record<string, string> {
    const weight = surface.byId.value.get(id)?.weight;
    if (typeof weight === 'number') return { flex: `${weight} 1 0`, minWidth: row.value ? '7rem' : '0' };
    if (row.value && props.component.justify === 'stretch') return { flex: '1 1 0', minWidth: '7rem' };
    return {};
}
</script>

<template>
    <div :class="classes" v-bind="ariaOf(surface, component, scope)">
        <div v-for="child in children" :key="child.key" :style="childStyle(child.id)">
            <A2uiNode :id="child.id" :scope="child.scope" />
        </div>
    </div>
</template>
