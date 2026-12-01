<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ContextBreakdown, ContextPartKey, Id } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';
import { formatBytes } from '../system/common/maintenance.ts';
import { shortCount, type ContextUse } from './common/conversation-format.ts';

/**
 * How full the model's context is, after the last reply: a ring, and "12.3k / 262k". Green, then amber past 70%, red
 * past 90%: past 100%, the oldest messages no longer fit. Clicking it opens a bubble with what fills the context
 * (docs/conversations.md, Context breakdown): a line per part, with its bar (its share of the whole), size and percent.
 */
const props = defineProps<{ use: ContextUse; conversationId: Id }>();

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

const PART_LABELS: Record<ContextPartKey, TranslationKey> = {
    instructions: 'assistant.conversation.contextPartInstructions',
    agent: 'assistant.conversation.contextPartAgent',
    memory: 'assistant.conversation.contextPartMemory',
    toolNotes: 'assistant.conversation.contextPartToolNotes',
    skills: 'assistant.conversation.contextPartSkills',
    toolDefinitions: 'assistant.conversation.contextPartToolDefinitions',
    messages: 'assistant.conversation.contextPartMessages',
    files: 'assistant.conversation.contextPartFiles',
    screen: 'assistant.conversation.contextPartScreen',
    replies: 'assistant.conversation.contextPartReplies',
    toolCalls: 'assistant.conversation.contextPartToolCalls'
};

/** Each part's bar colour, so a part keeps its colour whatever its size. */
const PART_THEMES: Record<ContextPartKey, string> = {
    instructions: 'primary',
    agent: 'info',
    memory: 'accent',
    toolNotes: 'secondary',
    skills: 'accent',
    toolDefinitions: 'warning',
    messages: 'success',
    files: 'danger',
    screen: 'secondary',
    replies: 'primary',
    toolCalls: 'info'
};

const breakdown = ref<ContextBreakdown | null>(null);
const error = ref('');
const loading = ref(false);
/** Bumped per open: only the latest answer is shown. */
let opened = 0;

/** The parts, biggest first, with their share of the whole. */
const rows = computed(() => {
    const total = breakdown.value?.bytes ?? 0;
    return [...(breakdown.value?.parts ?? [])].sort((a, b) => b.bytes - a.bytes).map((part) => ({ ...part, share: total > 0 ? part.bytes / total : 0 }));
});

/** Opening the bubble: measures the context as it is now. */
async function load(): Promise<void> {
    const mine = ++opened;
    error.value = '';
    loading.value = true;
    try {
        const result = await api.conversation.context(props.conversationId);
        if (mine === opened) breakdown.value = result;
    } catch (caught) {
        if (mine === opened) error.value = errorMessage(caught);
    } finally {
        if (mine === opened) loading.value = false;
    }
}
</script>

<template>
    <div class="d-inline-block">
        <button
            type="button"
            class="btn-text d-inline-flex align-items-center gap-1 text-xs fg-2 text-nowrap p-0"
            data-bs-toggle="menu"
            data-bs-auto-close="outside"
            data-bs-placement="top-end"
            aria-expanded="false"
            :title="title"
            :aria-label="`${t('assistant.conversation.contextLabel')}: ${percent}%`"
            @click="load"
        >
            <svg class="ring" :class="`theme-${theme}`" viewBox="0 0 18 18" aria-hidden="true">
                <circle class="track" cx="9" cy="9" r="7" />
                <circle class="fill" cx="9" cy="9" r="7" :stroke-dasharray="`${use.share * CIRCUMFERENCE} ${CIRCUMFERENCE}`" />
            </svg>
            {{ t('assistant.conversation.contextShort', { used: shortCount(use.used), size: shortCount(use.size) }) }}
        </button>
        <div class="menu context-menu p-3">
            <div class="fw-semibold text-sm">{{ t('assistant.conversation.contextDialogTitle') }}</div>
            <div class="text-xs fg-2 mb-2">{{ t('assistant.conversation.contextTotal', { used: shortCount(use.used), size: shortCount(use.size), percent }) }}</div>
            <p v-if="loading && !breakdown" class="mb-0 text-sm fg-2" role="status">{{ t('assistant.conversation.contextLoading') }}</p>
            <p v-else-if="error" class="mb-0 text-sm fg-danger" role="alert">{{ error }}</p>
            <p v-else-if="rows.length === 0" class="mb-0 text-sm fg-2">{{ t('assistant.conversation.contextEmpty') }}</p>
            <ul v-else class="parts list-unstyled mb-0 text-sm">
                <li v-for="row in rows" :key="row.key" class="part">
                    <span class="text-nowrap">{{ t(PART_LABELS[row.key]) }}</span>
                    <span class="bar" aria-hidden="true"><span class="bar-fill" :class="`theme-${PART_THEMES[row.key]}`" :style="{ width: `${Math.max(row.share * 100, 1)}%` }"></span></span>
                    <span class="fg-2 text-nowrap text-end">{{ formatBytes(row.bytes) }}</span>
                    <span class="fg-2 text-nowrap text-end">{{ Math.round(row.share * 100) }}%</span>
                </li>
            </ul>
            <p class="form-text text-xs mt-2 mb-0">{{ t('assistant.conversation.contextDialogHint') }}</p>
        </div>
    </div>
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

/* Above the sticky table headers and the floating player, as the other bubbles. */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.context-menu {
    width: min(26rem, calc(100vw - 2rem));
}

/* One grid for every line, so the bars start and end in the same place: name, bar, size, percent. */
.parts {
    display: grid;
    grid-template-columns: max-content 1fr max-content max-content;
    gap: 0.4rem 0.75rem;
    align-items: center;
}

.part {
    display: contents;
}

.bar {
    display: block;
    height: 0.5rem;
    border-radius: 0.25rem;
    background: var(--bs-border-color);
    overflow: hidden;
}

.bar-fill {
    display: block;
    height: 100%;
    background: var(--bs-theme-bg);
}
</style>
