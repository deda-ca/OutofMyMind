<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { RouterLink, RouterView } from 'vue-router';

type Theme = 'light' | 'dark';
const theme = ref<Theme>('light');

function applyTheme(next: Theme) {
    theme.value = next;
    document.documentElement.setAttribute('data-bs-theme', next);
    try {
        localStorage.setItem('jarvis.theme', next);
    } catch {
        /* Storage can be unavailable. */
    }
}

onMounted(() => {
    const current = document.documentElement.getAttribute('data-bs-theme');
    theme.value = current === 'dark' ? 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches && current !== 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-bs-theme', theme.value);
});
</script>

<template>
    <nav class="navbar border-bottom">
        <div class="container">
            <RouterLink class="navbar-brand fw-bold" to="/"><i class="fa-solid fa-robot me-2"></i>Jarvis</RouterLink>
            <button class="btn-outline theme-secondary btn-sm" type="button" :aria-label="`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`" @click="applyTheme(theme === 'dark' ? 'light' : 'dark')">
                <i :class="theme === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon'"></i>
            </button>
        </div>
    </nav>
    <main class="container py-4">
        <RouterView />
    </main>
</template>
