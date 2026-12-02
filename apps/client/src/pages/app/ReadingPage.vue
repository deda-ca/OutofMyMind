<script lang="ts">
import { shallowRef } from 'vue';
import type { Id } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { createSentenceSaver, type ReadingStore } from './common/reading.ts';

/** Where reading is in each text: one for the app, as a reading goes on after the page is left (docs/reading.md). */
const sentences = createSentenceSaver(api.reading);
/** The page's store while the page is open: a reading started on an earlier visit keeps it up to date. */
let live: ReadingStore | null = null;
/** A text whose reading stopped because a sentence couldn't be said, and why: shown when that text is open. */
const failed = shallowRef<{ id: Id; message: string } | null>(null);
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import SidePanel from '../../components/SidePanel.vue';
import ReadAloudText from '../../components/ReadAloudText.vue';
import { closeNarrowPanel } from '../../components/side-panel.ts';
import type { ReadKey, ReadSource } from '../../components/read-aloud.ts';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { useSpeech } from '../../speech.ts';
import VoiceButton from '../ai/VoiceButton.vue';
import ReadingList from './ReadingList.vue';
import { READING_TEXT_MAX, createReadingStore, readingKey, readingLabel, readingStats, previewOf, zoomStep, ZOOMS } from './common/reading.ts';

/**
 * Applications → Read aloud (docs/reading.md): a text pasted in, read aloud sentence by sentence with the sentence and the
 * word being said highlighted, and the texts kept in the right-hand panel. `/assistant/reading` is a new text, saved with its
 * first keystrokes; `/assistant/reading/:id` opens one, where reading stopped.
 *
 * It reads with the app's reader (`speech.ts`), so leaving the page doesn't stop it: the floating player takes over,
 * and coming back to the text shows it being read again.
 */
const route = useRoute();
const router = useRouter();
const store = createReadingStore(api.reading, { created: (id) => void router.replace({ name: 'assistant-reading', params: { id } }) }, sentences);
const state = store.state;
const { reader, voice } = useSpeech();
const speechError = computed(() => (failed.value && failed.value.id === state.reading?._id ? failed.value.message : ''));
live = store;
onUnmounted(() => {
    if (live === store) live = null;
    void store.flush();
});

/** The open text, to the reader: its id, or `new` before it is saved. */
const key = computed<ReadKey>(() => readingKey(state.reading?._id ?? null));
/** This text is being read (or waiting for its first sound), paused or not. */
const reading = computed(() => reader.key.value === key.value);
const paused = computed(() => reading.value && reader.paused.value);
const playing = computed(() => reading.value && !reader.paused.value);
/** Nothing at all is being read: this page may move the reader's mark. */
const idle = computed(() => reader.key.value === null);
const canSpeak = computed(() => voice.speaker() !== null);

/**
 * The open text as the reader takes it. Where reading is goes to the page's store while the page is open (so it shows),
 * else straight to the server; read to the end, it starts from the top next time.
 */
function source(): ReadSource {
    const id = state.reading!._id;
    const at = (sentence: number, now: boolean): void => {
        if (live?.state.reading?._id === id) live.setSentence(sentence, now);
        else void sentences.set(id, sentence, now);
    };
    return {
        key: readingKey(id),
        title: title.value,
        route: { name: 'assistant-reading', params: { id } },
        progress: at,
        end: () => at(0, true),
        error: (error) => (failed.value = { id, message: errorMessage(error) })
    };
}

// The text: edited in a box, or shown as Markdown with the reading highlighted. A text with nothing in it is edited.
const editing = ref(false);
const editor = useTemplateRef<HTMLTextAreaElement>('editor');

async function startEditing(): Promise<void> {
    stopReading();
    cued = null;
    editing.value = true;
    await nextTick();
    editor.value?.focus();
}

function doneEditing(): void {
    if (state.text.trim()) editing.value = false;
    void store.flush();
}

