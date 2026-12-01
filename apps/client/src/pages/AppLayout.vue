<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import { startAlerts, stopAlerts } from '../alerts.ts';
import AlertStack from '../components/AlertStack.vue';
import AccountMenu from '../components/AccountMenu.vue';
import SideNavLayout from '../components/SideNavLayout.vue';
import { t } from '../i18n/index.ts';
import { useSpeech } from '../speech.ts';
import MiniMonitor from './system/MiniMonitor.vue';
import ReadAloudBar from './ReadAloudBar.vue';
import JarvisBubble from './JarvisBubble.vue';
import { SECTIONS } from './sections.ts';

// Notifications pop up and ring on this screen while someone is signed in (docs/notifications.md, The Jarvis screen).
onMounted(startAlerts);
// Reading goes on from page to page, but not past signing out; nor do the alerts.
onUnmounted(() => {
    useSpeech().reader.stop();
    stopAlerts();
});
</script>

<template>
    <SideNavLayout nav-id="app-nav" :title="t('nav.link.menu')" :sections="SECTIONS">
        <template #actions="{ rail }"><AccountMenu :rail="rail" /></template>
        <template #footer><MiniMonitor /></template>
    </SideNavLayout>
    <ReadAloudBar />
    <JarvisBubble />
    <AlertStack />
</template>
