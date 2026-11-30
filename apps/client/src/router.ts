import type { Component } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';

import { t, type TranslationKey } from './i18n/index.ts';
import AdminHomePage from './pages/admin/AdminHomePage.vue';
import AdminLayout from './pages/admin/AdminLayout.vue';
import PlaceholderPage from './components/PlaceholderPage.vue';
import NotFoundPage from './pages/NotFoundPage.vue';
import SignInPage from './pages/auth/SignInPage.vue';
import AdminAccountPage from './pages/admin/AdminAccountPage.vue';
import { loadUser, safeRedirect } from './auth.ts';
import { ADMIN_SECTIONS } from './pages/admin/common/admin-sections.ts';

/**
 * The built admin pages, by route name (an `ADMIN_SECTIONS` item's `name`). A screen without an entry here shows the
 * placeholder. Load a page lazily: `'admin-skills': () => import('./pages/admin/AdminSkillsPage.vue')`.
 */
const ADMIN_PAGES: Record<string, Component | (() => Promise<Component>)> = {
    'admin-logs': () => import('./pages/admin/AdminLogsPage.vue'),
    'admin-config': () => import('./pages/admin/AdminConfigPage.vue'),
    'admin-maintenance': () => import('./pages/admin/AdminMaintenancePage.vue')
};

declare module 'vue-router' {
    interface RouteMeta {
        title?: TranslationKey;
        icon?: string;
    }
}

export const router = createRouter({
    history: createWebHistory(),
    routes: [
        { path: '/', redirect: { name: 'admin' } },
        { path: '/sign-in', name: 'sign-in', component: SignInPage, meta: { title: 'auth.signIn.title' } },
        {
            path: '/admin',
            component: AdminLayout,
            children: [
                { path: '', name: 'admin', component: AdminHomePage, meta: { title: 'admin.home.title' } },
                // The signed-in user's own page: in the account menu, not the side menu.
                { path: 'account', name: 'admin-account', component: AdminAccountPage, meta: { title: 'admin.account.title' } },
                // A screen for each item in the sidebar: its page from ADMIN_PAGES, or the placeholder until it's built.
                ...ADMIN_SECTIONS.flatMap((section) =>
                    section.items.map((item) => ({
                        path: item.name.replace(/^admin-/, ''),
                        name: item.name,
                        component: ADMIN_PAGES[item.name] ?? PlaceholderPage,
                        meta: { title: item.label, icon: item.icon }
                    }))
                )
            ]
        },
        { path: '/:pathMatch(.*)*', name: 'not-found', component: NotFoundPage }
    ],
    scrollBehavior: () => ({ top: 0 })
});

// The admin app is for the signed-in user; the sign-in page is for everyone else. Asking the server who is signed in is
// cheap after the first time, so this runs on every navigation.
router.beforeEach(async (to) => {
    if (to.name === 'sign-in') {
        // Already signed in: go on to where they were headed.
        return (await loadUser()) ? safeRedirect(to.query.redirect) : undefined;
    }
    if (to.path === '/admin' || to.path.startsWith('/admin/')) {
        if (!(await loadUser())) return { name: 'sign-in', query: { redirect: to.fullPath } };
    }
});

// The tab's title follows the page.
router.afterEach((to) => {
    document.title = to.meta.title ? `${t(to.meta.title)} · ${t('nav.brand.name')}` : t('nav.brand.name');
});
