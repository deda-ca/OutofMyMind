<script setup lang="ts">
import AccountMenu from '../components/AccountMenu.vue';
import SideNavLayout from '../components/SideNavLayout.vue';
import { t } from '../i18n/index.ts';
import { SECTIONS } from './sections.ts';
</script>

<template>
    <SideNavLayout nav-id="app-nav" :title="t('nav.link.menu')" :sections="SECTIONS">
        <template #actions="{ rail }"><AccountMenu :rail="rail" /></template>
    </SideNavLayout>
</template>
