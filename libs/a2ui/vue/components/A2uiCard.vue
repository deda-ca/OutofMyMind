<script setup lang="ts">
import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, useSurface } from '../context.ts';
import A2uiNode from './A2uiNode.vue';

/** Card: one child in a box. */
defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
</script>

<template>
    <div class="card" v-bind="ariaOf(surface, component, scope)">
        <div class="card-body p-3">
            <A2uiNode :id="String(component.child)" :scope="scope" />
        </div>
    </div>
</template>
