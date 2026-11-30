<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { t, type TranslationKey } from '../i18n/index.ts';
import PageHeader from './PageHeader.vue';

/** A screen that isn't built yet. Its title and icon come from the route's `meta`. */
const route = useRoute();
const meta = computed(() => route.meta as { title?: TranslationKey; icon?: string });
</script>

<template>
    <PageHeader :title="meta.title ? t(meta.title) : ''" :icon="meta.icon" />
    <div class="text-center fg-2 py-5">
        <i class="fa-solid fa-person-digging fa-2x mb-3" aria-hidden="true"></i>
        <p class="mb-0">{{ t('ui.placeholder.lead') }}</p>
    </div>
</template>
