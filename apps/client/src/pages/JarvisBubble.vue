<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Id } from '@jarvis/api';
import { api } from '../api/index.ts';
import { errorMessage } from '../api/errors.ts';
import MarkdownText from '../components/MarkdownText.vue';
import { BUBBLE_SIZE, DRAG_SLOP, besideBubble, parsePlace, pixelsToPlace, placeToPixels, type BubblePlace } from '../components/bubble.ts';
import { Dictation } from '../components/dictation.ts';
import type { ReadSource } from '../components/read-aloud.ts';
import { LIVE, ensureConversation, openConversation, setSpeak, useConversations } from '../conversations.ts';
import { t } from '../i18n/index.ts';
import { currentScreen, screenLine } from '../screen.ts';
import { useSpeech } from '../speech.ts';
import { conversationLabel } from './assistant/common/conversation-format.ts';
import { addText, setPartial, startDictation, type DictationText } from './assistant/common/dictation-text.ts';

/**
 * The Jarvis bubble (docs/bubble.md): one round button over every screen, dragged anywhere and kept there on this device.
 * Tap it and talk: what is heard shows beside it, and when you stop talking it is sent, with what the screen shows and
 * what is selected (`screen.ts`), to the conversation open last (`conversations.ts`, shared with Conversations). The reply
 * is said aloud when the speaker is on. Tap it while Jarvis writes or speaks to stop. The small button on it opens a
 * panel: the last messages, a box to type in, the speaker, and New.
 */
const store = useConversations();
const state = store.state;
const { reader, voice } = useSpeech();
const route = useRoute();
const router = useRouter();

// ------------------------------------------------------------------ where it is

const PLACE_KEY = 'jarvis.bubble.place';
const place = shallowRef<BubblePlace>(readPlace());
const viewport = ref({ width: window.innerWidth, height: window.innerHeight });
/** While dragged: where it is, in px; null otherwise. */
const dragAt = shallowRef<{ left: number; top: number } | null>(null);

function readPlace(): BubblePlace {
    try {
        return parsePlace(localStorage.getItem(PLACE_KEY));
    } catch {
        return parsePlace(null);
    }
}

const pixels = computed(() => dragAt.value ?? placeToPixels(place.value, viewport.value.width, viewport.value.height));
const bubbleStyle = computed(() => ({ left: `${pixels.value.left}px`, top: `${pixels.value.top}px` }));
const besideStyle = computed(() => besideBubble(pixels.value.left, pixels.value.top, viewport.value.width, viewport.value.height));

function onResize(): void {
    viewport.value = { width: window.innerWidth, height: window.innerHeight };
}

/** A press on the bubble: a drag once it moves past `DRAG_SLOP`, else a tap (the click that follows). */
let press: { x: number; y: number; left: number; top: number; id: number } | null = null;
/** The press was a drag: the click that ends it isn't a tap. */
let dragged = false;

function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    press = { x: event.clientX, y: event.clientY, left: pixels.value.left, top: pixels.value.top, id: event.pointerId };
    dragged = false;
}

function onPointerMove(event: PointerEvent): void {
    if (!press || event.pointerId !== press.id) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!dragAt.value && Math.hypot(dx, dy) < DRAG_SLOP) return;
    if (!dragAt.value) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragged = true;
    const { width, height } = viewport.value;
    dragAt.value = {
        left: Math.min(Math.max(0, press.left + dx), width - BUBBLE_SIZE),
        top: Math.min(Math.max(0, press.top + dy), height - BUBBLE_SIZE)
    };
}

function onPointerUp(event: PointerEvent): void {
    if (!press || event.pointerId !== press.id) return;
    press = null;
    const at = dragAt.value;
    if (!at) return;
    dragAt.value = null;
    place.value = pixelsToPlace(at.left, at.top, viewport.value.width, viewport.value.height);
    try {
        localStorage.setItem(PLACE_KEY, JSON.stringify(place.value));
    } catch {
        // Kept until reload.
    }
}

// ------------------------------------------------------------------ what it is doing

/** A message of a conversation is being said (a reply, or one said again). */
const speaking = computed(() => typeof reader.key.value === 'string' && reader.key.value.startsWith('message:'));
const canListen = computed(() => voice.listener() !== null);
const canSpeak = computed(() => voice.speaker() !== null);

/** What was heard while it listens: the settled words, then the ones still coming. */
const heard = shallowRef<DictationText>(startDictation('', 0));
/** The recordings of what is being said, sent with it. */
let dictations: Id[] = [];
/** Stop was asked so the words could be sent: send them when the last ones are in. */
let sendWhenDone = false;
const micError = ref('');

