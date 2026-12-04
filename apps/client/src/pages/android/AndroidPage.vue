<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, provide, reactive, ref, watch } from 'vue';
import MarkdownText from '../../components/MarkdownText.vue';
import { MESSAGE_IMAGES } from '../../components/message-images.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';
import { restoreTheme, showTheme } from '../../theme.ts';
import { connect, initialView, phaseOf, problemText, tapMessage, wordsOf, type AndroidPhase } from './android-view.ts';
import { shellBridge, type Bridge, type FromPage } from './bridge.ts';
import { createPhoneImages } from './phone-images.ts';

/**
 * The screen of Jarvis for Android (docs/android.md, The page as built): loaded in the app's WebView, without the app's
 * layout and without signing in. Everything on it comes from the shell over the bridge; its buttons send the shell
 * messages. Opened in a normal browser it only says to open it in the app. The workspace images its messages and the
 * reply show are the ones the server pushed (docs/android.md, Images): it never fetches one.
 */
const view = reactive(initialView(false));
const sheetOpen = ref(false);
const messagesBox = ref<HTMLElement | null>(null);
/** The problem on show, with when it came: each new one stays until dismissed, so it can be read after the fact. */
const shownProblem = ref<string | null>(null);
const problemAt = ref('');
const images = createPhoneImages();
provide(MESSAGE_IMAGES, images);
let bridge: Bridge | null = null;
let stop: (() => void) | null = null;

const phase = computed(() => phaseOf(view));
const words = computed(() => wordsOf(view));
const messages = computed(() => view.conversation?.messages ?? []);

const STATE_LINE: Record<AndroidPhase, TranslationKey> = {
    connecting: 'ai.android.connecting',
    removed: 'ai.android.removed',
    asleep: 'ai.android.asleep',
    listening: 'ai.android.listening',
    thinking: 'ai.android.thinking',
    speaking: 'ai.android.speaking'
};

const BUTTON_LABEL: Record<AndroidPhase, TranslationKey> = {
    connecting: 'ai.android.wake',
    removed: 'ai.android.removed',
    asleep: 'ai.android.wake',
    listening: 'ai.android.sleep',
    thinking: 'ai.android.sleep',
    speaking: 'ai.android.stop'
};

const ICON: Record<AndroidPhase, string> = {
    connecting: 'fa-circle-notch fa-spin',
    removed: 'fa-link-slash',
    asleep: 'fa-microphone-slash',
    listening: 'fa-microphone',
    thinking: 'fa-ellipsis',
    speaking: 'fa-stop'
};

const updateLine = computed(() => (view.update ? t('ai.android.updateReadyVersion', { version: view.update }) : t('ai.android.updateReady')));
function send(message: FromPage): void {
    bridge?.send(message);
}

function tap(): void {
    const message = tapMessage(view);
    if (message) send(message);
}

function answer(yes: boolean): void {
    if (view.ask) send({ type: 'answer', id: view.ask.id, yes });
}

function alarm(action: 'stop' | 'snooze'): void {
    if (view.ringing) send({ type: 'alert', id: view.ringing.id, action });
}

function turnOff(): void {
    sheetOpen.value = false;
    send({ type: 'turnOff' });
}

function dismissProblem(): void {
    shownProblem.value = null;
}

// A new problem shows until dismissed, even once the shell has cleared it (the next phrase heard): what went wrong stays
// on the screen to be read, with its time. Each new one replaces it.
watch(
    () => view.problem,
    (problem) => {
        if (!problem) return;
        shownProblem.value = problemText(problem);
        problemAt.value = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
);

// The newest message at the bottom, in sight.
watch(messages, async () => {
    await nextTick();
    if (messagesBox.value) messagesBox.value.scrollTop = messagesBox.value.scrollHeight;
});

function onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') sheetOpen.value = false;
}

onMounted(() => {
    showTheme('dark');
    bridge = shellBridge(window);
    stop = connect(view, bridge, images);
    document.addEventListener('keydown', onKey);
});

onUnmounted(() => {
    stop?.();
    images.clear();
    dismissProblem();
    document.removeEventListener('keydown', onKey);
    restoreTheme();
});
</script>

