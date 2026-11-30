<script setup lang="ts">
defineProps<{
    title: string;
    /** Font Awesome classes, shown beside the title. */
    icon?: string;
}>();
</script>

<template>
    <div class="d-flex align-items-center flex-wrap gap-2 border-bottom pb-2 mb-3">
        <h1 class="h5 mb-0 text-nowrap"><i v-if="icon" :class="icon" class="me-2" aria-hidden="true"></i>{{ title }}</h1>
        <!-- Buttons and filters, pushed to the right. -->
        <div class="ms-auto d-flex align-items-center gap-2"><slot /></div>
    </div>
</template>
