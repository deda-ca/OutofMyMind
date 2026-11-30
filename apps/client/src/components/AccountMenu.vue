<script setup lang="ts">
import { useRouter } from 'vue-router';
import { api } from '../api/index.ts';
import { initials, user } from '../auth.ts';
import { t } from '../i18n/index.ts';
import { theme, toggleTheme } from '../theme.ts';

/**
 * The theme switch and the signed-in user's menu (their account page, sign out), in the side menu's top row. In the
 * rail (the icon strip) the two stack and the user's menu opens to the right instead of below.
 */
const props = defineProps<{ rail?: boolean }>();

const router = useRouter();

/** Ends the session and goes to the sign-in page. A failed call still ends it here: the cookie is cleared by the server, or the session is already gone. */
async function signOut() {
    try {
        await api.auth.signOut();
    } catch {
        // Nothing to do: the client has already forgotten the session.
    }
    await router.replace({ name: 'auth-sign-in' });
}
</script>

<template>
    <button type="button" class="btn-text btn-icon btn-sm" :title="t('nav.theme.toggle')" :aria-label="t('nav.theme.toggle')" @click="toggleTheme">
        <i class="fa-solid" :class="theme === 'dark' ? 'fa-sun' : 'fa-moon'" aria-hidden="true"></i>
    </button>
    <!-- Keyed on the rail, so Bootstrap's menu is made again with the new placement when the strip opens or closes. -->
    <div v-if="user" :key="props.rail ? 'rail' : 'expanded'">
        <button
            type="button"
            class="btn-text btn-icon btn-sm"
            data-bs-toggle="menu"
            :data-bs-placement="props.rail ? 'end-start' : 'bottom-end'"
            aria-expanded="false"
            :title="`${user.firstName} ${user.lastName}`.trim()"
            :aria-label="t('nav.link.account')"
        >
            <span class="d-inline-flex align-items-center justify-content-center rounded-circle bg-body border fw-semibold avatar">{{ initials(user) }}</span>
        </button>
        <div class="menu">
            <div class="d-flex align-items-center gap-2 px-3 py-2">
                <span class="d-inline-flex align-items-center justify-content-center rounded-circle bg-1 border fw-semibold flex-shrink-0 avatar-lg">{{ initials(user) }}</span>
                <div>
                    <div class="fw-bold">{{ user.firstName }} {{ user.lastName }}</div>
                    <div class="text-sm fg-2">{{ user.email }}</div>
                </div>
            </div>
            <hr class="menu-divider" />
            <router-link class="menu-item" :to="{ name: 'auth-account' }"><i class="fa-solid fa-user" aria-hidden="true"></i>{{ t('nav.link.account') }}</router-link>
            <button type="button" class="menu-item" @click="signOut"><i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i>{{ t('nav.link.signOut') }}</button>
        </div>
    </div>
</template>

<style scoped>
/* Above the sticky table headers on the pages (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.avatar {
    width: 1.6rem;
    height: 1.6rem;
    font-size: 0.7rem;
}

.avatar-lg {
    width: 2.5rem;
    height: 2.5rem;
}
</style>
