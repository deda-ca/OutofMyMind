<script setup lang="ts">
import { computed } from 'vue';

import type { Shown } from '../api/index.ts';
import { diff } from './diff.ts';
import { ownText, type Translate } from './text.ts';
import { isContainer, leafText } from './typed.ts';

/** Two values' diff, field by field (diff.ts): what was added, removed, changed or moved; the fields the same, folded. */
const props = defineProps<{ before?: Shown; after?: Shown; maskedChanged?: string[]; t?: Translate }>();

const tr = computed<Translate>(() => props.t ?? ownText);
const result = computed(() => diff(props.before, props.after, props.maskedChanged ?? []));

function text(value: Shown | undefined): string {
    if (value === undefined) return '';
    return isContainer(value) ? JSON.stringify(value) : leafText(value, tr.value).text;
}

function masked(path: string): boolean {
    return (props.maskedChanged ?? []).includes(path);
}
</script>

<template>
    <div class="font-monospace text-sm text-break">
        <div v-if="!result.lines.length" class="fg-2">{{ tr('diff.none') }}</div>
        <div v-for="line in result.lines" :key="`${line.kind}:${line.path}`" class="lv-line d-flex flex-wrap gap-2 align-items-baseline">
            <span class="fw-semibold">{{ line.path || '·' }}</span>
            <span class="badge" :class="line.kind === 'added' ? 'theme-success' : line.kind === 'removed' ? 'theme-danger' : 'theme-secondary'">{{
                masked(line.path) ? tr('diff.masked') : line.kind === 'moved' ? tr('diff.moved', { from: line.from ?? '' }) : tr(`diff.${line.kind}`)
            }}</span>
            <span v-if="line.before !== undefined && !masked(line.path)" class="lv-before">- {{ text(line.before) }}</span>
            <span v-if="line.after !== undefined && !masked(line.path)" class="lv-after">+ {{ text(line.after) }}</span>
        </div>
        <div v-if="result.same" class="fg-3 mt-1">{{ tr('diff.same', { count: result.same }) }}</div>
    </div>
</template>

<style scoped>
.lv-line {
    padding: 0.1rem 0;
}
.lv-before {
    color: var(--bs-danger-fg);
}
.lv-after {
    color: var(--bs-success-fg);
}
</style>
