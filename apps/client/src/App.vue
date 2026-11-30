<script setup lang="ts">
import { LOCALES, locale, setLocale, t } from './i18n/index.ts';
import { theme, toggleTheme } from './theme.ts';
</script>

<template>
    <!-- The app fills the window: the bar on top, then the page, which scrolls inside itself. -->
    <div class="d-flex flex-column vh-100">
        <header class="navbar bg-1 border-bottom">
            <!-- The bar spans the window: brand far left, menus far right. -->
            <div class="container-fluid px-3">
                <router-link class="navbar-brand d-flex align-items-center gap-2" to="/">
                    <i class="fa-solid fa-robot fg-primary" style="font-size: 1.5rem" aria-hidden="true"></i>
                    <span class="fw-bold fg-primary" style="font-size: 1.5rem">{{ t('nav.brand.name') }}</span>
                </router-link>
                <ul class="navbar-nav ms-auto">
                    <li class="nav-item">
                        <button type="button" class="btn-text nav-link" :title="t('nav.theme.toggle')" :aria-label="t('nav.theme.toggle')" @click="toggleTheme">
                            <i class="fa-solid" :class="theme === 'dark' ? 'fa-sun' : 'fa-moon'" aria-hidden="true"></i>
                        </button>
                    </li>
                    <!-- Only offered once there is more than one language. -->
                    <li v-if="LOCALES.length > 1" class="nav-item">
                        <button type="button" class="btn-text nav-link" data-bs-toggle="menu" data-bs-placement="bottom-end" aria-expanded="false" :aria-label="t('nav.language.title')" :title="t('nav.language.title')">
                            <i class="fa-solid fa-globe me-1" aria-hidden="true"></i>
                            {{ locale }}
                        </button>
                        <div class="menu">
                            <button v-for="item in LOCALES" :key="item.id" type="button" class="menu-item" :class="{ active: locale === item.id }" @click="setLocale(item.id)">{{ item.name }}</button>
                        </div>
                    </li>
                </ul>
            </div>
        </header>
        <!-- The page. A side-menu section fills it and decides what scrolls. -->
        <main class="flex-grow-1 d-flex flex-column overflow-hidden">
            <router-view />
        </main>
    </div>
</template>
