<script setup lang="ts">
import SidePanelToggle from './SidePanelToggle.vue';

defineProps<{
    title: string;
    /** Font Awesome classes, shown beside the title. */
    icon?: string;
    /** Keep to one line: a long title is cut with an ellipsis instead of pushing the buttons onto a line of their own. */
    truncate?: boolean;
}>();
</script>

<template>
    <div class="d-flex align-items-center gap-2 border-bottom pb-2 mb-3" :class="{ 'flex-wrap': !truncate }">
        <h1 class="h5 mb-0 text-nowrap" :class="{ 'text-truncate min-w-0': truncate }" :title="truncate ? title : undefined">
            <i v-if="icon" :class="icon" class="me-2" aria-hidden="true"></i>{{ title }}
        </h1>
        <!-- Buttons and filters, pushed to the right; then the panel's button, when the page has a panel. -->
        <div class="ms-auto d-flex align-items-center gap-2 flex-shrink-0"><slot /><SidePanelToggle /></div>
    </div>
</template>
