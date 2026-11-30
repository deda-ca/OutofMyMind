<script setup lang="ts">
import { t } from '../../i18n/index.ts';

// A card's or section's mark that settings in it are not at their default (docs/config-editor.md): how many, rolled up
// from the sections inside it. Nothing when there are none.

defineProps<{ count: number }>();
</script>

<template>
    <span v-if="count > 0" class="badge theme-primary ms-2 fw-normal" :title="t('system.config.changedTitle', { count })">{{ t('system.config.changed', { count }) }}</span>
</template>
