<script setup lang="ts">
import { computed, ref } from 'vue';

import type { Shown } from '../api/index.ts';
import { ownText, type Translate } from './text.ts';
import { childrenOf, isContainer, leafText } from './typed.ts';

/**
 * Display JSON as a tree (docs/ledger-viewer.md, A record): folded below `open` levels (2), typed values shown as what
 * they are, a masked value as its type.
 */
const props = withDefaults(defineProps<{ value: Shown; label?: string; depth?: number; open?: number; t?: Translate }>(), { label: undefined, depth: 0, open: 2, t: undefined });

const tr = computed<Translate>(() => props.t ?? ownText);
const container = computed(() => isContainer(props.value));
const leaf = computed(() => leafText(props.value, tr.value));
const children = computed(() => childrenOf(props.value) ?? []);
const expanded = ref(props.depth < props.open);
</script>

<template>
    <div :class="{ 'lv-json font-monospace text-sm text-break': depth === 0 }">
        <template v-if="container">
            <button type="button" class="lv-toggle btn-text btn-sm" :aria-expanded="expanded" :title="expanded ? tr('json.collapse') : tr('json.expand')" @click="expanded = !expanded">
                <i :class="expanded ? 'fa-solid fa-caret-down' : 'fa-solid fa-caret-right'" aria-hidden="true"></i>
                <span v-if="label !== undefined" class="lv-key">{{ label }}:</span>
                <span class="fg-3">{{ leaf.text }}</span>
                <span v-if="leaf.badge" class="badge theme-secondary ms-1">{{ leaf.badge }}</span>
            </button>
            <div v-if="expanded" class="lv-children">
                <JsonTree v-for="child in children" :key="child.key" :value="child.value" :label="child.key" :depth="depth + 1" :open="open" :t="t" />
            </div>
        </template>
        <div v-else class="lv-leaf">
            <span v-if="label !== undefined" class="lv-key">{{ label }}: </span>
            <span :class="`lv-${leaf.kind}`" :title="leaf.title">{{ leaf.text }}</span>
            <span v-if="leaf.badge" class="badge theme-secondary ms-1">{{ leaf.badge }}</span>
        </div>
    </div>
</template>

<style scoped>
.lv-toggle {
    padding: 0;
    font: inherit;
    text-align: start;
}
.lv-children {
    margin-left: 0.35rem;
    padding-left: 1rem;
    border-left: 1px solid var(--bs-border-color);
}
.lv-leaf {
    padding-left: 1rem;
}
.lv-key {
    color: var(--bs-fg-2);
    margin-right: 0.25rem;
}
.lv-string,
.lv-cut {
    color: var(--bs-success-fg);
}
.lv-number,
.lv-bigint,
.lv-special {
    color: var(--bs-info-fg);
}
.lv-boolean,
.lv-null,
.lv-undefined {
    color: var(--bs-warning-fg);
}
.lv-date,
.lv-regex,
.lv-bytes {
    color: var(--bs-primary-fg);
}
.lv-masked {
    color: var(--bs-fg-3);
    font-style: italic;
}
</style>
