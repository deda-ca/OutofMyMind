import type { Component } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';

import { t, type TranslationKey } from './i18n/index.ts';
import AdminHomePage from './pages/admin/AdminHomePage.vue';
import AdminLayout from './pages/admin/AdminLayout.vue';
import PlaceholderPage from './components/PlaceholderPage.vue';
import NotFoundPage from './pages/NotFoundPage.vue';
import { ADMIN_SECTIONS } from './pages/admin/common/admin-sections.ts';

/**
 * The built admin pages, by route name (an `ADMIN_SECTIONS` item's `name`). A screen without an entry here shows the
 * placeholder. Load a page lazily: `'admin-skills': () => import('./pages/admin/AdminSkillsPage.vue')`.
 */
const ADMIN_PAGES: Record<string, Component | (() => Promise<Component>)> = {};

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
        {
            path: '/admin',
            component: AdminLayout,
            children: [
                { path: '', name: 'admin', component: AdminHomePage, meta: { title: 'admin.home.title' } },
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

// The tab's title follows the page.
router.afterEach((to) => {
    document.title = to.meta.title ? `${t(to.meta.title)} · ${t('nav.brand.name')}` : t('nav.brand.name');
});
