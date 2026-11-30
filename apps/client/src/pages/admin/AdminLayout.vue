<script setup lang="ts">
import AccountMenu from '../../components/AccountMenu.vue';
import SideNavLayout from '../../components/SideNavLayout.vue';
import { t } from '../../i18n/index.ts';
import { ADMIN_SECTIONS } from './common/admin-sections.ts';
</script>

<template>
    <SideNavLayout nav-id="admin-nav" :title="t('nav.link.admin')" :sections="ADMIN_SECTIONS">
        <template #actions="{ rail }"><AccountMenu :rail="rail" /></template>
    </SideNavLayout>
</template>