/**
 * Pasting into the box as the whole text (an empty box, or all of it selected): the text is saved, shown, and read from
 * the top at once. Pasted among other text, it is an edit: the box stays. The paste is the click or key that lets sound
 * start, so the player is unlocked now, before the text is saved.
 */
async function onPaste(event: ClipboardEvent): Promise<void> {
    const box = event.target as HTMLTextAreaElement;
    if (box.selectionStart !== 0 || box.selectionEnd !== box.value.length) return;
    reader.unlock();
    // The paste lands (and `input` saves it) after this event.
    await new Promise((resolve) => setTimeout(resolve));
    if (!editing.value || !state.text.trim()) return;
    // A new text gets its id first, so it is read under the key it keeps.
    await store.flush();
    editing.value = false;
    await nextTick();
    if (canSpeak.value) play();
}

// Where reading is: the reader's mark while it reads or is cued, else where it stopped last time.
const spoken = computed(() => reader.spoken(key.value));
const sentence = computed(() => {
    const mark = reader.mark.value;
    return mark && mark.key === key.value ? mark.sentence : (state.reading?.sentence ?? 0);
});
const stats = computed(() => readingStats(spoken.value, sentence.value, voice.state.speed));
const statsText = computed(() => {
    const s = stats.value;
    if (!s.sentences) return '';
    const left = s.minutesLeft < 1 ? t('app.reading.statsUnderMinute') : t('app.reading.statsMinutes', { minutes: Math.round(s.minutesLeft) });
    return [
        t('app.reading.statsSentence', { sentence: s.sentence, sentences: s.sentences }),
        t('app.reading.statsPercent', { percent: s.percent }),
        left,
        t('app.reading.statsWords', { words: s.words.toLocaleString() })
    ].join(' · ');
});

/** The first word of sentence `index`, within the text. */
function sentenceStart(index: number): number {
    const starts = spoken.value?.starts ?? [];
    return starts[Math.max(0, Math.min(index, starts.length - 1))] ?? 0;
}

// Opening a text shows where reading stopped, once its words are on screen.
let cued: ReadKey | null = null;
watch(spoken, (words) => {
    if (!words?.starts.length || !idle.value || cued === key.value) return;
    cued = key.value;
    const at = state.reading?.sentence ?? 0;
    if (at > 0) reader.cue(key.value, sentenceStart(at));
});

/** Play, Pause, or go on. A click or a key: sound may start. */
function play(): void {
    if (!canSpeak.value || !spoken.value?.words.length || !state.reading) return;
    if (paused.value) return reader.resume();
    if (reading.value) return reader.pause();
    failed.value = null;
    void reader.readFrom(source(), sentenceStart(sentence.value));
}

/** Stop: back to the top. Another text being read goes on. */
function stop(): void {
    if (reading.value || idle.value) reader.stop();
    store.setSentence(0, true);
}

/** The sentence before or after (`delta` -1 or 1): read from there while reading (paused or not), else moved to. */
function step(delta: number): void {
    if (reading.value) return reader.step(delta);
    const count = spoken.value?.starts.length ?? 0;
    if (!count) return;
    const target = Math.max(0, Math.min(count - 1, sentence.value + delta));
    if (idle.value) reader.cue(key.value, sentenceStart(target));
    store.setSentence(target, true);
}

/** A double click on a word: read from there. */
function seek(word: number): void {
    if (!canSpeak.value || !state.reading) {
        if (idle.value) reader.cue(key.value, word);
        return;
    }
    failed.value = null;
    void reader.readFrom(source(), word);
}

/** This text stops being read (where it was is kept). Another text being read goes on. */
function stopReading(): void {
    if (reading.value) reader.stop();
}

// The text size: A− and A+, remembered in this browser.
const ZOOM_KEY = 'jarvis.reading.zoom';
const zoom = ref(1);
try {
    zoom.value = zoomStep(Number(localStorage.getItem(ZOOM_KEY)) || 1, 0);
} catch {
    // Storage refused (private browsing): the usual size.
}

