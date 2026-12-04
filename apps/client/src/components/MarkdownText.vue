<script setup lang="ts">
import { computed } from 'vue';
import { renderMarkdown } from '../markdown.ts';

/** Text formatted as Markdown (headings, lists, bold, code, tables, links), sized to sit in a conversation, not read like a document. */
const props = defineProps<{ text: string; /** Images at a path are left as placeholders for the page to fill (docs/workspace.md). */ localImages?: boolean }>();
const html = computed(() => renderMarkdown(props.text, { localImages: props.localImages }));
</script>

<template>
    <!-- Sanitized with DOMPurify (markdown.ts). -->
    <div class="md" v-html="html"></div>
</template>

<style scoped>
.md {
    min-width: 0;
    overflow-wrap: anywhere;
}
.md :deep(> :first-child) {
    margin-top: 0;
}
.md :deep(> :last-child) {
    margin-bottom: 0;
}
.md :deep(p),
.md :deep(ul),
.md :deep(ol),
.md :deep(blockquote),
.md :deep(pre),
.md :deep(table) {
    margin-block: 0 0.6em;
}
.md :deep(ul),
.md :deep(ol) {
    padding-inline-start: 1.4em;
}
.md :deep(li > ul),
.md :deep(li > ol),
.md :deep(li > p) {
    margin-bottom: 0;
}
.md :deep(h1),
.md :deep(h2),
.md :deep(h3),
.md :deep(h4),
.md :deep(h5),
.md :deep(h6) {
    margin-block: 0.8em 0.35em;
    font-size: 1.05em;
    font-weight: 650;
    line-height: 1.3;
    color: inherit;
}
.md :deep(h1) {
    font-size: 1.2em;
}
.md :deep(h2) {
    font-size: 1.12em;
}
.md :deep(a) {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 0.15em;
}
.md :deep(code) {
    padding: 0.1em 0.35em;
    border-radius: 0.25rem;
    font-size: 0.88em;
    background: color-mix(in oklab, currentColor 10%, transparent);
}
.md :deep(pre) {
    padding: 0.6rem 0.8rem;
    border-radius: 0.375rem;
    overflow-x: auto;
    font-size: 0.85em;
    background: color-mix(in oklab, currentColor 8%, transparent);
}
.md :deep(pre code) {
    padding: 0;
    background: none;
    font-size: inherit;
}
.md :deep(blockquote) {
    padding-inline-start: 0.8em;
    border-inline-start: 3px solid color-mix(in oklab, currentColor 30%, transparent);
    opacity: 0.9;
}
.md :deep(table) {
    display: block;
    max-width: 100%;
    overflow-x: auto;
    border-collapse: collapse;
    font-size: 0.92em;
}
.md :deep(th),
.md :deep(td) {
    padding: 0.25em 0.6em;
    border: 1px solid color-mix(in oklab, currentColor 20%, transparent);
    text-align: start;
}
/* A task (`- [ ] eggs`): its box in place of the bullet; done, it is greyed and struck through. */
.md :deep(li:has(> .md-task, > p:first-child > .md-task)) {
    list-style: none;
}
.md :deep(li:has(> .md-task[aria-checked='true'], > p:first-child > .md-task[aria-checked='true'])) {
    text-decoration: line-through;
    opacity: 0.6;
}
.md :deep(.md-task) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1em;
    height: 1em;
    margin-inline: -1.25em 0.25em;
    vertical-align: -0.15em;
    border: 1.5px solid color-mix(in oklab, currentColor 55%, transparent);
    border-radius: 0.25em;
}
.md :deep(.md-task[aria-checked='true']) {
    border-color: var(--bs-primary-base);
    background: var(--bs-primary-base);
}
.md :deep(.md-task[aria-checked='true'])::after {
    content: '\f00c';
    font-family: 'Font Awesome 7 Free', 'Font Awesome 6 Free';
    font-weight: 900;
    font-size: 0.65em;
    color: var(--bs-primary-contrast);
}
.md :deep(.md-task[tabindex]) {
    cursor: pointer;
}
.md :deep(.md-task[tabindex]:focus-visible) {
    outline: 2px solid var(--bs-focus-ring-color);
    outline-offset: 2px;
}
.md :deep(hr) {
    margin-block: 0.8em;
    opacity: 0.3;
}
</style>