const dictation = new Dictation(
    { open: () => api.dictation.open() },
    {
        ready: (id) => dictations.push(id),
        text: (text) => {
            heard.value = addText(heard.value, text);
            quietSoon();
        },
        partial: (text) => {
            heard.value = setPartial(heard.value, text);
            quietSoon();
        },
        ended: (error) => {
            clearQuiet();
            micError.value = error ?? '';
            if (sendWhenDone && !error) void sendHeard();
            sendWhenDone = false;
        }
    }
);
const listening = computed(() => dictation.state.value !== 'idle');

type Phase = 'idle' | 'listening' | 'thinking' | 'writing' | 'speaking';
const phase = computed<Phase>(() => {
    if (listening.value) return 'listening';
    if (state.sending) return state.streaming ? 'writing' : 'thinking';
    return speaking.value ? 'speaking' : 'idle';
});
const PHASE_ICON: Record<Phase, string> = {
    idle: 'fa-microphone',
    listening: 'fa-microphone-lines',
    thinking: 'fa-ellipsis',
    writing: 'fa-stop',
    speaking: 'fa-stop'
};
const PHASE_LABEL = computed(() => {
    switch (phase.value) {
        case 'listening':
            return t('ui.bubble.listening');
        case 'thinking':
        case 'writing':
            return t('ui.bubble.stopReply');
        case 'speaking':
            return t('ui.bubble.stopSpeaking');
        default:
            return canListen.value ? t('ui.bubble.talk') : t('ui.bubble.open');
    }
});

// ------------------------------------------------------------------ listening: sent when you stop talking

/** Quiet this long after the last words: what was said is sent. */
const QUIET_MS = 1600;
/** Nothing said this long after the tap: it stops listening. */
const NOTHING_MS = 10_000;
let quietTimer: ReturnType<typeof setTimeout> | null = null;

function clearQuiet(): void {
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = null;
}

/** Words came: once they stop for `QUIET_MS` (and none are still being settled), it is sent. */
function quietSoon(): void {
    clearQuiet();
    quietTimer = setTimeout(() => {
        if (heard.value.partial > 0) return quietSoon();
        if (heard.value.text.trim()) finishListening();
    }, QUIET_MS);
}

function startListening(): void {
    micError.value = '';
    heard.value = startDictation('', 0);
    dictations = [];
    sendWhenDone = false;
    clearQuiet();
    quietTimer = setTimeout(() => dictation.cancel(), NOTHING_MS);
    void dictation.start();
}

/** Stops listening and sends what was heard, once the last words are in. */
function finishListening(): void {
    clearQuiet();
    if (!heard.value.text.trim()) return dictation.cancel();
    sendWhenDone = true;
    dictation.stop();
}

/** The bubble was tapped (or pressed with a key): talk, send now, or stop Jarvis. */
function tap(): void {
    if (dragged) {
        dragged = false;
        return;
    }
    // A tap: the moment the browser lets sound start, for the reply said later.
    reader.unlock();
    if (listening.value) return finishListening();
    if (state.sending || speaking.value) return stopJarvis();
    if (!canListen.value) {
        panelOpen.value = true;
        return void nextTick(() => box.value?.focus());
    }
    startListening();
}

function stopJarvis(): void {
    if (speaking.value) reader.stop();
    if (state.sending) void store.stop();
}

// ------------------------------------------------------------------ sending

/** The reply as the reader takes it: named after the conversation, and linked to it. */
function source(): ReadSource {
    const conversation = state.conversation;
    return {
        key: LIVE,
        title: title.value,
        route: conversation ? { name: 'assistant-conversation', params: { id: conversation._id } } : { name: 'assistant-conversation' },
        error: (error) => (state.speechError = errorMessage(error))
    };
}

async function sendHeard(): Promise<void> {
    const text = heard.value.text.trim();
    const spoken = dictations;
    heard.value = startDictation('', 0);
    dictations = [];
    if (text) await send(text, spoken);
}

/** Sends to the conversation open last, with the screen; what couldn't be sent goes in the panel's box. */
async function send(text: string, spoken: Id[] = []): Promise<void> {
    if (state.sending) return;
    await ensureConversation();
    if (speaking.value) reader.stop();
    const feed = state.speak && canSpeak.value ? reader.follow(source()) : null;
    const screen = currentScreen();
    const result = await store.send(text, {
        dictations: spoken,
        ...(screen ? { screen } : {}),
        // Conversations open on a new conversation: it shows the one just made.
        onCreated: (id) => {
            if (route.name === 'assistant-conversation' && !route.params.id) void router.replace({ name: 'assistant-conversation', params: { id } });
        }
    });
    feed?.end();
    if (!result.sent) {
        draft.value = text;
        panelOpen.value = true;
    }
}

