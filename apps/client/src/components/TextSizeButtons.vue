<script setup lang="ts">
import { t } from '../i18n/index.ts';
import { ZOOMS } from './text-size.ts';

/** A− and A+: a screen's text size (text-size.ts holds the sizes and remembers the one chosen). */
defineProps<{ zoom: number }>();
/** `step`: -1 smaller, 1 bigger. */
const emit = defineEmits<{ step: [step: number] }>();
</script>

<template>
    <div class="btn-group" role="group" :aria-label="t('ui.textSize.label')">
        <button
            type="button"
            class="btn-outline theme-secondary btn-sm"
            :disabled="zoom <= ZOOMS[0]!"
            :title="t('ui.textSize.smaller')"
            :aria-label="t('ui.textSize.smaller')"
            @click="emit('step', -1)"
        >
            A−
        </button>
        <button
            type="button"
            class="btn-outline theme-secondary btn-sm"
            :disabled="zoom >= ZOOMS.at(-1)!"
            :title="t('ui.textSize.bigger')"
            :aria-label="t('ui.textSize.bigger')"
            @click="emit('step', 1)"
        >
            A+
        </button>
    </div>
</template>