<template>
    <!-- Opened in a browser, not the app: nothing to show. -->
    <div v-if="view.shell === 'none'" class="android-page d-flex flex-column align-items-center justify-content-center text-center p-4 gap-3">
        <i class="fa-solid fa-mobile-screen-button android-note-icon fg-3" aria-hidden="true"></i>
        <h1 class="text-lg fw-semibold mb-0">{{ t('ai.android.notInApp') }}</h1>
        <p class="fg-2 text-sm mb-0">{{ t('ai.android.notInAppHint') }}</p>
    </div>

    <div v-else class="android-page d-flex flex-column">
        <!-- The conversation's name, New, and the gear. -->
        <header class="d-flex align-items-center gap-2 px-3 py-2 border-bottom">
            <h1 class="text-md fw-semibold text-truncate flex-grow-1 min-w-0 mb-0">{{ view.conversation?.title || t('ai.android.untitled') }}</h1>
            <button type="button" class="btn-subtle theme-secondary android-touch" :title="t('ai.android.newTitle')" :disabled="view.connection === 'removed'" @click="send({ type: 'new' })">
                <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('ai.android.newConversation') }}
            </button>
            <button type="button" class="btn-text btn-icon android-touch" :title="t('ai.android.settings')" :aria-label="t('ai.android.settings')" @click="sheetOpen = true">
                <i class="fa-solid fa-gear" aria-hidden="true"></i>
            </button>
        </header>

        <!-- What needs attention: the phone removed, a problem, an update. -->
        <div v-if="view.connection === 'removed'" class="alert theme-danger m-2 mb-0" role="alert"><i class="fa-solid fa-link-slash me-2" aria-hidden="true"></i>{{ t('ai.android.removed') }}</div>
        <div v-else-if="shownProblem" class="alert theme-warning m-2 mb-0 d-flex align-items-start gap-2 py-2 text-sm" role="alert">
            <span class="flex-grow-1"
                >{{ shownProblem }} <span class="fg-3">{{ problemAt }}</span></span
            >
            <button type="button" class="btn-text btn-icon btn-sm" :title="t('ai.android.dismiss')" :aria-label="t('ai.android.dismiss')" @click="dismissProblem">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
        </div>
        <div v-if="view.update !== null" class="alert theme-primary m-2 mb-0 d-flex align-items-center gap-2 py-2">
            <span class="flex-grow-1 text-sm">{{ updateLine }}</span>
            <button type="button" class="btn-solid theme-primary btn-sm" @click="send({ type: 'update' })">
                <i class="fa-solid fa-download me-1" aria-hidden="true"></i>{{ t('ai.android.update') }}
            </button>
        </div>

        <!-- The last messages, the newest at the bottom. -->
        <section ref="messagesBox" class="android-messages flex-grow-1 px-3 py-2 text-sm" :aria-label="t('ai.android.messages')">
            <p v-if="!messages.length" class="fg-3 text-center my-3">{{ t('ai.android.noMessages') }}</p>
            <div v-for="message in messages" :key="message.id" class="mb-2" :class="message.role === 'user' ? 'text-end' : ''">
                <div v-if="message.role === 'user'" class="d-inline-block bg-subtle-primary rounded-3 px-2 py-1 text-start android-said">
                    <div v-if="message.device?.name" class="android-device text-xs fg-3" :title="t('ai.android.phoneLine', { name: message.device.name })">📱 {{ message.device.name }}</div>
                    {{ message.text }}
                </div>
                <MarkdownText v-else class="android-md" :text="message.text" />
            </div>
        </section>

        <!-- The big button, and what it is doing. -->
        <section class="android-middle d-flex flex-column align-items-center justify-content-center gap-3 py-3">
            <div class="android-button-wrap" :class="[`is-${phase}`, { 'is-speech': view.speech && view.awake }]">
                <span class="android-ring" aria-hidden="true"></span>
                <button
                    type="button"
                    class="android-button rounded-circle"
                    :aria-label="t(BUTTON_LABEL[phase])"
                    :title="t(BUTTON_LABEL[phase])"
                    :aria-pressed="view.awake"
                    :disabled="phase === 'removed'"
                    @click="tap"
                >
                    <i class="fa-solid" :class="ICON[phase]" aria-hidden="true"></i>
                </button>
            </div>
            <p class="text-sm fg-2 mb-0 px-3 text-center" role="status" aria-live="polite">{{ t(STATE_LINE[phase]) }}</p>
        </section>

        <!-- The words: being said, heard, and the reply as it is written. -->
        <section class="android-words px-3 pb-3 text-sm">
            <p v-if="words.hearing" class="fst-italic fg-2 text-center mb-2">{{ words.hearing }}</p>
            <div v-if="words.heard" class="text-end mb-2">
                <div class="d-inline-block bg-subtle-primary rounded-3 px-2 py-1 text-start android-said">{{ words.heard }}</div>
            </div>
            <MarkdownText v-if="words.reply" class="android-md" :text="words.reply" />
        </section>

        <!-- A timer or alarm ringing: stopped or snoozed here (the shell acts at once and tells Jarvis). -->
        <div v-if="view.ringing" class="android-ringing bg-2 border-top shadow-lg p-3" role="alertdialog" :aria-label="view.ringing.title || t('ai.android.ringing')">
            <div class="text-xs fg-2 mb-1"><i class="fa-solid fa-bell me-1" aria-hidden="true"></i>{{ t('ai.android.ringing') }}</div>
            <p class="text-lg fw-semibold mb-3">{{ view.ringing.title || t('ai.android.ringing') }}</p>
            <div class="d-flex gap-3">
                <button type="button" class="btn-solid theme-danger btn-lg flex-grow-1 android-touch" @click="alarm('stop')">
                    <i class="fa-solid fa-stop me-2" aria-hidden="true"></i>{{ t('ai.android.alarmStop') }}
                </button>
                <button type="button" class="btn-subtle theme-secondary btn-lg flex-grow-1 android-touch" @click="alarm('snooze')">
                    <i class="fa-solid fa-moon me-2" aria-hidden="true"></i>{{ t('ai.android.alarmSnooze') }}
                </button>
            </div>
        </div>

        <!-- A tool asks first. -->
        <div v-if="view.ask" class="android-ask bg-2 border-top shadow-lg p-3" role="alertdialog" :aria-label="t('ai.android.question')">
            <div class="text-xs fg-2 mb-1">{{ t('ai.android.question') }}</div>
            <p class="text-md fw-semibold mb-3">{{ view.ask.text }}</p>
            <div class="d-flex gap-3">
                <button type="button" class="btn-solid theme-success btn-lg flex-grow-1 android-touch" @click="answer(true)">{{ t('ai.android.yes') }}</button>
                <button type="button" class="btn-solid theme-danger btn-lg flex-grow-1 android-touch" @click="answer(false)">{{ t('ai.android.no') }}</button>
            </div>
        </div>

        <!-- The settings sheet. -->
        <template v-if="sheetOpen">
            <div class="android-backdrop" @click="sheetOpen = false"></div>
            <div class="android-sheet bg-1 border-top shadow-lg rounded-top-4 p-3" role="dialog" aria-modal="true" :aria-label="t('ai.android.settings')">
                <div class="d-flex align-items-center mb-3">
                    <h2 class="text-md fw-semibold flex-grow-1 mb-0">{{ t('ai.android.settings') }}</h2>
                    <button type="button" class="btn-text btn-icon android-touch" :title="t('ai.android.close')" :aria-label="t('ai.android.close')" @click="sheetOpen = false">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                </div>
                <dl class="text-sm mb-3">
                    <template v-if="view.device">
                        <dt class="fg-2 fw-normal">{{ t('ai.android.device') }}</dt>
                        <dd>{{ view.device }}</dd>
                    </template>
                    <dt class="fg-2 fw-normal">{{ t('ai.android.version') }}</dt>
                    <dd class="mb-0">{{ view.version ?? t('ai.android.versionUnknown') }}</dd>
                </dl>
                <div class="d-flex flex-column gap-2">
                    <template v-if="view.update !== null">
                        <p class="text-sm mb-0">{{ updateLine }}</p>
                        <button type="button" class="btn-solid theme-primary btn-lg android-touch" @click="send({ type: 'update' })">
                            <i class="fa-solid fa-download me-2" aria-hidden="true"></i>{{ t('ai.android.update') }}
                        </button>
                    </template>
                    <button type="button" class="btn-outline theme-danger btn-lg android-touch" @click="turnOff">
                        <i class="fa-solid fa-power-off me-2" aria-hidden="true"></i>{{ t('ai.android.turnOff') }}
                    </button>
                    <p class="text-xs fg-2 mb-0">{{ t('ai.android.turnOffHint') }}</p>
                </div>
            </div>
        </template>
    </div>
