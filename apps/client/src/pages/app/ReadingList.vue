<script setup lang="ts">
import { nextTick, ref } from 'vue';
import type { Id, ReadingSummary } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { shortTime } from '../assistant/common/conversation-format.ts';
import { readingLabel, WORDS_PER_MINUTE, type ReadingStore } from './common/reading.ts';

/**
 * The texts kept to read aloud, in the page's right-hand panel: pinned first, then the most recently changed. Each item
 * opens its text; a pinned one has a pin by its name; pin, rename and delete
 * show on hover or focus. Rename edits the title in place.
 */
const props = defineProps<{ store: ReadingStore; activeId: Id | null }>();
/** `open`: a text was picked. `removed`: the open text was deleted. */
const emit = defineEmits<{ open: [id: Id]; removed: [] }>();

const renaming = ref<Id | null>(null);
const draft = ref('');
const renameInput = ref<HTMLInputElement[] | null>(null);

function label(summary: ReadingSummary): { text: string; untitled: boolean } {
    const text = readingLabel(summary);
    return text ? { text, untitled: false } : { text: t('app.reading.untitled'), untitled: true };
}

/** About how long it takes to read: its length in words (about six characters each), at speed 1. */
function duration(summary: ReadingSummary): string {
    const minutes = Math.max(1, Math.round(summary.length / 6 / WORDS_PER_MINUTE));
    return t('app.reading.minutes', { minutes });
}

async function startRename(summary: ReadingSummary): Promise<void> {
    renaming.value = summary._id;
    draft.value = summary.title || summary.preview;
    await nextTick();
    renameInput.value?.[0]?.select();
}

async function finishRename(summary: ReadingSummary): Promise<void> {
    if (renaming.value !== summary._id) return;
    renaming.value = null;
    if (draft.value.trim() !== summary.title) await props.store.rename(summary._id, draft.value);
}

async function remove(summary: ReadingSummary): Promise<void> {
    if (window.confirm(t('app.reading.deleteConfirm', { name: label(summary).text })) && (await props.store.remove(summary._id))) emit('removed');
}
</script>

<template>
    <div v-if="store.state.listError" class="alert theme-danger m-2 text-sm" role="alert">{{ store.state.listError }}</div>
    <p v-if="!store.state.list.length" class="text-sm fg-2 m-3">{{ t('app.reading.noTexts') }}</p>
    <ul class="list-group list-group-flush">
        <li v-for="summary in store.state.list" :key="summary._id" class="list-group-item reading-item" :class="{ 'is-active': summary._id === activeId }">
            <input
                v-if="renaming === summary._id"
                ref="renameInput"
                v-model="draft"
                class="form-control form-control-sm"
                maxlength="120"
                :aria-label="t('app.reading.nameLabel')"
                @keydown.enter.prevent="finishRename(summary)"
                @keydown.esc.prevent="renaming = null"
                @blur="finishRename(summary)"
            />
            <div v-else class="d-flex align-items-start gap-1">
                <button type="button" class="reading-open text-start flex-grow-1 min-w-0" :aria-current="summary._id === activeId ? 'true' : undefined" @click="emit('open', summary._id)">
                    <span class="d-flex align-items-center gap-1">
                        <i v-if="summary.pinned" class="fa-solid fa-thumbtack text-xs fg-2" aria-hidden="true"></i>
                        <span class="text-truncate" :class="{ 'fst-italic': label(summary).untitled }">{{ label(summary).text }}</span>
                    </span>
                    <span class="d-block text-xs fg-2">{{ shortTime(summary.updatedAt) }} · {{ duration(summary) }}</span>
                </button>
                <div class="d-flex reading-actions">
                    <button
                        type="button"
                        class="btn-text btn-icon btn-sm"
                        :aria-pressed="summary.pinned"
                        :title="summary.pinned ? t('app.reading.unpin') : t('app.reading.pin')"
                        :aria-label="summary.pinned ? t('app.reading.unpin') : t('app.reading.pin')"
                        @click="store.setPinned(summary._id, !summary.pinned)"
                    >
                        <i class="fa-solid fa-thumbtack" :class="{ 'fg-2': !summary.pinned }" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="btn-text btn-icon btn-sm" :title="t('app.reading.rename')" :aria-label="t('app.reading.rename')" @click="startRename(summary)">
                        <i class="fa-solid fa-pen" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="btn-text btn-icon btn-sm" :title="t('app.reading.delete')" :aria-label="t('app.reading.delete')" @click="remove(summary)">
                        <i class="fa-solid fa-trash" aria-hidden="true"></i>
                    </button>
                </div>
            </div>
        </li>
    </ul>
</template>

<style scoped>
.reading-item {
    padding: 0.5rem 0.75rem;
}

.reading-item.is-active {
    background: var(--bs-bg-3);
    box-shadow: inset 3px 0 0 var(--bs-primary-bg);
}

.reading-open {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    cursor: pointer;
}

/* The actions show on hover or focus (and always on touch screens, which have no hover). */
.reading-actions {
    opacity: 0;
}

.reading-item:hover .reading-actions,
.reading-item:focus-within .reading-actions {
    opacity: 1;
}

@media (hover: none) {
    .reading-actions {
        opacity: 1;
    }
}
</style>
