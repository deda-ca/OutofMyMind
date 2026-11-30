import { createApp } from 'vue';

import App from './App.vue';
import { restoreLocale } from './i18n/index.ts';
import { router } from './router.ts';
import { restoreTheme } from './theme.ts';

import 'bootstrap/dist/css/bootstrap.min.css';
import '@fortawesome/fontawesome-free/css/all.min.css';
import 'bootstrap/dist/js/bootstrap.bundle.min.js';

restoreLocale();
restoreTheme();
createApp(App).use(router).mount('#app');
