import { createApp } from 'vue';
import { Events } from '@jarvis/api';

import App from './App.vue';
import { api } from './api/index.ts';
import { restoreLocale } from './i18n/index.ts';
import { router } from './router.ts';
import { restoreTheme } from './theme.ts';
import { watchMicrophones } from './components/microphones.ts';
import { watchSpeakers } from './components/speakers.ts';

import 'bootstrap/dist/css/bootstrap.min.css';
import '@fortawesome/fontawesome-free/css/all.min.css';
import './theme.css';
import 'bootstrap/dist/js/bootstrap.bundle.min.js';

restoreLocale();
restoreTheme();
watchMicrophones();
watchSpeakers();
// The server no longer knows the session (it restarted, or the session ended): go to sign-in, and come back here after.
api.on(Events.loggedOut, () => {
    const current = router.currentRoute.value;
    if (current.name !== 'auth-sign-in') void router.push({ name: 'auth-sign-in', query: { redirect: current.fullPath } });
});

createApp(App).use(router).mount('#app');
