<script setup lang="ts">
import { useRouter } from 'vue-router';
import { api } from './api/index.ts';
import { initials, user } from './auth.ts';
import { LOCALES, locale, setLocale, t } from './i18n/index.ts';
import { theme, toggleTheme } from './theme.ts';

const router = useRouter();

/** Ends the session and goes to the sign-in page. A failed call still ends it here: the cookie is cleared by the server, or the session is already gone. */
async function signOut() {
    try {
        await api.auth.signOut();
    } catch {
        // Nothing to do: the client has already forgotten the session.
    }
    await router.replace({ name: 'sign-in' });
}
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
                    <!-- The signed-in user: their account page and sign-out. -->
                    <li v-if="user" class="nav-item">
                        <button type="button" class="btn-text nav-link d-flex align-items-center" data-bs-toggle="menu" data-bs-placement="bottom-end" aria-expanded="false" :title="`${user.firstName} ${user.lastName}`.trim()">
                            <span class="d-inline-flex align-items-center justify-content-center rounded-circle bg-body border fw-semibold" style="width: 1.75rem; height: 1.75rem; font-size: 0.8rem">{{ initials(user) }}</span>
                        </button>
                        <div class="menu">
                            <div class="d-flex align-items-center gap-2 px-3 py-2">
                                <span class="d-inline-flex align-items-center justify-content-center rounded-circle bg-1 border fw-semibold flex-shrink-0" style="width: 2.5rem; height: 2.5rem">{{ initials(user) }}</span>
                                <div>
                                    <div class="fw-bold">{{ user.firstName }} {{ user.lastName }}</div>
                                    <div class="text-sm fg-2">{{ user.email }}</div>
                                </div>
                            </div>
                            <hr class="menu-divider" />
                            <router-link class="menu-item" :to="{ name: 'admin-account' }"><i class="fa-solid fa-user" aria-hidden="true"></i>{{ t('nav.link.account') }}</router-link>
                            <button type="button" class="menu-item" @click="signOut"><i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i>{{ t('nav.link.signOut') }}</button>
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