</template>

<style scoped>
/* The whole window, held in it: only the messages and the words scroll. */
.android-page {
    position: relative;
    height: 100dvh;
    overflow: hidden;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
}

.android-note-icon {
    font-size: 3rem;
}

/* Fingers, not a mouse. */
.android-touch {
    min-height: 3rem;
    min-width: 3rem;
}

.android-messages {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
}

.android-said {
    max-width: 85%;
    overflow-wrap: anywhere;
    user-select: text;
}

.android-md {
    user-select: text;
}
/* A workspace image (MarkdownText's styles fit it to the width): not opened on a tap here. Until the server sends it, a
   faint box with the image mark. */
.android-md :deep(.md-image img) {
    cursor: default;
}
.android-md :deep(.md-image.is-waiting) {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 6rem;
    margin-block: 0.35em;
    border-radius: 0.375rem;
    background: color-mix(in oklab, currentColor 6%, transparent);
}
.android-md :deep(.md-image.is-waiting)::before {
    content: '\f03e';
    font-family: 'Font Awesome 7 Free', 'Font Awesome 6 Free';
    font-weight: 900;
    opacity: 0.35;
}

.android-words {
    max-height: 32dvh;
    overflow-y: auto;
}

/* The middle third: the button, the bubble's look, bigger. */
.android-middle {
    flex: 0 0 auto;
    min-height: 33dvh;
}

