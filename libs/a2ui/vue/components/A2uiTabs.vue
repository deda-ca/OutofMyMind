<script setup lang="ts">
import { computed, ref } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, domId, textOf, useSurface } from '../context.ts';
import A2uiNode from './A2uiNode.vue';

/** Tabs: a title each, one child shown at a time. */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
const open = ref(0);
const tabs = computed(() => ((props.component.tabs ?? []) as { title: unknown; child: string }[]).map((tab) => ({ title: textOf(surface, tab.title, props.scope), child: tab.child })));
const base = computed(() => domId(surface, props.component, props.scope));
</script>

<template>
    <div v-bind="ariaOf(surface, component, scope)">
        <div class="nav nav-tabs mb-2" role="tablist">
            <button
                v-for="(tab, index) in tabs"
                :id="`${base}-tab-${index}`"
                :key="index"
                type="button"
                class="nav-link"
                :class="{ active: open === index }"
                role="tab"
                :aria-selected="open === index"
                :aria-controls="`${base}-panel-${index}`"
                @click="open = index"
            >
                {{ tab.title }}
            </button>
        </div>
        <div v-for="(tab, index) in tabs" v-show="open === index" :id="`${base}-panel-${index}`" :key="index" role="tabpanel" :aria-labelledby="`${base}-tab-${index}`">
            <A2uiNode :id="tab.child" :scope="scope" />
        </div>
    </div>
</template>
