<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Id } from '@jarvis/api';
import { api } from '../../api/index.ts';
import PageHeader from '../../components/PageHeader.vue';
import SidePanel from '../../components/SidePanel.vue';
import { closeNarrowPanel } from '../../components/side-panel.ts';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import ConversationList from './ConversationList.vue';
import ConversationTranscript from './ConversationTranscript.vue';
import { createConversationStore } from './common/conversation.ts';
import { conversationLabel } from './common/conversation-format.ts';

/**
 * Assistant → Conversations (docs/conversations.md): the open conversation and the message box, with the list in the
 * right-hand panel. `/assistant/conversation` is a new conversation, saved with its first message;
 * `/assistant/conversation/:id` opens one.
 */
const route = useRoute();
const router = useRouter();
const store = createConversationStore(api.conversation);
const state = store.state;

const routeId = computed<Id | null>(() => (typeof route.params.id === 'string' && route.params.id ? Number(route.params.id) : null));
watch(routeId, (id) => void store.open(id), { immediate: true });
onMounted(() => void store.loadList());

/** The header: the conversation's name (as in the list), or "New conversation". */
const title = computed(() => {
    const conversation = state.conversation;
    if (!conversation) return t('assistant.conversation.new');
    const summary = state.list.find((entry) => entry._id === conversation._id);
    return conversationLabel({ title: conversation.title, preview: summary?.preview ?? '' }).text || t('assistant.conversation.untitled');
});

function openConversation(id: Id): void {
    closeNarrowPanel();
    if (id !== routeId.value) void router.push({ name: 'assistant-conversation', params: { id } });
}

function newConversation(): void {
    closeNarrowPanel();
    void router.push({ name: 'assistant-conversation' });
    composer.value?.focus();
}

async function rename(): Promise<void> {
    const conversation = state.conversation;
    if (!conversation) return;
    const name = window.prompt(t('assistant.conversation.nameLabel'), conversation.title || title.value);
    if (name !== null && name.trim() !== conversation.title) await store.rename(conversation._id, name);
}

async function remove(): Promise<void> {
    const conversation = state.conversation;
    if (!conversation || !window.confirm(t('assistant.conversation.deleteConfirm', { name: title.value }))) return;
    if (await store.remove(conversation._id)) void router.replace({ name: 'assistant-conversation' });
}

// The message box: Enter sends, Shift+Enter adds a line; it grows with its text, up to a point.
const draft = ref('');
const composer = useTemplateRef<HTMLTextAreaElement>('composer');

function fit(): void {
    const element = composer.value;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight + 2}px`;
}

async function send(): Promise<void> {
    const text = draft.value;
    if (!text.trim() || state.sending) return;
    draft.value = '';
    await nextTick(fit);
    const result = await store.send(text);
    // Not saved: the text goes back in the box, so nothing is lost.
    if (!result.sent && !draft.value) draft.value = text;
    if (result.createdId !== undefined) await router.replace({ name: 'assistant-conversation', params: { id: result.createdId } });
    await nextTick(fit);
    composer.value?.focus();
}

function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void send();
    }
}
</script>

<template>
    <div class="d-flex flex-column flex-grow-1 min-h-0">
        <PageHeader :title="title" :icon="ICONS.conversation" truncate>
            <template v-if="state.conversation">
                <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.conversation.rename')" :aria-label="t('assistant.conversation.rename')" @click="rename">
                    <i class="fa-solid fa-pen" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.conversation.delete')" :aria-label="t('assistant.conversation.delete')" @click="remove">
                    <i class="fa-solid fa-trash" aria-hidden="true"></i>
                </button>
            </template>
        </PageHeader>

        <ConversationTranscript :store="store" />

        <form class="pt-2 border-top" @submit.prevent="send">
            <div v-if="state.error" class="alert theme-danger py-2 mb-2" role="alert">{{ state.error }}</div>
            <label for="composer" class="visually-hidden">{{ t('assistant.conversation.messageLabel') }}</label>
            <div class="d-flex gap-2 align-items-end">
                <textarea
                    id="composer"
                    ref="composer"
                    v-model="draft"
                    class="form-control composer"
                    rows="1"
                    maxlength="32000"
                    :placeholder="t('assistant.conversation.placeholder')"
                    @input="fit"
                    @keydown="onKeydown"
                ></textarea>
                <button type="submit" class="btn-solid theme-primary" :disabled="!draft.trim() || state.sending">
                    <i class="fa-solid fa-paper-plane me-1" aria-hidden="true"></i>{{ t('assistant.conversation.send') }}
                </button>
            </div>
            <div class="form-text text-xs mt-1 mb-0">{{ t('assistant.conversation.hint') }}</div>
        </form>

        <SidePanel :title="t('assistant.conversation.listTitle')">
            <template #actions>
                <button type="button" class="btn-outline theme-primary btn-sm" :title="t('assistant.conversation.newTitle')" :disabled="!state.conversation" @click="newConversation">
                    <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('assistant.conversation.newButton') }}
                </button>
            </template>
            <ConversationList :store="store" :active-id="state.conversation?._id ?? null" @open="openConversation" @removed="router.replace({ name: 'assistant-conversation' })" />
        </SidePanel>
    </div>
</template>

<style scoped>
.composer {
    resize: none;
    max-height: 12rem;
    overflow-y: auto;
}
</style>
