<script setup lang="ts">
import { onMounted, ref } from 'vue';

const version = __APP_VERSION__;
const build = __APP_BUILD__;
const apiStatus = ref<'checking' | 'online' | 'offline'>('checking');

onMounted(async () => {
    try {
        const res = await fetch('/api/health');
        apiStatus.value = res.ok ? 'online' : 'offline';
    } catch {
        apiStatus.value = 'offline';
    }
});
</script>

<template>
    <div class="py-4">
        <h1 class="mb-1">Jarvis</h1>
        <p class="text-secondary mb-4">A private, fully local voice assistant.</p>

        <div class="card">
            <div class="card-header">Status</div>
            <div class="card-body">
                <p class="mb-2">
                    API server:
                    <span class="badge" :class="{ 'theme-success': apiStatus === 'online', 'theme-danger': apiStatus === 'offline', 'theme-secondary': apiStatus === 'checking' }">{{ apiStatus }}</span>
                </p>
                <p class="mb-0 text-secondary small">v{{ version }} · {{ build.mode }}<template v-if="build.commit"> · {{ build.commit }}</template></p>
            </div>
        </div>
    </div>
</template>