function setZoom(step: number): void {
    zoom.value = zoomStep(zoom.value, step);
    try {
        localStorage.setItem(ZOOM_KEY, String(zoom.value));
    } catch {
        // The size still applies on this page.
    }
}

// Keys, outside the text box: Space plays or pauses, ← and → move a sentence, + and − change the text size.
function onKeydown(event: KeyboardEvent): void {
    if (editing.value || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, button, [contenteditable="true"]')) return;
    const actions: Record<string, () => void> = { ' ': play, ArrowLeft: () => step(-1), ArrowRight: () => step(1), '+': () => setZoom(1), '=': () => setZoom(1), '-': () => setZoom(-1) };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
}
onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));

/**
 * A paste anywhere on the page, outside a box: a new text, saved and read from the top. The one open is kept as it is,
 * where it stopped. The paste is the key that lets sound start, so the player is unlocked now.
 */
async function onPagePaste(event: ClipboardEvent): Promise<void> {
    if (editing.value) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    const text = (event.clipboardData?.getData('text/plain') ?? '').slice(0, READING_TEXT_MAX);
    if (!text.trim()) return;
    event.preventDefault();
    await readNewText(text);
}

/** A text made of `text` (a paste, or the Paste button), saved and read from the top. */
async function readNewText(text: string): Promise<void> {
    reader.unlock();
    stopReading();
    failed.value = null;
    await store.open(null);
    store.edit(text);
    // Saved first, so it is read under the id it keeps (the URL follows it).
    await store.flush();
    if (!state.reading) return;
    editing.value = false;
    await nextTick();
    if (canSpeak.value) play();
}

/** Why the Paste button could not paste ('' for nothing wrong). */
const pasteError = ref('');

/**
 * The Paste button: what is on the clipboard, as a paste anywhere on the page does it, for when Ctrl+V isn't at hand. The
 * browser asks once to read the clipboard; a refusal or an empty clipboard says so.
 */
async function pasteClipboard(): Promise<void> {
    pasteError.value = '';
    let text: string;
    try {
        text = (await navigator.clipboard.readText()).slice(0, READING_TEXT_MAX);
    } catch {
        pasteError.value = t('app.reading.pasteRefused');
        return;
    }
    if (!text.trim()) {
        pasteError.value = t('app.reading.pasteEmpty');
        return;
    }
    await readNewText(text);
}
onMounted(() => window.addEventListener('paste', onPagePaste));
onUnmounted(() => window.removeEventListener('paste', onPagePaste));

// The open text follows the URL.
const routeId = computed<Id | null>(() => (typeof route.params.id === 'string' && route.params.id ? Number(route.params.id) : null));
watch(
    routeId,
    async (id) => {
        // The text just created here is already open.
        if (id !== null && id === state.reading?._id) return;
        stopReading();
        failed.value = null;
        await store.open(id);
        editing.value = !state.text.trim();
        if (editing.value) await startEditing();
    },
    { immediate: true }
);

// Coming back to Read aloud opens the last text, or the newest. Only on arrival: "New" afterwards stays new.
const LAST_KEY = 'jarvis.reading';
watch(
    () => state.reading?._id,
    (id) => {
        if (id === undefined) return;
        try {
            localStorage.setItem(LAST_KEY, String(id));
        } catch {
            // Not remembered: the newest opens next time.
        }
    }
);

async function openLast(): Promise<void> {
    await store.loadList();
    if (routeId.value !== null || state.reading || state.text || !state.list.length) return;
    let last: number | null = null;
    try {
        last = Number(localStorage.getItem(LAST_KEY)) || null;
    } catch {
        // No storage: the newest.
    }
    const id = state.list.find((entry) => entry._id === last)?._id ?? state.list[0]!._id;
    void router.replace({ name: 'assistant-reading', params: { id } });
}

onMounted(() => {
    void openLast();
    void voice.load();
});