.android-button-wrap {
    position: relative;
    width: 9.5rem;
    height: 9.5rem;
}

.android-button {
    position: relative;
    width: 100%;
    height: 100%;
    border: 0;
    font-size: 3rem;
    --pulse: var(--bs-primary-bg);
    background: var(--bs-primary-bg);
    color: var(--bs-primary-contrast);
    --halo: 0 0 0 1px color-mix(in srgb, var(--pulse) 40%, transparent), 0 0 24px 4px rgb(0 0 0 / 0.35), 0 0 44px 10px color-mix(in srgb, var(--pulse) 45%, transparent);
    box-shadow: var(--halo);
    transition:
        background-color 0.2s,
        transform 0.1s;
    touch-action: manipulation;
}

.android-button:active {
    transform: scale(0.96);
}

/* Asleep (and waiting for the link): grey and still, a thin plain ring. */
.is-asleep .android-button,
.is-connecting .android-button,
.is-removed .android-button {
    --pulse: var(--bs-secondary-bg);
    background: var(--bs-secondary-bg);
    color: var(--bs-secondary-contrast);
    --halo: 0 0 0 3px var(--bs-border-color), 0 0 24px 4px rgb(0 0 0 / 0.35);
}

.is-connecting .android-button,
.is-removed .android-button {
    opacity: 0.7;
}

/* Awake: green, with a wide ring. */
.is-listening .android-button {
    --pulse: var(--bs-success-bg);
    background: var(--bs-success-bg);
    color: var(--bs-success-contrast);
    --halo: 0 0 0 6px var(--bs-success-border), 0 0 24px 4px rgb(0 0 0 / 0.35), 0 0 48px 14px color-mix(in srgb, var(--pulse) 55%, transparent);
}

/* Thinking and speaking: it pulses. */
.is-thinking .android-button,
.is-speaking .android-button {
    animation: android-pulse 2s ease-in-out infinite;
}

/* Someone talking: a ring that moves out from the button. */
.android-ring {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 3px solid var(--bs-success-border);
    opacity: 0;
    pointer-events: none;
}

.is-speech .android-ring {
    animation: android-ring 1.1s ease-out infinite;
}

@keyframes android-pulse {
    50% {
        box-shadow:
            var(--halo),
            0 0 0 18px color-mix(in srgb, var(--pulse) 30%, transparent);
    }
}

@keyframes android-ring {
    from {
        transform: scale(1);
        opacity: 0.8;
    }
    to {
        transform: scale(1.35);
        opacity: 0;
    }
}

/* Over the words, at the bottom, until answered. */
.android-ask {
    position: absolute;
    inset-inline: 0;
    bottom: 0;
    z-index: 10;
}

/* A ringing alarm comes first, over a question. */
.android-ringing {
    position: absolute;
    inset-inline: 0;
    bottom: 0;
    z-index: 11;
}

/* The phone a message was said on: a quiet line above it. */
.android-device {
    opacity: 0.8;
}

.android-backdrop {
    position: absolute;
    inset: 0;
    z-index: 20;
    background: rgb(0 0 0 / 0.5);
}

.android-sheet {
    position: absolute;
    inset-inline: 0;
    bottom: 0;
    z-index: 21;
    max-height: 80dvh;
    overflow-y: auto;
}

@media (prefers-reduced-motion: reduce) {
    .android-button,
    .android-ring {
        animation: none !important;
    }
}
</style>
