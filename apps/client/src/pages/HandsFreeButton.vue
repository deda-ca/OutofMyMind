<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n/index.ts';
import { setHandsFree, useHandsFree } from '../hands-free.ts';
import { useScribe } from '../scribe.ts';

defineProps<{
    /** A circle with a border, for beside the message box; otherwise a small icon button. */
    round?: boolean;
}>();

/**
 * The hands-free switch (docs/hands-free.md), in the bubble's panel and by Conversations' speaker button: one session for
 * the app, so both show, and change, the same. On, an ear in the primary colour, which pulses while someone talks, with a
 * dot: Jarvis is writing what it hears (docs/scribe.md), or, in the warning colour, it is off the record.
 */
const handsFree = useHandsFree();
const scribe = useScribe();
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
            return [
                t('ui.handsFree.turnOff'),
                scribe.on ? t('ui.handsFree.writing') : t('ui.handsFree.offRecord'),
                scribe.meeting ? t('ui.handsFree.inMeeting', { title: scribe.meeting.title ?? '' }) : ''
            ]
                .filter(Boolean)
                .join('. ');
    }
});

function toggle(): void {
    setHandsFree(!on.value);
}
</script>

<template>
    <button
        type="button"
        class="hands-free-button"
        :class="[round ? ['is-round', on ? '' : 'btn-outline theme-secondary'] : 'btn-text btn-icon btn-sm', { 'is-on': on, 'is-hearing': handsFree.speech.value, 'is-waiting': status === 'waiting' || status === 'paused' }]"
        :aria-pressed="on"
        :title="title"
        :aria-label="title"
        @click="toggle"
    >
        <i class="fa-solid" :class="status === 'starting' ? 'fa-spinner fa-spin' : 'fa-ear-listen'" aria-hidden="true"></i>
        <span v-if="on && status !== 'starting'" class="record-dot" :class="{ 'is-off': !scribe.on, 'is-meeting': scribe.meeting && scribe.on }" aria-hidden="true"></span>
    </button>
</template>

<style scoped>
.hands-free-button {
    position: relative;
}

.record-dot {
    position: absolute;
    top: 0.15rem;
    right: 0.15rem;
    width: 0.4rem;
    height: 0.4rem;
    border-radius: 50%;
    background: var(--bs-primary-fg);
}

.record-dot.is-meeting {
    width: 0.5rem;
    height: 0.5rem;
    background: var(--bs-danger-fg);
}

.record-dot.is-off {
    background: var(--bs-warning-fg);
    box-shadow: 0 0 0 1px var(--bs-warning-fg);
}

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

/* The round one beside the message box: off, an outlined circle; on, a full-colour disc (like the bubble) with a ring that keeps expanding from it, faster while someone is talking. */
.hands-free-button.is-round {
    --pulse: var(--bs-primary-bg);
    --halo: 0 0 0 1px color-mix(in srgb, var(--pulse) 40%, transparent), 0 0 8px 1px rgb(0 0 0 / 0.3), 0 0 16px 3px color-mix(in srgb, var(--pulse) 40%, transparent);
}

.hands-free-button.is-round.is-on {
    border: 0;
    background: var(--bs-primary-bg);
    color: var(--bs-primary-contrast);
    box-shadow: var(--halo);
    animation: hands-free-ring 2.2s ease-out infinite;
}

.hands-free-button.is-round.is-on.is-waiting {
    --pulse: var(--bs-warning-bg);
    background: var(--bs-warning-bg);
    color: var(--bs-warning-contrast);
}

.hands-free-button.is-round.is-on.is-hearing {
    animation-duration: 0.9s;
}

.hands-free-button.is-round .record-dot {
    top: 0.6rem;
    right: 0.6rem;
    width: 0.7rem;
    height: 0.7rem;
    background: var(--bs-primary-contrast);
}

.hands-free-button.is-round .record-dot.is-meeting {
    width: 0.85rem;
    height: 0.85rem;
    background: var(--bs-danger-bg);
    box-shadow: 0 0 0 2px var(--bs-primary-contrast);
}

.hands-free-button.is-round .record-dot.is-off {
    background: var(--bs-warning-bg);
    box-shadow: 0 0 0 2px var(--bs-primary-contrast);
}

@keyframes hands-free-ring {
    0% {
        box-shadow:
            var(--halo),
            0 0 0 0 color-mix(in srgb, var(--pulse) 55%, transparent);
    }
    100% {
        box-shadow:
            var(--halo),
            0 0 0 0.9rem color-mix(in srgb, var(--pulse) 0%, transparent);
    }
}

@keyframes hands-free-hear {
    50% {
        transform: scale(1.25);
    }
}

@media (prefers-reduced-motion: reduce) {
    .hands-free-button,
    .hands-free-button i {
        animation: none !important;
    }
}
</style>
