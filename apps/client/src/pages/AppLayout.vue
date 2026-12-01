<script setup lang="ts">
import { onUnmounted } from 'vue';
import AccountMenu from '../components/AccountMenu.vue';
import SideNavLayout from '../components/SideNavLayout.vue';
import { t } from '../i18n/index.ts';
import { useSpeech } from '../speech.ts';
import MiniMonitor from './system/MiniMonitor.vue';
import ReadAloudBar from './ReadAloudBar.vue';
import { SECTIONS } from './sections.ts';

// Reading goes on from page to page, but not past signing out.
onUnmounted(() => useSpeech().reader.stop());
</script>

<template>
    <SideNavLayout nav-id="app-nav" :title="t('nav.link.menu')" :sections="SECTIONS">
        <template #actions="{ rail }"><AccountMenu :rail="rail" /></template>
        <template #footer><MiniMonitor /></template>
    </SideNavLayout>
    <ReadAloudBar />
</template>
