<script setup lang="ts">
import { t } from '../../i18n/index.ts';
import type { BubbleReading } from './reading.ts';

/**
 * The reading's title beside the Jarvis bubble while its page isn't open, a link back to it (docs/bubble.md, Step 4).
 * When a sentence couldn't be said: a warning, the reason on hover, until closed.
 */
defineProps<{ reading: BubbleReading }>();
</script>

<template>
    <div class="bubble-chip bg-body border shadow rounded-pill d-flex align-items-center gap-1 ps-2 text-xs">
        <i class="fa-solid" :class="reading.failed ? 'fa-triangle-exclamation fg-warning' : reading.playing ? 'fa-volume-high fg-2' : 'fa-pause fg-2'" aria-hidden="true"></i>
        <router-link
            v-if="reading.link"
            :to="reading.link"
            class="text-truncate fw-semibold pe-2"
            :title="reading.failed ? reading.failed.message : t('ui.bubbleReading.open', { title: reading.title })"
        >
            {{ reading.title }}
        </router-link>
        <span v-else class="text-truncate fw-semibold pe-2" :title="reading.failed?.message">{{ reading.title }}</span>
        <button
            v-if="reading.failed && !reading.source"
            type="button"
            class="btn-text btn-icon btn-sm"
            :title="t('ui.bubbleReading.close')"
            :aria-label="t('ui.bubbleReading.close')"
            @click="reading.dismiss()"
        >
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
    </div>
</template>

<style scoped>
/* Level with the bubble's middle (the style it is given sets its top and side). */
.bubble-chip {
    position: fixed;
    z-index: 1030;
    max-width: min(16rem, calc(100vw - 96px));
    min-height: 28px;
    transform: translateY(-50%);
}
</style>
