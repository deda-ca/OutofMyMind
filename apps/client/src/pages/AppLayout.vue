<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { startAlerts, stopAlerts } from '../alerts.ts';
import AlertStack from '../components/AlertStack.vue';
import UndoToast from '../components/UndoToast.vue';
import { undoToast } from '../undo-toast.ts';
import AccountMenu from '../components/AccountMenu.vue';
import SideNavLayout from '../components/SideNavLayout.vue';
import { t } from '../i18n/index.ts';
import { useSpeech } from '../speech.ts';
import MiniMonitor from './system/MiniMonitor.vue';
import JarvisBubble from './JarvisBubble.vue';
import { visibleSections } from './sections.ts';
import { modulesOn, startModules, stopModules } from '../modules.ts';

// Notifications pop up and ring on this screen while someone is signed in (docs/notifications.md, The Jarvis screen).
onMounted(startAlerts);
// A change made on a screen shows the Undo toast (docs/undo.md).
onMounted(undoToast.start);
// The modules that are on: their screens in the menu, and a browser handoff opening its panel.
const router = useRouter();
onMounted(() => startModules(router));
const sections = computed(() => visibleSections(modulesOn.value));
// Reading goes on from page to page, but not past signing out; nor do the alerts.
onUnmounted(() => {
    useSpeech().reader.stop();
    stopAlerts();
    stopModules();
    undoToast.stop();
});
</script>

<template>
    <SideNavLayout nav-id="app-nav" :title="t('nav.link.menu')" :sections="sections">
        <template #actions="{ rail }"><AccountMenu :rail="rail" /></template>
        <template #footer="{ rail }"><MiniMonitor :rail="rail" /></template>
    </SideNavLayout>
    <JarvisBubble />
    <AlertStack />
    <UndoToast />
</template>
