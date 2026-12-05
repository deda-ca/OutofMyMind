<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, childrenOf, useSurface } from '../context.ts';
import A2uiNode from './A2uiNode.vue';

/** List: its children, or a template's component once per item, down the page or across it (scrolling). */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
const children = computed(() => childrenOf(surface, props.component.children, props.scope));
const horizontal = computed(() => props.component.direction === 'horizontal');
</script>

<template>
    <ul class="list-unstyled d-flex gap-2 mb-0" :class="horizontal ? 'flex-row overflow-auto' : 'flex-column'" v-bind="ariaOf(surface, component, scope)">
        <li v-for="child in children" :key="child.key">
            <A2uiNode :id="child.id" :scope="child.scope" />
        </li>
        <li v-if="children.length === 0" class="text-sm fg-2">{{ surface.t.value('surface.empty') }}</li>
    </ul>
</template>