const title = computed(() => {
    if (!state.reading) return t('app.reading.new');
    const summary = state.list.find((entry) => entry._id === state.reading!._id);
    return readingLabel({ title: state.reading.title, preview: summary?.preview ?? previewOf(state.text) }) || t('app.reading.untitled');
});

function openReading(id: Id): void {
    closeNarrowPanel();
    if (id !== routeId.value) void router.push({ name: 'assistant-reading', params: { id } });
}

function newReading(): void {
    closeNarrowPanel();
    if (routeId.value === null && !state.reading) return void startEditing();
    void router.push({ name: 'assistant-reading' });
}

async function rename(): Promise<void> {
    const open = state.reading;
    if (!open) return;
    const name = window.prompt(t('app.reading.nameLabel'), open.title || title.value);
    if (name !== null && name.trim() !== open.title) await store.rename(open._id, name);
}

/** The open text was deleted from the list. */
function onRemoved(): void {
    stopReading();
    void router.replace({ name: 'assistant-reading' });
}

async function remove(): Promise<void> {
    const open = state.reading;
    if (!open || !window.confirm(t('app.reading.deleteConfirm', { name: title.value }))) return;
    if (await store.remove(open._id)) {
        stopReading();
        void router.replace({ name: 'assistant-reading' });
    }
}
</script>

