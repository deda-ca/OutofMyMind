import type { Component } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';

import { t, type TranslationKey } from './i18n/index.ts';
import AppLayout from './pages/AppLayout.vue';
import PlaceholderPage from './components/PlaceholderPage.vue';
import NotFoundPage from './pages/NotFoundPage.vue';
import SignInPage from './pages/auth/SignInPage.vue';
import AccountPage from './pages/auth/AccountPage.vue';
import { loadUser, safeRedirect } from './auth.ts';
import { SECTIONS } from './pages/sections.ts';

/**
 * The built pages, by route name (a `SECTIONS` item's `name`, `<area>-<domain>`). A screen without an entry here shows
 * the placeholder. Load a page lazily: `'ai-skill': () => import('./pages/assistant/SkillPage.vue')`.
 */
const PAGES: Record<string, Component | (() => Promise<Component>)> = {
    'assistant-conversation': () => import('./pages/assistant/ConversationPage.vue'),
    'ai-agent': () => import('./pages/assistant/AgentPage.vue'),
    'ai-skill': () => import('./pages/assistant/SkillPage.vue'),
    'ai-memory': () => import('./pages/assistant/MemoryPage.vue'),
    'ai-person': () => import('./pages/ai/PeoplePage.vue'),
    'ai-device': () => import('./pages/ai/DevicePage.vue'),
    'ai-tool': () => import('./pages/assistant/ToolPage.vue'),
    'assistant-reading': () => import('./pages/app/ReadingPage.vue'),
    'assistant-workspace': () => import('./pages/assistant/WorkspacePage.vue'),
    'assistant-transcript': () => import('./pages/assistant/TranscriptPage.vue'),
    'assistant-notification': () => import('./pages/assistant/NotificationPage.vue'),
    'assistant-schedule': () => import('./pages/assistant/SchedulePage.vue'),
    'assistant-script': () => import('./pages/assistant/ScriptPage.vue'),
    'assistant-todo': () => import('./pages/assistant/TodoPage.vue'),
    'assistant-browser': () => import('./pages/assistant/BrowserPage.vue'),
    'ai-engine': () => import('./pages/ai/EnginePage.vue'),
    'ai-voice': () => import('./pages/ai/VoicePage.vue'),
    'system-overview': () => import('./pages/system/OverviewPage.vue'),
    'system-log': () => import('./pages/system/LogPage.vue'),
    'system-debug': () => import('./pages/system/DebugPage.vue'),
    'system-config': () => import('./pages/system/ConfigPage.vue'),
    'system-change': () => import('./pages/system/ChangePage.vue'),
    'system-database': () => import('./pages/system/DatabasePage.vue'),
    'system-a2ui': () => import('./pages/system/A2uiPage.vue'),
    'system-maintenance': () => import('./pages/system/MaintenancePage.vue'),
    'system-vault': () => import('./pages/system/VaultPage.vue')
};

/** Params after a screen's path, by route name: a conversation's or a text's id (none: a new one). */
const PARAMS: Record<string, string> = {
    'assistant-conversation': '/:id(\\d+)?',
    'assistant-reading': '/:id(\\d+)?',
    'assistant-transcript': '/:id(\\d+)?',
    // A list's id; `now`: the Now board; none: the master to-do.
    'assistant-todo': '/:id(\\d+|now)?'
};

declare module 'vue-router' {
    interface RouteMeta {
        title?: TranslationKey;
        icon?: string;
        /** Only for the signed-in user: anyone else is sent to sign in. Set on the layout, so it covers every page in it. */
        signedIn?: boolean;
    }
}

export const router = createRouter({
    history: createWebHistory(),
    routes: [
        { path: '/auth/sign-in', name: 'auth-sign-in', component: SignInPage, meta: { title: 'auth.signIn.title' } },
        {
            // The app: the side menu and the page. Paths follow the menu: `/<area>/<domain>`.
            path: '/',
            component: AppLayout,
            meta: { signedIn: true },
            children: [
                // Talking to Jarvis is the main screen.
                { path: '', redirect: { name: 'assistant-conversation' } },
                // Assistant → Files was renamed Workspace: its old links still open it.
                { path: 'assistant/file', redirect: (to) => ({ name: 'assistant-workspace', query: to.query }) },
                // The signed-in user's own page: in the account menu, not the side menu.
                { path: 'auth/account', name: 'auth-account', component: AccountPage, meta: { title: 'auth.account.title' } },
                // A screen for each item in the side menu: its page from PAGES, or the placeholder until it's built.
                ...SECTIONS.flatMap((section) =>
                    section.items.map((item) => ({
                        path: item.path.slice(1) + (PARAMS[item.name] ?? ''),
                        name: item.name,
                        component: PAGES[item.name] ?? PlaceholderPage,
                        meta: { title: item.label, icon: item.icon }
                    }))
                )
            ]
        },
        {
            // The timer board (docs/schedules.md): the timers, big, for a screen left open. The whole window, no menu.
            path: '/assistant/schedule/timers',
            name: 'assistant-schedule-timers',
            component: () => import('./pages/assistant/TimerBoardPage.vue'),
            meta: { signedIn: true, title: 'assistant.schedule.board' }
        },
        {
            // The screen of Jarvis for Android (docs/android.md), in the app's WebView: no menu, and no sign-in. It holds no
            // data until the app's shell sends it over the bridge, and never calls the API.
            path: '/android',
            name: 'android',
            component: () => import('./pages/android/AndroidPage.vue'),
            meta: { title: 'ai.android.pageTitle' }
        },
        { path: '/:pathMatch(.*)*', name: 'not-found', component: NotFoundPage }
    ],
    scrollBehavior: () => ({ top: 0 })
});

// The app is for the signed-in user; the sign-in page is for everyone else. Asking the server who is signed in is cheap
// after the first time, so this runs on every navigation.
router.beforeEach(async (to) => {
    if (to.name === 'auth-sign-in') {
        // Already signed in: go on to where they were headed.
        return (await loadUser()) ? safeRedirect(to.query.redirect) : undefined;
    }
    if (to.matched.some((record) => record.meta.signedIn)) {
        if (!(await loadUser())) return { name: 'auth-sign-in', query: { redirect: to.fullPath } };
    }
});

// The tab's title follows the page.
router.afterEach((to) => {
    document.title = to.meta.title ? `${t(to.meta.title)} · ${t('nav.brand.name')}` : t('nav.brand.name');
});
