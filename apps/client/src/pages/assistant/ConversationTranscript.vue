<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue';
import type { Attachment, Id, MessageVoice } from '@jarvis/api';
import MarkdownText from '../../components/MarkdownText.vue';
import AttachmentChip from './AttachmentChip.vue';
import AttachmentImage from './AttachmentImage.vue';
import ThinkingBlock from './ThinkingBlock.vue';
import ToolCallList from './ToolCallList.vue';
import ToolApproval from './ToolApproval.vue';
import type { ImageCache } from './common/attachment-images.ts';
import ReadAloudText from '../../components/ReadAloudText.vue';
import type { ReadAloud, ReadKey } from '../../components/read-aloud.ts';
import { t } from '../../i18n/index.ts';
import { screenLine, screenShown } from '../../screen.ts';
import { dividerLabel, modelName, shortCount, shortDuration, timeDividers } from './common/conversation-format.ts';
import { messageKey, type ConversationStore, type ShownMessage } from './common/conversation.ts';
import { effortKey, formatTemperature } from './common/tuning.ts';

/** How a hands-free message's voice matched: whose, and how close (a short phrase's is a guess). */
function voiceLine(voice: MessageVoice): string {
    const score = voice.score.toFixed(2);
    const line =
        voice.who === 'owner'
            ? t('assistant.conversation.voiceOwner', { score })
            : voice.who === 'person' && voice.name
              ? t('assistant.conversation.voicePerson', { name: voice.name, score })
              : t('assistant.conversation.voiceOther', { score });
    return voice.short ? t('assistant.conversation.voiceShort', { line }) : line;
}

/**
 * The open conversation's messages: the user's on the right in a bubble, Jarvis's on the left at full width, both as
 * Markdown, with a time divider before each group. Under each reply, how it went: the model, the tokens it wrote, its
 * speed and how long it took, and a play button that says it aloud (when there is a voice). A reply being said has its
 * sentence and word highlighted (docs/read-aloud.md); a double click on a word of a reply reads it from there. It stays
 * at the bottom while the person is there; scrolled up, a "Latest" button brings them back. Below the last message: the
 * reply as it is written ("thinking" before its first word; the model's own thinking, when it shows it, above the
 * reply in a block that opens and closes), or why there is none, with Retry. A message that was spoken
 * (docs/dictation.md) says so, with a button that plays what was said.
 */
const props = defineProps<{
    store: ConversationStore;
    reader: ReadAloud;
    /** The reply being written, to the reader. */
    liveKey: ReadKey;
    /** There is a speech model: replies have a play button, and a double click reads from a word. */
    canSpeak: boolean;
    /** The images messages carry, fetched once for their thumbnails. */
    images: ImageCache;
    /** The spoken message whose recordings are playing, if any. */
    hearing?: Id | null;
    /** The messages' text size (`components/text-size.ts`), 1 by default; the scroller and Latest button keep theirs. */
    zoom?: number;
}>();
const emit = defineEmits<{ play: [id: Id]; read: [key: ReadKey, word: number]; retry: [goOn: boolean]; saveFile: [attachment: Attachment]; hear: [message: ShownMessage] }>();

/** The reply being said: its play button is a stop button. */
const readingKey = computed(() => props.reader.key.value);

const state = computed(() => props.store.state);
const scroller = useTemplateRef<HTMLDivElement>('scroller');
/** The person is at the bottom: new messages keep it there. */
const following = ref(true);

const dividers = computed(() => timeDividers(state.value.messages));
/** The messages on screen: all but a stopped reply being replaced (Retry, Go on) while the new one is written. */
const shown = computed(() => state.value.messages.filter((message) => message._id !== state.value.replacing));

/** A message's images, shown as thumbnails; its other files, as chips. */
function imagesOf(message: ShownMessage): Attachment[] {
    return (message.attachments ?? []).filter((attachment) => attachment.kind === 'image');
}

function filesOf(message: ShownMessage): Attachment[] {
    return (message.attachments ?? []).filter((attachment) => attachment.kind !== 'image');
}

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

// A new message, "thinking", or more of the reply: follow it when at the bottom. Another conversation: start at its bottom.
watch(
    () => [state.value.messages.length, state.value.sending, state.value.streaming, state.value.streamingThinking, state.value.streamingTools.length, state.value.replyError, props.store.unanswered()],
    () => following.value && void toBottom()
);
watch(
    () => state.value.conversation?._id,
    () => void toBottom()
);
// Coming back to the page: the conversation is already open (so nothing above changes), but the new scroller starts at the top.
onMounted(() => void toBottom());
// The messages arrive after the conversation is chosen: start at the bottom once they are in.
watch(
    () => state.value.loading,
    (loading) => !loading && void toBottom()
);

