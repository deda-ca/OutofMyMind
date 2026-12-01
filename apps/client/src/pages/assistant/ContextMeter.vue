<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { shortCount, type ContextUse } from './common/conversation-format.ts';

/**
 * How full the model's context is, after the last reply: a ring, and "12.3k / 262k". Green, then amber past 70%, red
 * past 90%: past 100%, the oldest messages no longer fit.
 */
const props = defineProps<{ use: ContextUse }>();

/** The ring's circumference, for a radius of 7. */
const CIRCUMFERENCE = 2 * Math.PI * 7;

const theme = computed(() => (props.use.share >= 0.9 ? 'danger' : props.use.share >= 0.7 ? 'warning' : 'success'));
const percent = computed(() => Math.round(props.use.share * 100));
const title = computed(() =>
    t('assistant.conversation.contextTitle', {
        used: props.use.used.toLocaleString(),
        size: props.use.size.toLocaleString(),
        percent: percent.value,
        left: Math.max(0, props.use.size - props.use.used).toLocaleString()
    })
);
</script>

<template>
    <span
        class="d-inline-flex align-items-center gap-1 text-xs fg-2 text-nowrap"
        :title="title"
        role="meter"
        :aria-valuenow="percent"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-label="t('assistant.conversation.contextLabel')"
    >
        <svg class="ring" :class="`theme-${theme}`" viewBox="0 0 18 18" aria-hidden="true">
            <circle class="track" cx="9" cy="9" r="7" />
            <circle class="fill" cx="9" cy="9" r="7" :stroke-dasharray="`${use.share * CIRCUMFERENCE} ${CIRCUMFERENCE}`" />
        </svg>
        {{ t('assistant.conversation.contextShort', { used: shortCount(use.used), size: shortCount(use.size) }) }}
    </span>
</template>

<style scoped>
.ring {
    width: 1rem;
    height: 1rem;
    transform: rotate(-90deg);
}

.ring circle {
    fill: none;
    stroke-width: 3;
}

.track {
    stroke: var(--bs-border-color);
}

.fill {
    stroke: var(--bs-theme-bg);
    stroke-linecap: round;
}
</style>
