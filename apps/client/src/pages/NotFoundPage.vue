<script setup lang="ts">
import { t } from '../i18n/index.ts';
</script>

<template>
    <div class="text-center py-5">
        <h1>404</h1>
        <p class="fg-2">{{ t('ui.notFound.lead') }}</p>
        <router-link class="btn-solid theme-primary" :to="{ name: 'admin' }">{{ t('ui.notFound.back') }}</router-link>
    </div>
</template>