<template>
    <div class="d-flex flex-column flex-grow-1 min-h-0 overflow-hidden">
        <PageHeader :title="title" :icon="ICONS.reading" truncate>
            <template v-if="state.reading">
                <button type="button" class="btn-text btn-icon btn-sm" :title="t('app.reading.rename')" :aria-label="t('app.reading.rename')" @click="rename">
                    <i class="fa-solid fa-pen" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn-text btn-icon btn-sm" :title="t('app.reading.delete')" :aria-label="t('app.reading.delete')" @click="remove">
                    <i class="fa-solid fa-trash" aria-hidden="true"></i>
                </button>
            </template>
        </PageHeader>

        <!-- The player, where it is, then the text size, the voice, and editing. -->
        <div class="d-flex flex-wrap align-items-center gap-2 pb-2 border-bottom">
            <div class="btn-group" role="group" :aria-label="t('app.reading.player')">
                <button
                    type="button"
                    class="btn-outline theme-secondary btn-sm"
                    :disabled="editing || !stats.sentences || sentence === 0"
                    :title="t('app.reading.previous')"
                    :aria-label="t('app.reading.previous')"
                    @click="step(-1)"
                >
                    <i class="fa-solid fa-backward-step" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn-solid theme-primary btn-sm play-button" :disabled="editing || !stats.sentences || !canSpeak" :title="t('app.reading.playTitle')" @click="play">
                    <i class="fa-solid me-1" :class="playing ? 'fa-pause' : 'fa-play'" aria-hidden="true"></i
                    >{{ playing ? t('app.reading.pause') : paused ? t('app.reading.resume') : t('app.reading.play') }}
                </button>
                <button
                    type="button"
                    class="btn-outline theme-secondary btn-sm"
                    :disabled="!reading && sentence === 0"
                    :title="t('app.reading.stop')"
                    :aria-label="t('app.reading.stop')"
                    @click="stop"
                >
                    <i class="fa-solid fa-stop" aria-hidden="true"></i>
                </button>
                <button
                    type="button"
                    class="btn-outline theme-secondary btn-sm"
                    :disabled="editing || !stats.sentences || sentence >= stats.sentences - 1"
                    :title="t('app.reading.next')"
                    :aria-label="t('app.reading.next')"
                    @click="step(1)"
                >
                    <i class="fa-solid fa-forward-step" aria-hidden="true"></i>
                </button>
            </div>
            <span class="text-sm fg-2" role="status">{{ statsText }}</span>
            <span class="flex-grow-1"></span>
            <VoiceButton id-prefix="reading" placement="bottom-end" />
            <button type="button" class="btn-outline theme-secondary btn-sm" :title="t('app.reading.pasteTitle')" @click="pasteClipboard">
                <i class="fa-solid fa-paste me-1" aria-hidden="true"></i>{{ t('app.reading.paste') }}
            </button>
            <div class="btn-group" role="group" :aria-label="t('app.reading.size')">
                <button
                    type="button"
                    class="btn-outline theme-secondary btn-sm"
                    :disabled="zoom <= ZOOMS[0]!"
                    :title="t('app.reading.smaller')"
                    :aria-label="t('app.reading.smaller')"
                    @click="setZoom(-1)"
                >
                    A−
                </button>
                <button
                    type="button"
                    class="btn-outline theme-secondary btn-sm"
                    :disabled="zoom >= ZOOMS.at(-1)!"
                    :title="t('app.reading.bigger')"
                    :aria-label="t('app.reading.bigger')"
                    @click="setZoom(1)"
                >
                    A+
                </button>
            </div>
            <button v-if="editing" type="button" class="btn-solid theme-primary btn-sm" :disabled="!state.text.trim()" :title="t('app.reading.doneTitle')" @click="doneEditing">
                <i class="fa-solid fa-check me-1" aria-hidden="true"></i>{{ t('app.reading.done') }}
            </button>
            <button v-else type="button" class="btn-outline theme-primary btn-sm" :title="t('app.reading.editTitle')" @click="startEditing">
                <i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('app.reading.edit') }}
            </button>
        </div>

        <div v-if="pasteError" class="alert theme-warning py-2 mt-2 mb-0" role="status">{{ pasteError }}</div>
        <div v-if="state.error" class="alert theme-danger py-2 mt-2 mb-0" role="alert">{{ state.error }}</div>
        <div v-if="speechError || voice.state.error" class="alert theme-warning py-2 mt-2 mb-0" role="status">
            <i class="fa-solid fa-volume-xmark me-1" aria-hidden="true"></i>{{ speechError || voice.state.error }}
        </div>
        <p v-else-if="voice.state.loaded && !canSpeak" class="form-text mt-2 mb-0">{{ t('app.reading.noSpeech') }}</p>

        <div class="flex-grow-1 min-h-0 overflow-auto pt-3 reading-body" :style="{ fontSize: `${zoom}rem` }">
            <p v-if="state.loading" class="fg-2">{{ t('app.reading.loading') }}</p>
            <template v-else-if="editing">
                <label for="reading-text" class="visually-hidden">{{ t('app.reading.textLabel') }}</label>
                <textarea
                    id="reading-text"
                    ref="editor"
                    class="form-control reading-editor"
                    :maxlength="READING_TEXT_MAX"
                    :value="state.text"
                    :placeholder="t('app.reading.placeholder')"
                    @input="store.edit(($event.target as HTMLTextAreaElement).value)"
                    @paste="onPaste"
                ></textarea>
            </template>
            <div v-else class="reading-text">
                <ReadAloudText :text="state.text" :reader="reader" :read-key="key" seekable @seek="seek" />
                <p class="form-text mt-4">{{ t('app.reading.hint') }}</p>
            </div>
        </div>

        <SidePanel :title="t('app.reading.listTitle')">
            <template #actions>
                <button type="button" class="btn-outline theme-primary btn-sm" :title="t('app.reading.newTitle')" @click="newReading">
                    <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('app.reading.newButton') }}
                </button>
            </template>
            <ReadingList :store="store" :active-id="state.reading?._id ?? null" @open="openReading" @removed="onRemoved" />
        </SidePanel>
    </div>
</template>

<style scoped>
.reading-text {
    max-width: 48em;
    line-height: 1.65;
}

.reading-editor {
    height: 100%;
    min-height: 12rem;
    resize: none;
    font-size: inherit;
    line-height: 1.6;
}

.play-button {
    min-width: 6.5rem;
}
</style>
