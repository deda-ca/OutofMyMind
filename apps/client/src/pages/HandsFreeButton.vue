<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n/index.ts';
import { setHandsFree, useHandsFree } from '../hands-free.ts';

/**
 * The hands-free switch (docs/hands-free.md), in the bubble's panel and by Conversations' speaker button: one session for
 * the app, so both show, and change, the same. On, an ear in the primary colour, which pulses while someone talks.
 */
const handsFree = useHandsFree();
const status = handsFree.status;
const on = computed(() => status.value !== 'off');

const title = computed(() => {
    switch (status.value) {
        case 'off':
            return t('ui.handsFree.turnOn');
        case 'starting':
            return t('ui.handsFree.starting');
        case 'waiting':
            return t('ui.handsFree.waiting');
        case 'paused':
            return t('ui.handsFree.paused');
        default:
            return t('ui.handsFree.turnOff');
    }
});

function toggle(): void {
    setHandsFree(!on.value);
}
</script>

<template>
    <button
        type="button"
        class="btn-text btn-icon btn-sm hands-free-button"
        :class="{ 'is-on': on, 'is-hearing': handsFree.speech.value, 'is-waiting': status === 'waiting' || status === 'paused' }"
        :aria-pressed="on"
        :title="title"
        :aria-label="title"
        @click="toggle"
    >
        <i class="fa-solid" :class="status === 'starting' ? 'fa-spinner fa-spin' : 'fa-ear-listen'" aria-hidden="true"></i>
    </button>
</template>

<style scoped>
.hands-free-button:not(.is-on) {
    color: var(--bs-fg-2);
}

.hands-free-button.is-on {
    color: var(--bs-primary-fg);
}

.hands-free-button.is-waiting {
    color: var(--bs-warning-fg);
}

.hands-free-button.is-hearing i {
    animation: hands-free-hear 0.9s ease-in-out infinite;
}

@keyframes hands-free-hear {
    50% {
        transform: scale(1.25);
    }
}

@media (prefers-reduced-motion: reduce) {
    .hands-free-button i {
        animation: none !important;
    }
}
</style>