// ------------------------------------------------------------------ the panel

const panelOpen = ref(false);
const draft = ref('');
const box = useTemplateRef<HTMLInputElement>('box');
/** The last few messages, as the panel shows them. */
const recent = computed(() => state.messages.slice(-4));
const screenNow = computed(() => currentScreen());

const title = computed(() => {
    const conversation = state.conversation;
    if (!conversation) return t('ui.bubble.newConversation');
    const summary = state.list.find((entry) => entry._id === conversation._id);
    return conversationLabel({ title: conversation.title, preview: summary?.preview ?? '' }).text || t('assistant.conversation.untitled');
});
const conversationRoute = computed(() => (state.conversation ? { name: 'assistant-conversation', params: { id: state.conversation._id } } : { name: 'assistant-conversation' }));
const errors = computed(() => [state.error, state.replyError, state.speechError, micError.value].filter(Boolean));

async function togglePanel(): Promise<void> {
    panelOpen.value = !panelOpen.value;
    if (!panelOpen.value) return;
    await ensureConversation();
    await nextTick();
    box.value?.focus();
}

function sendDraft(): void {
    const text = draft.value.trim();
    if (!text || state.sending) return;
    reader.unlock();
    draft.value = '';
    void send(text);
}

/** New: a new conversation, here and in Conversations. */
function newConversation(): void {
    if (route.name === 'assistant-conversation') void router.push({ name: 'assistant-conversation' });
    else void openConversation(null);
    box.value?.focus();
}

function toggleSpeak(): void {
    setSpeak(!state.speak);
    if (!state.speak && speaking.value) reader.stop();
}

/** Beside the bubble while the panel is closed: what it heard, or the reply as it comes. */
const caption = computed(() => {
    if (panelOpen.value) return '';
    if (phase.value === 'listening') return heard.value.text.trim() || t('ui.bubble.listening');
    if (phase.value === 'thinking') return t('ui.bubble.thinking');
    if (phase.value === 'writing') return state.streaming.length > 160 ? `…${state.streaming.slice(-160)}` : state.streaming;
    return micError.value || '';
});

function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && panelOpen.value) panelOpen.value = false;
}

onMounted(() => {
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeydown);
    void voice.load();
});
onUnmounted(() => {
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKeydown);
    clearQuiet();
    dictation.cancel();
});
</script>

