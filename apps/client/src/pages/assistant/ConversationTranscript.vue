<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import MarkdownText from '../../components/MarkdownText.vue';
import { t } from '../../i18n/index.ts';
import { dividerLabel, timeDividers } from './common/conversation-format.ts';
import type { ConversationStore } from './common/conversation.ts';

/**
 * The open conversation's messages: the user's on the right in a bubble, Jarvis's on the left at full width, both as
 * Markdown, with a time divider before each group. It stays at the bottom while the person is there; scrolled up, a
 * "Latest" button brings them back. Below the last message: "thinking", or a reply that's missing, with Retry.
 */
const props = defineProps<{ store: ConversationStore }>();

const state = computed(() => props.store.state);
const scroller = useTemplateRef<HTMLDivElement>('scroller');
/** The person is at the bottom: new messages keep it there. */
const following = ref(true);

const dividers = computed(() => timeDividers(state.value.messages));

function onScroll(): void {
    const element = scroller.value;
    if (element) following.value = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
}

async function toBottom(): Promise<void> {
    await nextTick();
    const element = scroller.value;
    if (element) element.scrollTop = element.scrollHeight;
    following.value = true;
}

// A new message, or "thinking": follow it when at the bottom. Another conversation: start at its bottom.
watch(
    () => [state.value.messages.length, state.value.sending, props.store.unanswered()],
    () => following.value && void toBottom()
);
watch(
    () => state.value.conversation?._id,
    () => void toBottom()
);

function time(iso: string): string {
    return dividerLabel(iso);
}
</script>

<template>
    <div class="position-relative flex-grow-1 min-h-0 d-flex flex-column">
        <div ref="scroller" class="flex-grow-1 overflow-auto px-1" aria-live="polite" @scroll.passive="onScroll">
            <p v-if="state.loading" class="fg-2 text-center my-5"><span class="spinner-border spinner-sm me-2" aria-hidden="true"></span>{{ t('assistant.conversation.loading') }}</p>
            <p v-else-if="!state.messages.length" class="fg-2 text-center my-5">{{ t('assistant.conversation.start') }}</p>

            <template v-for="message in state.messages" :key="message._id">
                <div v-if="dividers.get(message._id)" class="text-center text-xs fg-2 my-3">{{ dividers.get(message._id) }}</div>
                <div v-if="message.role === 'user'" class="d-flex justify-content-end mb-3">
                    <div
                        class="user-bubble bg-subtle-primary rounded-3 px-3 py-2"
                        :class="{ 'is-pending': message.pending }"
                        :title="message.pending ? t('assistant.conversation.sending') : time(message.createdAt)"
                    >
                        <span class="visually-hidden">{{ t('assistant.conversation.you') }}:</span>
                        <MarkdownText :text="message.text" />
                    </div>
                </div>
                <div v-else class="mb-3" :title="time(message.createdAt)">
                    <span class="visually-hidden">{{ t('assistant.conversation.jarvis') }}:</span>
                    <MarkdownText :text="message.text" />
                </div>
            </template>

            <p v-if="state.sending" class="fg-2 mb-3"><span class="spinner-grow spinner-sm me-2" aria-hidden="true"></span>{{ t('assistant.conversation.thinking') }}</p>
            <div v-else-if="store.unanswered()" class="d-flex align-items-center flex-wrap gap-2 mb-3 text-sm" role="status">
                <span :class="state.replyError ? 'fg-danger' : 'fg-2'">{{ state.replyError || t('assistant.conversation.noReply') }}</span>
                <button type="button" class="btn-outline theme-secondary btn-sm" @click="store.retry()">
                    <i class="fa-solid fa-rotate-right me-1" aria-hidden="true"></i>{{ t('assistant.conversation.retry') }}
                </button>
            </div>
        </div>

        <button v-if="!following" type="button" class="btn-solid theme-secondary btn-sm latest-button" @click="toBottom">
            <i class="fa-solid fa-arrow-down me-1" aria-hidden="true"></i>{{ t('assistant.conversation.latest') }}
        </button>
    </div>
</template>

<style scoped>
.user-bubble {
    max-width: min(42rem, 85%);
}

.user-bubble.is-pending {
    opacity: 0.6;
}

.latest-button {
    position: absolute;
    bottom: 0.75rem;
    left: 50%;
    transform: translateX(-50%);
}
</style>
