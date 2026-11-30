<script setup lang="ts">
import { t } from '../i18n/index.ts';
import { hasPanel, panelShown, togglePanel } from './side-panel.ts';

/** The button that shows and hides the page's right-hand panel. Goes in the page header; shows only when the page has a panel. */
</script>

<template>
    <button
        v-if="hasPanel"
        type="button"
        class="btn-text btn-icon btn-sm"
        aria-controls="side-panel"
        :aria-expanded="panelShown"
        :title="panelShown ? t('ui.sidePanel.hide') : t('ui.sidePanel.show')"
        :aria-label="panelShown ? t('ui.sidePanel.hide') : t('ui.sidePanel.show')"
        @click="togglePanel"
    >
        <i class="fa-solid fa-table-columns" aria-hidden="true"></i>
    </button>
</template>
