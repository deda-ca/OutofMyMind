<script setup lang="ts">
import { nextTick, ref } from 'vue';
import type { ConversationSummary, Id } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { conversationLabel, shortTime } from './common/conversation-format.ts';
import type { ConversationStore } from './common/conversation.ts';

/**
 * The conversation list, in the page's right-hand panel: pinned first, then the most recent. Each item opens its
 * conversation; pin, rename and delete show on hover or focus. Rename edits the title in place.
 */
const props = defineProps<{ store: ConversationStore; activeId: Id | null }>();
/** `open`: a conversation was picked. `removed`: the open conversation was deleted. */
const emit = defineEmits<{ open: [id: Id]; removed: [] }>();

const renaming = ref<Id | null>(null);
const draft = ref('');
const renameInput = ref<HTMLInputElement[] | null>(null);

function label(summary: ConversationSummary): { text: string; untitled: boolean } {
    const shown = conversationLabel(summary);
    return shown.text ? shown : { text: t('assistant.conversation.untitled'), untitled: true };
}

async function startRename(summary: ConversationSummary): Promise<void> {
    renaming.value = summary._id;
    draft.value = summary.title || summary.preview;
    await nextTick();
    renameInput.value?.[0]?.select();
}

async function finishRename(summary: ConversationSummary): Promise<void> {
    if (renaming.value !== summary._id) return;
    renaming.value = null;
    if (draft.value.trim() !== summary.title) await props.store.rename(summary._id, draft.value);
}

function count(summary: ConversationSummary): string {
    return summary.messageCount === 1 ? t('assistant.conversation.messageCountOne') : t('assistant.conversation.messageCount', { count: summary.messageCount });
}

async function remove(summary: ConversationSummary): Promise<void> {
    if (window.confirm(t('assistant.conversation.deleteConfirm', { name: label(summary).text })) && (await props.store.remove(summary._id))) emit('removed');
}
</script>

<template>
    <div v-if="store.state.listError" class="alert theme-danger m-2 text-sm" role="alert">{{ store.state.listError }}</div>
    <p v-if="!store.state.list.length" class="text-sm fg-2 m-3">{{ t('assistant.conversation.noConversations') }}</p>
    <ul class="list-group list-group-flush">
        <li v-for="summary in store.state.list" :key="summary._id" class="list-group-item conversation-item" :class="{ 'is-active': summary._id === activeId }">
            <input
                v-if="renaming === summary._id"
                ref="renameInput"
                v-model="draft"
                class="form-control form-control-sm"
                maxlength="120"
                :aria-label="t('assistant.conversation.nameLabel')"
                @keydown.enter.prevent="finishRename(summary)"
                @keydown.esc.prevent="renaming = null"
                @blur="finishRename(summary)"
            />
            <div v-else class="d-flex align-items-start gap-1">
                <button type="button" class="conversation-open text-start flex-grow-1 min-w-0" :aria-current="summary._id === activeId ? 'true' : undefined" @click="emit('open', summary._id)">
                    <span class="d-flex align-items-center gap-1">
                        <i v-if="summary.pinned" class="fa-solid fa-thumbtack text-xs fg-2" aria-hidden="true"></i>
                        <span class="text-truncate" :class="{ 'fst-italic': label(summary).untitled }">{{ label(summary).text }}</span>
                    </span>
                    <span class="d-block text-xs fg-2">{{ shortTime(summary.updatedAt) }} · {{ count(summary) }}</span>
                </button>
                <div class="d-flex conversation-actions">
                    <button
                        type="button"
                        class="btn-text btn-icon btn-sm"
                        :aria-pressed="summary.pinned"
                        :title="summary.pinned ? t('assistant.conversation.unpin') : t('assistant.conversation.pin')"
                        :aria-label="summary.pinned ? t('assistant.conversation.unpin') : t('assistant.conversation.pin')"
                        @click="store.setPinned(summary._id, !summary.pinned)"
                    >
                        <i class="fa-solid fa-thumbtack" :class="{ 'fg-2': !summary.pinned }" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.conversation.rename')" :aria-label="t('assistant.conversation.rename')" @click="startRename(summary)">
                        <i class="fa-solid fa-pen" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.conversation.delete')" :aria-label="t('assistant.conversation.delete')" @click="remove(summary)">
                        <i class="fa-solid fa-trash" aria-hidden="true"></i>
                    </button>
                </div>
            </div>
        </li>
    </ul>
</template>

<style scoped>
.conversation-item {
    padding: 0.5rem 0.75rem;
}

.conversation-item.is-active {
    background: var(--bs-bg-3);
    box-shadow: inset 3px 0 0 var(--bs-primary-bg);
}

.conversation-open {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    cursor: pointer;
}

/* The actions show on hover or focus (and always on touch screens, which have no hover). */
.conversation-actions {
    opacity: 0;
}

.conversation-item:hover .conversation-actions,
.conversation-item:focus-within .conversation-actions {
    opacity: 1;
}

@media (hover: none) {
    .conversation-actions {
        opacity: 1;
    }
}
</style>
