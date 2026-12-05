<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, textOf, useSurface } from '../context.ts';

/** Text: simple Markdown through the host's renderer (no links, images or HTML), or plain text without one. `caption` is small and muted. */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
const text = computed(() => textOf(surface, props.component.text, props.scope));
const html = computed(() => (surface.markdown.value ? surface.markdown.value(text.value) : null));
const caption = computed(() => props.component.variant === 'caption');
</script>

<template>
    <!-- eslint-disable-next-line vue/no-v-html -- the host's Markdown, cleaned of links, images and HTML (docs/a2ui.md, The renderer) -->
    <div v-if="html !== null" class="a2ui-text" :class="{ 'text-sm fg-2': caption }" v-bind="ariaOf(surface, component, scope)" v-html="html"></div>
    <div v-else class="a2ui-text a2ui-plain" :class="{ 'text-sm fg-2': caption }" v-bind="ariaOf(surface, component, scope)">{{ text }}</div>
</template>

<style scoped>
.a2ui-plain {
    white-space: pre-wrap;
}

.a2ui-text :deep(> :last-child) {
    margin-bottom: 0;
}
</style>
