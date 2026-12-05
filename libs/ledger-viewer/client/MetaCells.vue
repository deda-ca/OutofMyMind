<script setup lang="ts">
import type { ShownMeta } from '../api/index.ts';
import type { Linker } from './text.ts';
import { isContainer, leafText } from './typed.ts';

/** A change's meta, the host's columns of it, each linked when the host links that field. */
const props = defineProps<{ meta?: ShownMeta; columns: string[]; link?: Linker }>();

function text(field: string): string {
    const value = props.meta?.[field];
    if (value === undefined) return '';
    return isContainer(value) ? JSON.stringify(value) : typeof value === 'string' ? value : leafText(value).text;
}

function href(field: string): string | null {
    const value = props.meta?.[field];
    return value === undefined || !props.link ? null : props.link({ meta: field, value });
}
</script>

<template>
    <td v-for="field in columns" :key="field" class="text-nowrap">
        <a v-if="href(field)" :href="href(field)!">{{ text(field) }}</a>
        <template v-else>{{ text(field) }}</template>
    </td>
</template>
