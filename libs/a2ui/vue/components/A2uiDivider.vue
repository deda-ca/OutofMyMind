<script setup lang="ts">
import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';

/** Divider: a line across, or down between things in a row. */
defineProps<{ component: A2uiComponent; scope: Scope }>();
</script>

<template>
    <div v-if="component.axis === 'vertical'" class="vr h-100" role="separator" aria-orientation="vertical"></div>
    <hr v-else class="my-1" />
</template>
