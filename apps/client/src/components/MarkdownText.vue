<script setup lang="ts">
import { computed, inject, onMounted, useTemplateRef, watch } from 'vue';
import { renderMarkdown } from '../markdown.ts';
import { theme } from '../theme.ts';
import { MESSAGE_IMAGES } from './message-images.ts';
import { drawDiagram } from './mermaid-diagrams.ts';

/**
 * Text formatted as Markdown (headings, lists, bold, code, tables, links, Mermaid diagrams), sized to sit in a
 * conversation, not read like a document. Under a page that provides `MESSAGE_IMAGES`, an image at a path is shown from
 * the workspace (docs/workspace.md, In a conversation); elsewhere it is a link.
 */
const props = defineProps<{ text: string; /** A file's text: images at a path are left as placeholders for the page to fill, tasks can be ticked (docs/workspace.md). */ file?: boolean }>();
const images = props.file ? null : inject(MESSAGE_IMAGES, null);
const html = computed(() => renderMarkdown(props.text, { file: props.file, localImages: images !== null }));

const root = useTemplateRef<HTMLDivElement>('root');
/** The text is on screen: each new image placeholder is handed to the page's images to fill. */
function fillImages(): void {
    if (!images || !root.value) return;
    for (const holder of root.value.querySelectorAll<HTMLElement>('.md-image:not([data-filled])')) {
        holder.dataset.filled = '';
        images.fill(holder);
    }
}
/** Each Mermaid placeholder is drawn in the app's theme (components/mermaid-diagrams.ts); again when the theme changes. */
function drawDiagrams(): void {
    for (const holder of root.value?.querySelectorAll<HTMLElement>('.md-mermaid') ?? []) void drawDiagram(holder, theme.value);
}
onMounted(() => {
    fillImages();
    drawDiagrams();
});
watch(
    html,
    () => {
        fillImages();
        drawDiagrams();
    },
    { flush: 'post' }
);
watch(theme, drawDiagrams);
</script>

<template>
    <!-- Sanitized with DOMPurify (markdown.ts). -->
    <div ref="root" class="md" :class="{ 'has-images': images }" v-html="html"></div>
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
/* A workspace image in a message: as wide as the message at most, not taller than a screenful; a click opens it. */
.md.has-images :deep(.md-image img) {
    display: block;
    max-width: 100%;
    max-height: min(24rem, 60vh);
    margin-block: 0.35em;
    border-radius: 0.375rem;
    cursor: zoom-in;
}
/* One that isn't there (or isn't an image): a small mark with its description or path, not a broken image. */
.md.has-images :deep(.md-image.is-missing) {
    display: inline-flex;
    align-items: center;
    gap: 0.4em;
    padding: 0.1em 0.5em;
    border-radius: 0.25rem;
    font-size: 0.88em;
    background: color-mix(in oklab, currentColor 8%, transparent);
}
.md.has-images :deep(.md-image.is-missing)::before {
    content: '\f03e';
    font-family: 'Font Awesome 7 Free', 'Font Awesome 6 Free';
    font-weight: 900;
    opacity: 0.5;
}
.md.has-images :deep(.md-image.is-missing)::after {
    content: attr(aria-label);
    opacity: 0.75;
}
/* A Mermaid diagram: as wide as the message at most, left-aligned like an image; a wide one scrolls sideways. Until it
   is drawn (or when it can't be), its code shows as code. */
.md :deep(.md-mermaid) {
    margin-block: 0 0.6em;
    overflow-x: auto;
}
.md :deep(.md-mermaid > svg) {
    display: block;
    max-width: 100%;
    height: auto;
}
.md :deep(.md-mermaid > pre) {
    margin-bottom: 0.25em;
}
.md :deep(.md-mermaid-error) {
    margin: 0;
    font-size: 0.85em;
    opacity: 0.75;
}
.md :deep(hr) {
    margin-block: 0.8em;
    opacity: 0.3;
}
</style>
