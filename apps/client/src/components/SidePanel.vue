<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import { t } from '../i18n/index.ts';
import { closeNarrowPanel, narrow, panelCount } from './side-panel.ts';

/**
 * A page's right-hand panel (side-panel.ts). Put it anywhere in the page: its content is moved into the layout's panel
 * area, so every page's panel has the same place, width and behaviour. The `actions` slot holds buttons beside the title;
 * the body scrolls on its own.
 */
defineProps<{ title: string }>();

onMounted(() => panelCount.value++);
onBeforeUnmount(() => {
    panelCount.value--;
    closeNarrowPanel();
});
</script>

<template>
    <!-- `defer`: the layout's panel area is rendered in the same pass as the page. -->
    <Teleport to="#side-panel" defer>
        <div class="d-flex align-items-center gap-2 px-3 py-2 border-bottom">
            <h2 class="h6 fw-semibold mb-0 text-truncate">{{ title }}</h2>
            <div class="ms-auto d-flex align-items-center gap-1">
                <slot name="actions" />
                <button v-if="narrow" type="button" class="btn-text btn-icon btn-sm" :title="t('ui.sidePanel.close')" :aria-label="t('ui.sidePanel.close')" @click="closeNarrowPanel">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
            </div>
        </div>
        <div class="flex-grow-1 overflow-auto">
            <slot />
        </div>
    </Teleport>
</template>
