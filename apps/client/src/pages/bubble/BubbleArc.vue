<script setup lang="ts">
import { computed } from 'vue';
import { BUBBLE_SIZE, arcOffsets } from '../../components/bubble.ts';
import { t } from '../../i18n/index.ts';
import type { BubbleReading } from './reading.ts';

/**
 * The reading's buttons, in an arc round the Jarvis bubble on the side away from the edge (docs/bubble.md, Step 4):
 * ⏮ ⏯ ⏭ ⏹. Shown on hover, a long press, or when one has the keyboard's focus; always there to Tab to.
 */
const props = defineProps<{
    reading: BubbleReading;
    /** Which way the arc opens, in degrees (`facing`). */
    toward: number;
    open: boolean;
}>();

/** Each button's 36 px circle, placed by its middle. */
const SIZE = 36;
const places = computed(() => arcOffsets(4, props.toward).map(({ x, y }) => ({ left: `${BUBBLE_SIZE / 2 + x - SIZE / 2}px`, top: `${BUBBLE_SIZE / 2 + y - SIZE / 2}px` })));
const playLabel = computed(() => (props.reading.playing ? t('ui.bubbleReading.pause') : t('ui.bubbleReading.play')));
</script>

<template>
    <div class="bubble-arc" :class="{ 'is-open': open }" role="group" :aria-label="t('ui.bubbleReading.controls', { title: reading.title })">
        <button
            type="button"
            class="arc-button rounded-circle bg-body border shadow"
            :style="places[0]"
            :disabled="reading.atStart"
            :title="t('ui.bubbleReading.previous')"
            :aria-label="t('ui.bubbleReading.previous')"
            @click="reading.step(-1)"
        >
            <i class="fa-solid fa-backward-step" aria-hidden="true"></i>
        </button>
        <button type="button" class="arc-button is-main rounded-circle shadow" :style="places[1]" :title="playLabel" :aria-label="playLabel" @click="reading.toggle()">
            <i class="fa-solid" :class="reading.playing ? 'fa-pause' : 'fa-play'" aria-hidden="true"></i>
        </button>
        <button
            type="button"
            class="arc-button rounded-circle bg-body border shadow"
            :style="places[2]"
            :disabled="reading.atEnd"
            :title="t('ui.bubbleReading.next')"
            :aria-label="t('ui.bubbleReading.next')"
            @click="reading.step(1)"
        >
            <i class="fa-solid fa-forward-step" aria-hidden="true"></i>
        </button>
        <button
            type="button"
            class="arc-button rounded-circle bg-body border shadow"
            :style="places[3]"
            :title="t('ui.bubbleReading.stop')"
            :aria-label="t('ui.bubbleReading.stop')"
            @click="reading.stop()"
        >
            <i class="fa-solid fa-stop" aria-hidden="true"></i>
        </button>
    </div>
</template>

<style scoped>
.bubble-arc {
    position: absolute;
    inset: 0;
    pointer-events: none;
}

.arc-button {
    position: absolute;
    width: 36px;
    height: 36px;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--bs-fg-body);
    font-size: 0.85rem;
    cursor: pointer;
    /* Folded into the bubble until opened; still in the Tab order, and a focused one opens the arc. */
    opacity: 0;
    transform: scale(0.4);
    transition:
        opacity 0.15s ease,
        transform 0.15s ease;
}

.arc-button.is-main {
    border: 0;
    background: var(--bs-primary-bg);
    color: var(--bs-primary-contrast);
}

.arc-button:disabled {
    cursor: default;
    color: var(--bs-fg-3);
}

.is-open .arc-button,
.bubble-arc:focus-within .arc-button {
    opacity: 1;
    transform: none;
    pointer-events: auto;
}

@media (prefers-reduced-motion: reduce) {
    .arc-button {
        transition: none;
    }
}
</style>
