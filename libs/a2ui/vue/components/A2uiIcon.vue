<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, valueOf, useSurface } from '../context.ts';
import { iconClass } from '../icons.ts';

/** Icon: one of the catalog's names, as Font Awesome (the host's). Never a path the agent drew. */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
const classes = computed(() => iconClass(valueOf(surface, props.component.name, props.scope)));
const aria = computed(() => ariaOf(surface, props.component, props.scope));
</script>

<template>
    <i v-if="classes" :class="classes" :aria-hidden="aria['aria-label'] ? undefined : 'true'" v-bind="aria"></i>
</template>