/** The reply whose Markdown was just copied: its button shows a check for a moment. */
const copiedId = ref<Id | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

/** Copies a reply as written (its Markdown), not as shown. */
async function copyReply(message: ShownMessage): Promise<void> {
    try {
        await navigator.clipboard.writeText(message.text);
    } catch {
        return; // No clipboard (an insecure page, or denied).
    }
    copiedId.value = message._id;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copiedId.value = null), 1500);
}

function time(iso: string): string {
    return dividerLabel(iso);
}

/** The details of a reply's stats, for its tooltip: every count, and the wait before the first word. */
function statsTitle(message: ShownMessage): string {
    const stats = message.stats;
    const lines = [time(message.createdAt)];
    if (message.model) lines.push(t('assistant.conversation.statsModel', { model: message.model }));
    if (message.effort) lines.push(t('assistant.tuning.statsEffort', { level: t(effortKey(message.effort)) }));
    if (message.temperature !== undefined) lines.push(t('assistant.tuning.statsTemperature', { value: formatTemperature(message.temperature) }));
    if (stats?.inputTokens !== undefined) lines.push(t('assistant.conversation.statsInput', { count: stats.inputTokens.toLocaleString() }));
    if (stats?.outputTokens !== undefined) lines.push(t('assistant.conversation.statsOutput', { count: stats.outputTokens.toLocaleString() }));
    if (stats?.firstTokenMs !== undefined) lines.push(t('assistant.conversation.statsFirstWord', { time: shortDuration(stats.firstTokenMs) }));
    if (stats) lines.push(t('assistant.conversation.statsTotal', { time: shortDuration(stats.durationMs) }));
    return lines.join('\n');
}
</script>

