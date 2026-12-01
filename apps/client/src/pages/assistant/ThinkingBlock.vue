<script setup lang="ts">
import { nextTick, ref, useTemplateRef, watch } from 'vue';
import { t } from '../../i18n/index.ts';
import { shortDuration } from './common/conversation-format.ts';

/**
 * What the model thought before it answered (docs/conversations.md, Thinking), as a block that opens and closes. While
 * the model thinks it is open, "Thinking…", following the text as it comes; once the model answers or calls a tool it
 * closes, and says how long it thought. Opened again, it is the whole thinking, as plain text.
 */
const props = defineProps<{
    text: string;
    /** The model is thinking now. */
    active?: boolean;
    /** How long it thought, once it has. */
    durationMs?: number;
}>();

const open = ref(props.active ?? false);
const body = useTemplateRef<HTMLDivElement>('body');

watch(
    () => props.active,
    (active) => (open.value = active ?? false)
);

// While it thinks: kept at the end of the text, unless the person scrolled up in it.
watch(
    () => props.text,
    async () => {
        const element = body.value;
        if (!props.active || !element) return;
        const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
        await nextTick();
        if (atEnd) element.scrollTop = element.scrollHeight;
    }
);

function onToggle(event: Event): void {
    open.value = (event.target as HTMLDetailsElement).open;
}
</script>

<template>
    <details class="thinking rounded-2 bg-1 text-sm mb-2" :open="open" :aria-label="t('assistant.thought.label')" @toggle="onToggle">
        <summary class="d-flex align-items-center gap-2 px-2 py-1 fg-2">
            <i class="fa-solid fa-brain" aria-hidden="true"></i>
            <template v-if="active">
                <span>{{ t('assistant.thought.active') }}</span>
                <span class="spinner-grow spinner-sm" aria-hidden="true"></span>
            </template>
            <span v-else>{{ durationMs ? t('assistant.thought.doneIn', { time: shortDuration(durationMs) }) : t('assistant.thought.done') }}</span>
        </summary>
        <div ref="body" class="thinking-text fg-2 px-2 pb-2">{{ text.trim() }}</div>
    </details>
</template>

<style scoped>
.thinking summary {
    cursor: pointer;
    list-style: none;
}

.thinking summary::-webkit-details-marker {
    display: none;
}

.thinking summary::before {
    content: '▸';
}

.thinking[open] summary::before {
    content: '▾';
}

/* Long thinking scrolls inside the block. */
.thinking-text {
    max-height: 20rem;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
}
</style>
