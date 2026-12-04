<script setup lang="ts">
import SidePanelToggle from './SidePanelToggle.vue';

defineProps<{
    /** The title; with the `title` slot, the tooltip (when `truncate`) and what the slot stands for. */
    title: string;
    /** Font Awesome classes, shown beside the title. */
    icon?: string;
    /** Keep to one line: a long title is cut with an ellipsis instead of pushing the buttons onto a line of their own. */
    truncate?: boolean;
}>();
</script>

<template>
    <div class="d-flex align-items-center gap-2 border-bottom pb-2 mb-3" :class="{ 'flex-wrap': !truncate }">
        <!-- The `title` slot replaces the title's text, after the icon; its parts are in a row, to cut each on its own. -->
        <h1 class="h5 mb-0 text-nowrap" :class="{ 'text-truncate min-w-0': truncate, 'd-flex align-items-baseline': $slots.title }" :title="truncate ? title : undefined">
            <i v-if="icon" :class="icon" class="me-2" aria-hidden="true"></i><slot name="title">{{ title }}</slot>
        </h1>
        <!-- Right after the title (a button that acts on it). -->
        <slot name="after-title" />
        <!-- Buttons and filters, pushed to the right; then the panel's button, when the page has a panel. Without
             `truncate` they go under the title when they don't fit beside it, and wrap when they don't fit on a line. -->
        <div class="ms-auto d-flex align-items-center gap-2" :class="truncate ? 'flex-shrink-0' : 'flex-wrap justify-content-end'"><slot /><SidePanelToggle /></div>
    </div>
</template>
