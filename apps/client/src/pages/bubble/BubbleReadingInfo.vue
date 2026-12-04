<script setup lang="ts">
import { t } from '../../i18n/index.ts';
import VoiceButton from '../ai/VoiceButton.vue';
import type { BubbleReading } from './reading.ts';

/**
 * The reading, at the top of the Jarvis bubble's panel (docs/bubble.md, Step 4): its title (a link back to the text),
 * "Sentence 12 of 80", the voice button, and why it stopped when a sentence couldn't be said, until closed.
 */
defineProps<{ reading: BubbleReading }>();
</script>

<template>
    <section class="d-flex align-items-center gap-2 px-2 py-1 border-bottom" :aria-label="t('ui.bubbleReading.label')">
        <i class="fa-solid flex-shrink-0" :class="reading.failed ? 'fa-volume-xmark fg-warning' : reading.playing ? 'fa-volume-high fg-2' : 'fa-pause fg-2'" aria-hidden="true"></i>
        <div class="min-w-0 flex-grow-1">
            <router-link v-if="reading.link" :to="reading.link" class="d-block text-sm fw-semibold text-truncate" :title="t('ui.bubbleReading.open', { title: reading.title })">{{
                reading.title
            }}</router-link>
            <div v-else class="text-sm fw-semibold text-truncate">{{ reading.title }}</div>
            <div v-if="reading.failed" class="text-xs fg-warning" role="status">{{ reading.failed.message }}</div>
            <div v-else class="text-xs fg-2" role="status">{{ reading.where }}</div>
        </div>
        <VoiceButton v-if="reading.source" id-prefix="bubble-reading" placement="bottom-end" icon-only />
        <button
            v-if="reading.failed && !reading.source"
            type="button"
            class="btn-text btn-icon btn-sm flex-shrink-0"
            :title="t('ui.bubbleReading.close')"
            :aria-label="t('ui.bubbleReading.close')"
            @click="reading.dismiss()"
        >
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
    </section>
</template>
