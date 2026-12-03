<script setup lang="ts">
import BrowserPanel from '@jarvis/module-browser/client';

import { api } from '../../api/index.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { has, t } from '../../i18n/index.ts';
import { modulesOn } from '../../modules.ts';

// Assistant → Browser (docs/browser.md, Seeing it from the browser you are in): the 🧭 Browser module's panel. The panel
// is the module's own (modules/browser/client); this page gives it the text and its socket.

/** The module's text, by key; its keys are in the catalog under `module.browser`. */
const text = (key: string, params?: Record<string, string | number>) => (has(key) ? t(key, params) : key);
</script>

<template>
    <PageHeader :title="t('menu.item.browser')" :icon="ICONS.browser" />
    <BrowserPanel v-if="modulesOn.has('browser')" :t="text" :connect="() => api.module.open('browser')" />
    <p v-else class="fg-2">{{ t('module.browser.panelOff') }}</p>
</template>
