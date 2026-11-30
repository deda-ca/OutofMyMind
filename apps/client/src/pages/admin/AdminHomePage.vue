<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { SystemInfo } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { t } from '../../i18n/index.ts';
import { ICONS } from '../../icons.ts';
import { ADMIN_SECTIONS } from './common/admin-sections.ts';

const status = ref<'checking' | 'online' | 'offline'>('checking');
const info = ref<SystemInfo | null>(null);

onMounted(async () => {
    try {
        info.value = await api.system.info();
        status.value = 'online';
    } catch {
        status.value = 'offline';
    }
});
</script>

<template>
    <h1 class="h3 fw-bold mb-2">{{ t('admin.home.title') }}</h1>
    <p class="fg-2">{{ t('admin.home.lead') }}</p>

    <!-- The server's own status. -->
    <div class="card mb-2">
        <div class="card-body d-flex flex-wrap align-items-center gap-3">
            <h2 class="h6 fw-semibold mb-0"><i :class="ICONS.server" class="me-2 fg-primary" aria-hidden="true"></i>{{ t('admin.status.title') }}</h2>
            <span class="badge" :class="{ 'theme-success': status === 'online', 'theme-danger': status === 'offline', 'theme-secondary': status === 'checking' }">{{ t(`admin.status.${status}`) }}</span>
            <span v-if="info" class="text-sm fg-2">
                {{ t('admin.status.version') }} {{ info.version }} · {{ t('admin.status.environment') }} {{ info.env }} · {{ t('admin.status.uptime') }} {{ info.uptimeSeconds }}s
            </span>
        </div>
    </div>

    <!-- One group per sidebar section, with a card for each screen. -->
    <section v-for="section in ADMIN_SECTIONS" :key="section.header" class="mt-4">
        <h2 class="h5 fw-semibold border-bottom pb-2 mb-3">{{ t(section.header) }}</h2>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            <div v-for="item in section.items" :key="item.name">
                <router-link :to="{ name: item.name }" class="card h-100 text-decoration-none">
                    <div class="card-body">
                        <h3 class="h6 fw-semibold mb-1"><i :class="item.icon" class="me-2 fg-primary" aria-hidden="true"></i>{{ t(item.label) }}</h3>
                        <p class="fg-2 text-sm mb-0">{{ t(item.description) }}</p>
                    </div>
                </router-link>
            </div>
        </div>
    </section>
</template>