<template>
    <div class="position-relative flex-grow-1 min-h-0 d-flex flex-column">
        <div ref="scroller" class="flex-grow-1 overflow-auto px-1" aria-live="polite" @scroll.passive="onScroll">
            <!-- The messages, zoomed to the page's text size (A− and A+); inside the scroller, so it scrolls as before. -->
            <div :style="{ zoom: String(zoom ?? 1) }">
                <p v-if="state.loading" class="fg-2 text-center my-5"><span class="spinner-border spinner-sm me-2" aria-hidden="true"></span>{{ t('assistant.conversation.loading') }}</p>
                <p v-else-if="!state.messages.length" class="fg-2 text-center my-5">{{ t('assistant.conversation.start') }}</p>

                <template v-for="message in shown" :key="message._id">
                    <div v-if="dividers.get(message._id)" class="text-center text-xs fg-2 my-3">{{ dividers.get(message._id) }}</div>
                    <div v-if="message.role === 'user'" class="d-flex justify-content-end mb-3">
                        <div
                            class="user-bubble bg-subtle-primary rounded-7 px-5 py-4"
                            :class="{ 'is-pending': message.pending }"
                            :title="message.pending ? t('assistant.conversation.sending') : time(message.createdAt)"
                        >
                            <span class="visually-hidden">{{ t('assistant.conversation.you') }}:</span>
                            <ul v-if="imagesOf(message).length" class="list-unstyled d-flex flex-wrap gap-2 mb-1" :aria-label="t('assistant.attachment.imagesLabel')">
                                <li v-for="attachment in imagesOf(message)" :key="attachment._id">
                                    <AttachmentImage :attachment="attachment" :images="images" />
                                </li>
                            </ul>
                            <ul v-if="filesOf(message).length" class="list-unstyled d-flex flex-wrap gap-1 mb-1" :aria-label="t('assistant.attachment.listLabel')">
                                <li v-for="attachment in filesOf(message)" :key="attachment._id" class="min-w-0">
                                    <AttachmentChip
                                        :name="attachment.name"
                                        :size="attachment.size"
                                        :kind="attachment.kind"
                                        :pages="attachment.pages"
                                        :openable="!message.pending"
                                        @open="emit('saveFile', attachment)"
                                    />
                                </li>
                            </ul>
                            <div v-if="message.speaker" class="text-xs fw-semibold mb-1">
                                <i class="fa-solid fa-user me-1" aria-hidden="true"></i>{{ t('assistant.conversation.saidBy', { name: message.speaker.name }) }}
                            </div>
                            <details v-if="message.heard?.length" class="text-xs fg-2 mb-1">
                                <summary><i class="fa-solid fa-ear-listen me-1" aria-hidden="true"></i>{{ t('assistant.conversation.heard', { count: message.heard.length }) }}</summary>
                                <ul class="list-unstyled mb-0 mt-1">
                                    <li v-for="(line, index) in message.heard" :key="index">
                                        <span class="fw-semibold">{{ line.name ?? t('assistant.conversation.heardUnknown') }}:</span> {{ line.text
                                        }}<span v-if="line.score !== undefined" class="ms-1">({{ line.score.toFixed(2) }})</span>
                                    </li>
                                </ul>
                            </details>
                            <MarkdownText v-if="message.text" :text="message.text" />
                            <!-- The card's foot: on the left what the message was sent from (the screen and what was selected), then how close the voice was; at the right, the recording. -->
                            <div
                                v-if="message.voice || message.device || message.messenger || message.form || screenShown(message.screen) || message.dictations?.length"
                                class="d-flex align-items-center gap-3 text-xs fg-2 mt-2"
                            >
                                <span v-if="message.form" class="min-w-0 text-truncate" :title="t('assistant.form.answeredLate')">📝 {{ message.form.title }}</span>
                                <span v-if="message.device" class="min-w-0 text-truncate" :title="t('assistant.conversation.deviceTitle')">📱 {{ message.device.name }}</span>
                                <span v-if="message.messenger" class="min-w-0 text-truncate" :title="t('assistant.conversation.viaMessenger', { name: message.messenger.name })"
                                    >{{ message.messenger.icon ?? '💬' }} {{ message.messenger.name
                                    }}<template v-if="message.messenger.forwarded"> · {{ t('assistant.conversation.forwardedFrom', { name: message.messenger.forwarded.name }) }}</template></span
                                >
                                <span v-if="screenShown(message.screen)" class="min-w-0 text-truncate" :title="t('assistant.conversation.screenTitle')">
                                    <i class="fa-solid fa-location-dot me-1" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.conversation.screenTitle') }}: </span
                                    >{{ screenLine(message.screen) }}
                                </span>
                                <span v-if="message.voice" class="text-nowrap" :title="t('assistant.conversation.voiceTitle')">
                                    <i class="fa-solid fa-wave-square me-1" aria-hidden="true"></i>{{ voiceLine(message.voice) }}
                                </span>
                                <span v-if="message.dictations?.length" class="d-flex align-items-center gap-1 ms-auto flex-shrink-0">
                                    <i class="fa-solid fa-microphone" aria-hidden="true"></i>{{ t('assistant.dictation.spoken') }}
                                    <button
                                        v-if="!message.pending"
                                        type="button"
                                        class="btn-text btn-icon btn-sm"
                                        :class="{ 'fg-primary': hearing === message._id }"
                                        :title="hearing === message._id ? t('assistant.dictation.stopPlaying') : t('assistant.dictation.play')"
                                        :aria-label="hearing === message._id ? t('assistant.dictation.stopPlaying') : t('assistant.dictation.play')"
                                        :aria-pressed="hearing === message._id"
                                        @click="emit('hear', message)"
                                    >
                                        <i class="fa-solid" :class="hearing === message._id ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>
                                    </button>
                                </span>
                            </div>
                        </div>
                    </div>
                    <div v-else class="mb-3">
                        <span class="visually-hidden">{{ t('assistant.conversation.jarvis') }}:</span>
                        <ThinkingBlock v-if="message.thinking" :text="message.thinking" :duration-ms="message.stats?.thinkingMs" />
                        <ToolCallList v-if="message.tools?.length" :calls="message.tools" :late-forms="!state.sending" @late="(call, action) => store.sendForm(call, action)" />
                        <ReadAloudText :text="message.text" :reader="reader" :read-key="messageKey(message._id)" :seekable="canSpeak" @seek="(word) => emit('read', messageKey(message._id), word)" />
                        <div class="d-flex flex-wrap align-items-center gap-3 text-xs fg-2 mt-1" :title="statsTitle(message)">
                            <button
                                v-if="canSpeak"
                                type="button"
                                class="btn-text btn-icon btn-sm play-button"
                                :class="{ 'fg-primary': readingKey === messageKey(message._id) }"
                                :title="readingKey === messageKey(message._id) ? t('assistant.conversation.playStop') : t('assistant.conversation.playTitle')"
                                :aria-label="readingKey === messageKey(message._id) ? t('assistant.conversation.playStop') : t('assistant.conversation.play')"
                                :aria-pressed="readingKey === messageKey(message._id)"
                                @click="emit('play', message._id)"
                            >
                                <i class="fa-solid" :class="readingKey === messageKey(message._id) ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>
                            </button>
                            <button
                                v-if="message.text"
                                type="button"
                                class="btn-text btn-icon btn-sm copy-button"
                                :class="{ 'fg-success': copiedId === message._id }"
                                :title="copiedId === message._id ? t('assistant.conversation.copied') : t('assistant.conversation.copy')"
                                :aria-label="t('assistant.conversation.copy')"
                                @click="copyReply(message)"
                            >
                                <i class="fa-regular" :class="copiedId === message._id ? 'fa-check' : 'fa-copy'" aria-hidden="true"></i>
                            </button>
                            <span v-if="message.stopped" class="fg-warning"><i class="fa-solid fa-circle-stop me-1" aria-hidden="true"></i>{{ t('assistant.conversation.statsStopped') }}</span>
                            <span v-if="message.agent"
                                ><span v-if="message.agent.icon" class="me-1" aria-hidden="true">{{ message.agent.icon }}</span
                                >{{ message.agent.name }}</span
                            >
                            <span v-if="message.model"><i class="fa-solid fa-microchip me-1" aria-hidden="true"></i>{{ modelName(message.model) }}</span>
                            <span v-if="message.effort" :title="t('assistant.tuning.effortLabel')"><i class="fa-solid fa-brain me-1" aria-hidden="true"></i>{{ t(effortKey(message.effort)) }}</span>
                            <span v-if="message.temperature !== undefined" :title="t('assistant.tuning.temperatureLabel')"
                                ><i class="fa-solid fa-temperature-half me-1" aria-hidden="true"></i>{{ formatTemperature(message.temperature) }}</span
                            >
                            <span v-if="message.stats?.outputTokens !== undefined">{{ t('assistant.conversation.statsTokens', { count: shortCount(message.stats.outputTokens) }) }}</span>
                            <span v-if="message.stats?.tokensPerSecond !== undefined">{{ t('assistant.conversation.statsSpeed', { speed: message.stats.tokensPerSecond.toFixed(1) }) }}</span>
                            <span v-if="message.stats"><i class="fa-regular fa-clock me-1" aria-hidden="true"></i>{{ shortDuration(message.stats.durationMs) }}</span>
                        </div>
                    </div>
                </template>

                <template v-if="state.sending">
                    <ThinkingBlock v-if="state.streamingThinking" :text="state.streamingThinking" :active="state.thinkingNow" />
                    <ToolCallList v-if="state.streamingTools.length" :calls="state.streamingTools" />
                    <ToolApproval
                        v-for="call in state.streamingTools.filter((item) => item.status === 'waiting')"
                        :key="`approval-${call.id}`"
                        :call="call"
                        :answered="state.answered.includes(call.id)"
                        @answer="(allow, always) => store.approve(call, allow, always)"
                        @form="(action, secrets) => store.answerForm(call, action, secrets)"
                    />
                    <div v-if="state.streaming" class="mb-3">
                        <span class="visually-hidden">{{ t('assistant.conversation.jarvis') }}:</span>
                        <ReadAloudText :text="state.streaming" :reader="reader" :read-key="liveKey" :seekable="canSpeak" @seek="(word) => emit('read', liveKey, word)" />
                        <span class="spinner-grow spinner-sm fg-2" :title="t('assistant.conversation.writing')" aria-hidden="true"></span>
                    </div>
                    <p v-else-if="!state.thinkingNow" class="fg-2 mb-3"><span class="spinner-grow spinner-sm me-2" aria-hidden="true"></span>{{ t('assistant.conversation.thinking') }}</p>
                </template>
                <div v-else-if="state.replyError || store.unanswered() || store.stoppedLast()" class="d-flex align-items-center flex-wrap gap-2 mb-3 text-sm" role="status">
                    <span v-if="state.replyError || store.unanswered()" :class="state.replyError ? 'fg-danger' : 'fg-2'">{{ state.replyError || t('assistant.conversation.noReply') }}</span>
                    <button
                        v-if="store.unanswered() || store.stoppedLast()"
                        type="button"
                        class="btn-outline theme-secondary btn-sm"
                        :title="store.stoppedLast() ? t('assistant.conversation.retryHint') : undefined"
                        @click="emit('retry', false)"
                    >
                        <i class="fa-solid fa-rotate-right me-1" aria-hidden="true"></i>{{ t('assistant.conversation.retry') }}
                    </button>
                    <button v-if="store.stoppedLast()" type="button" class="btn-outline theme-secondary btn-sm" :title="t('assistant.conversation.goOnHint')" @click="emit('retry', true)">
                        <i class="fa-solid fa-forward me-1" aria-hidden="true"></i>{{ t('assistant.conversation.goOn') }}
                    </button>
                </div>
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

.play-button,
.copy-button {
    margin: -0.25rem 0;
}

.latest-button {
    position: absolute;
    bottom: 0.75rem;
    left: 50%;
    transform: translateX(-50%);
}
</style>
