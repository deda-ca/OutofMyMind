<script setup lang="ts">
import BrowserPanel from '@jarvis/plugin-browser/client';

import { api } from '../../api/index.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { has, t } from '../../i18n/index.ts';
import { pluginsOn } from '../../plugins.ts';

// Assistant → Browser (docs/browser.md, Seeing it from the browser you are in): the 🧭 Browser plugin's panel. The panel
// is the plugin's own (plugins/browser/client); this page gives it the text and its socket.

/** The plugin's text, by key; its keys are in the catalog under `plugin.browser`. */
const text = (key: string, params?: Record<string, string | number>) => (has(key) ? t(key, params) : key);
</script>

<template>
    <PageHeader :title="t('menu.item.browser')" :icon="ICONS.browser" />
    <BrowserPanel v-if="pluginsOn.has('browser')" :t="text" :connect="() => api.plugin.open('browser')" />
    <p v-else class="fg-2">{{ t('plugin.browser.panelOff') }}</p>
</template>