<template>
    <div class="jarvis-bubble" :class="[`is-${phase}`, { 'is-dragging': dragAt }]" :style="bubbleStyle">
        <button
            type="button"
            class="bubble-main rounded-circle shadow-lg"
            :title="PHASE_LABEL"
            :aria-label="PHASE_LABEL"
            :aria-pressed="listening"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointercancel="onPointerUp"
            @click="tap"
        >
            <i class="fa-solid" :class="PHASE_ICON[phase]" aria-hidden="true"></i>
        </button>
        <button
            type="button"
            class="bubble-more rounded-circle bg-body border"
            :title="panelOpen ? t('ui.bubble.closePanel') : t('ui.bubble.openPanel')"
            :aria-label="panelOpen ? t('ui.bubble.closePanel') : t('ui.bubble.openPanel')"
            :aria-expanded="panelOpen"
            @click="togglePanel"
        >
            <i class="fa-solid" :class="panelOpen ? 'fa-xmark' : 'fa-comment-dots'" aria-hidden="true"></i>
        </button>
    </div>

    <div v-if="caption" class="bubble-caption bg-body border shadow-lg rounded-3 px-3 py-2 text-sm" :style="besideStyle" role="status" aria-live="polite">{{ caption }}</div>

    <aside v-if="panelOpen" class="bubble-panel bg-body border shadow-lg rounded-3 d-flex flex-column" :style="besideStyle" :aria-label="t('ui.bubble.panelLabel')">
        <div class="d-flex align-items-center gap-1 px-2 py-1 border-bottom">
            <router-link :to="conversationRoute" class="text-sm fw-semibold text-truncate flex-grow-1 min-w-0" :title="t('ui.bubble.openConversation')">{{ title }}</router-link>
            <button
                v-if="canSpeak"
                type="button"
                class="btn-text btn-icon btn-sm"
                :aria-pressed="state.speak"
                :title="state.speak ? t('ui.bubble.speakOn') : t('ui.bubble.speakOff')"
                :aria-label="state.speak ? t('ui.bubble.speakOn') : t('ui.bubble.speakOff')"
                @click="toggleSpeak"
            >
                <i class="fa-solid" :class="state.speak ? 'fa-volume-high' : 'fa-volume-xmark fg-2'" aria-hidden="true"></i>
            </button>
            <button type="button" class="btn-text btn-sm" :title="t('ui.bubble.newTitle')" :disabled="state.sending" @click="newConversation">
                <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('ui.bubble.new') }}
            </button>
        </div>
        <div class="bubble-messages flex-grow-1 px-2 py-2 text-sm">
            <p v-if="!recent.length && !state.sending" class="fg-2 mb-0">{{ t('ui.bubble.empty') }}</p>
            <div v-for="message in recent" :key="message._id" class="mb-2" :class="message.role === 'user' ? 'text-end' : ''">
                <div v-if="message.role === 'user'" class="d-inline-block bg-subtle-primary rounded-3 px-2 py-1 text-start">
                    <div v-if="message.screen" class="text-xs fg-2"><i class="fa-solid fa-location-dot me-1" aria-hidden="true"></i>{{ screenLine(message.screen) }}</div>
                    {{ message.text }}
                </div>
                <MarkdownText v-else :text="message.text" />
            </div>
            <MarkdownText v-if="state.sending && state.streaming" :text="state.streaming" />
            <p v-else-if="state.sending" class="fg-2 mb-0">{{ t('ui.bubble.thinking') }}</p>
        </div>
        <div v-for="error in errors" :key="error" class="alert theme-danger text-xs mx-2 mb-1 py-1 px-2" role="alert">{{ error }}</div>
        <div class="border-top px-2 py-2">
            <div v-if="screenNow" class="text-xs fg-2 text-truncate mb-1" :title="t('ui.bubble.screenTitle')">
                <i class="fa-solid fa-location-dot me-1" aria-hidden="true"></i>{{ screenLine(screenNow) }}
            </div>
            <form class="d-flex gap-1" @submit.prevent="sendDraft">
                <input ref="box" v-model="draft" class="form-control form-control-sm" maxlength="32000" :placeholder="t('ui.bubble.placeholder')" :aria-label="t('ui.bubble.placeholder')" />
                <button type="submit" class="btn-solid theme-primary btn-sm btn-icon" :disabled="!draft.trim() || state.sending" :title="t('ui.bubble.send')" :aria-label="t('ui.bubble.send')">
                    <i class="fa-solid fa-paper-plane" aria-hidden="true"></i>
                </button>
            </form>
        </div>
    </aside>
</template>

<style scoped>
/* Over every page; above the floating player. */
.jarvis-bubble {
    position: fixed;
    z-index: 1030;
    width: 56px;
    height: 56px;
    touch-action: none;
}

.bubble-main {
    width: 100%;
    height: 100%;
    border: 0;
    --pulse: var(--bs-primary-bg);
    background: var(--bs-primary-bg);
    color: var(--bs-primary-contrast);
    font-size: 1.35rem;
    cursor: grab;
    transition: transform 0.15s;
}

.is-dragging .bubble-main {
    cursor: grabbing;
    transform: scale(1.08);
}

.is-listening .bubble-main {
    --pulse: var(--bs-danger-bg);
    background: var(--bs-danger-bg);
    color: var(--bs-danger-contrast);
    animation: bubble-pulse 1.2s ease-in-out infinite;
}

.is-thinking .bubble-main,
.is-writing .bubble-main,
.is-speaking .bubble-main {
    animation: bubble-pulse 2s ease-in-out infinite;
}

@keyframes bubble-pulse {
    50% {
        box-shadow: 0 0 0 10px color-mix(in srgb, var(--pulse) 30%, transparent);
    }
}

/* The panel's button, on the bubble's top corner. */
.bubble-more {
    position: absolute;
    top: -6px;
    right: -6px;
    width: 24px;
    height: 24px;
    padding: 0;
    font-size: 0.7rem;
    color: inherit;
    cursor: pointer;
}

.bubble-caption {
    position: fixed;
    z-index: 1030;
    max-width: min(22rem, calc(100vw - 24px));
    overflow-wrap: anywhere;
}

.bubble-panel {
    position: fixed;
    z-index: 1030;
    width: min(24rem, calc(100vw - 24px));
    max-height: min(32rem, 70vh);
}

.bubble-messages {
    overflow-y: auto;
    min-height: 4rem;
}

@media (prefers-reduced-motion: reduce) {
    .bubble-main {
        animation: none !important;
    }
}
</style>
