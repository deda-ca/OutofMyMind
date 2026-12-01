<script lang="ts">
import type { Id } from '@jarvis/api';
import { api } from '../../api/index.ts';
import type { ReadKey } from '../../components/read-aloud.ts';
import { useSpeech } from '../../speech.ts';
import { createConversationStore, messageKey } from './common/conversation.ts';

// Spoken replies play sentence by sentence as they arrive, with the sentence and word being said highlighted
// (docs/read-aloud.md), by the app's reader (`speech.ts`). The reply being written is "live" to the reader until it is
// saved with its id. Jarvis talks back wherever you are: the store is one for the app, not one per visit, so a reply
// goes on being written, and said, while another page is open, and coming back shows it still being written.
const LIVE: ReadKey = messageKey('live');
const speech = useSpeech();
const store = createConversationStore(
    api.conversation,
    api.engine,
    api.agent,
    { audio: (audio) => speech.reader.feed(audio), replied: (message) => speech.reader.rekey(LIVE, messageKey(message._id)) },
    speech.voice
);

/** The conversation whose message is being read: opening another stops it; leaving the page doesn't. */
let readingIn: Id | null = null;
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Attachment } from '@jarvis/api';
import PageHeader from '../../components/PageHeader.vue';
import SidePanel from '../../components/SidePanel.vue';
import { closeNarrowPanel } from '../../components/side-panel.ts';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import ConversationList from './ConversationList.vue';
import ConversationTranscript from './ConversationTranscript.vue';
import ContextMeter from './ContextMeter.vue';
import type { ReadSource } from '../../components/read-aloud.ts';
import { errorMessage } from '../../api/errors.ts';
import { STATUS_LABELS } from '../ai/common/engine.ts';
import type { ModelGroup, ShownMessage } from './common/conversation.ts';
import VoiceButton from '../ai/VoiceButton.vue';
import ListenButton from '../ai/ListenButton.vue';
import { ttsCount } from '../ai/common/voice-settings.ts';
import { contextUse, conversationLabel, modelName } from './common/conversation-format.ts';
import { EFFORTS, TEMPERATURE_STEPS, effortKey, formatTemperature, isEffort } from './common/tuning.ts';
import { createDraftFiles } from './common/draft-files.ts';
import { createImageCache } from './common/attachment-images.ts';
import AttachmentChip from './AttachmentChip.vue';
import { Dictation } from '../../components/dictation.ts';
import { addText, caret, edited, moveCursor, setPartial, startDictation, type DictationText } from './common/dictation-text.ts';
import { plainSpokenWords } from '../../components/spoken-words.ts';

/**
 * Assistant → Conversations (docs/conversations.md): the open conversation and the message box, with the model picker
 * and how full its context is under it, and the list in the right-hand panel. `/assistant/conversation` is a new
 * conversation, saved with its first message; `/assistant/conversation/:id` opens one.
 */
const route = useRoute();
const router = useRouter();
const { reader, voice } = speech;
const state = store.state;
/** A message of this screen is being read (not a text of another app). */
const ours = (key: ReadKey | null): boolean => typeof key === 'string' && key.startsWith('message:');
/** A message is being read, or about to be: Stop shows. */
const reading = computed(() => ours(reader.key.value));
/** There is a speech model: replies can be spoken. */
const canSpeak = computed(() => voice.speaker() !== null);
/** There is a speech-to-text model: the microphone shows (docs/dictation.md). */
const canListen = computed(() => voice.listener() !== null);
/** The listening model's button: when a model can listen, or one is chosen. */
const showSttPicker = computed(() => ttsCount(voice.state.sttModels) > 0 || voice.listener() !== null);

/** The voice button: when something speaks or listens. */
const showVoiceButton = computed(() => (state.speak && (canSpeak.value || ttsCount(voice.state.ttsModels) > 0)) || canListen.value || ttsCount(voice.state.sttModels) > 0);
/** A message of the open conversation, as the reader takes it: named and linked by its conversation. */
function source(key: ReadKey): ReadSource {
    const conversation = state.conversation;
    readingIn = conversation?._id ?? null;
    return {
        key,
        title: title.value,
        route: conversation ? { name: 'assistant-conversation', params: { id: conversation._id } } : { name: 'assistant-conversation' },
        error: (error) => (state.speechError = errorMessage(error))
    };
}

// The speaker button: replies are spoken, or not. Remembered in this browser.
const SPEAK_KEY = 'jarvis.speak';
try {
    state.speak = localStorage.getItem(SPEAK_KEY) !== 'off';
} catch {
    // Storage refused (private browsing): spoken, as by default.
}

function toggleSpeak(): void {
    state.speak = !state.speak;
    if (!state.speak) stopReading();
    try {
        localStorage.setItem(SPEAK_KEY, state.speak ? 'on' : 'off');
    } catch {
        // The choice still applies on this page.
    }
}

/** Stop: the reply being written, and what is being said. */
function stopAll(): void {
    stopReading();
    if (state.sending) void store.stop();
}

/** A reply said again (its play button), or stopped when it is the one being said. A click: sound may start. */
async function play(id: Id): Promise<void> {
    if (reader.key.value === messageKey(id)) return stopReading();
    store.stopReplay();
    const feed = reader.follow(source(messageKey(id)));
    await store.replay(id);
    feed.end();
}

/** A double click on a word of a reply: read it from there. A reply still being written goes on, unspoken. */
function readFrom(key: ReadKey, word: number): void {
    store.stopReplay();
    state.speechError = '';
    void reader.readFrom(source(key), word);
}

/** Retry (or Go on, from a stopped reply): the reply asked for again, spoken as it comes, like a sent message's. */
async function retry(goOn: boolean): Promise<void> {
    const feed = startReply();
    await store.retry(goOn);
    feed?.end();
}

/** A reply is asked for (a click or a key): it is followed if it will be spoken; anything being said stops. */
function startReply(): { end(): void } | null {
    store.stopReplay();
    if (state.speak && canSpeak.value) return reader.follow(source(LIVE));
    if (reading.value) reader.stop();
    return null;
}

/** Nothing of this screen is said any more: the reply being said again, and the sound. Another app's reading goes on. */
function stopReading(): void {
    store.stopReplay();
    if (reading.value) reader.stop();
}

const routeId = computed<Id | null>(() => (typeof route.params.id === 'string' && route.params.id ? Number(route.params.id) : null));
watch(
    routeId,
    (id, before) => {
        // Coming back to the page without an id: the conversation still open (a reply may be on its way) is shown again.
        if (before === undefined && id === null && (state.conversation || state.sending)) {
            if (state.conversation) void router.replace({ name: 'assistant-conversation', params: { id: state.conversation._id } });
            return;
        }
        // Another conversation stops the one being read; coming back to the page (or to the one being read) doesn't.
        if (before !== undefined && id !== readingIn) stopReading();
        void store.open(id);
    },
    { immediate: true }
);

// Coming back to Conversations opens the last one (the one open when the person left), or the newest. Only on arrival:
// "New" afterwards stays a new conversation.
const LAST_KEY = 'jarvis.conversation';
watch(
    () => state.conversation?._id,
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
    if (routeId.value !== null || state.conversation || !state.list.length) return;
    let last: number | null = null;
    try {
        last = Number(localStorage.getItem(LAST_KEY)) || null;
    } catch {
        // No storage: the newest.
    }
    const id = state.list.find((entry) => entry._id === last)?._id ?? state.list[0]!._id;
    void router.replace({ name: 'assistant-conversation', params: { id } });
}

onMounted(() => {
    void openLast();
    void store.loadModels();
    void store.loadAgents();
    void voice.load();
});
// After a reply, the engines' models may have loaded or swapped: read them again.
watch(
    () => state.sending,
    (sending) => !sending && void store.loadModels()
);

// The model picker: the chat models by engine, and the current one even when no engine lists it (its engine is stopped).
const currentModel = computed(() => store.currentModel());
const currentAgent = computed(() => store.currentAgent());
const listed = computed(() => state.models.some((group) => group.models.some((model) => model.ref === currentModel.value)));
const context = computed(() => contextUse(state.messages, currentModel.value));

function groupLabel(group: ModelGroup): string {
    return group.status === 'running' ? group.name : t('assistant.conversation.modelEngineStatus', { name: group.name, status: t(STATUS_LABELS[group.status]) });
}

function chooseAgent(event: Event): void {
    void store.chooseAgent(Number((event.target as HTMLSelectElement).value));
}

function chooseModel(event: Event): void {
    void store.chooseModel((event.target as HTMLSelectElement).value);
}

// Effort and temperature (docs/effort-and-sampling.md): the conversation's own, or '' for the default, which says what it comes to.
const effort = computed(() => store.currentEffort());
const temperature = computed(() => store.currentTemperature());
/** Where a default comes from: the agent's name, or "model". */
function fromLabel(from: 'agent' | 'model' | 'conversation' | null): string {
    return from === 'agent' ? (currentAgent.value?.name ?? '') : t('assistant.tuning.fromModel');
}
const effortDefaultLabel = computed(() =>
    effort.value.from && effort.value.from !== 'conversation' && effort.value.value
        ? t('assistant.tuning.effortFrom', { level: t(effortKey(effort.value.value)), from: fromLabel(effort.value.from) })
        : t('assistant.tuning.effortDefault')
);
const temperatureDefaultLabel = computed(() =>
    temperature.value.from === 'agent' && temperature.value.value !== null
        ? t('assistant.tuning.temperatureFrom', { value: formatTemperature(temperature.value.value), from: fromLabel('agent') })
        : t('assistant.tuning.temperatureDefault')
);
/** The temperatures offered: the steps, and the conversation's own when it is another. */
const temperatureSteps = computed(() => {
    const own = temperature.value.from === 'conversation' ? temperature.value.value : null;
    return own === null || TEMPERATURE_STEPS.includes(own) ? TEMPERATURE_STEPS : [...TEMPERATURE_STEPS, own].sort((a, b) => a - b);
});

function chooseEffort(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void store.chooseEffort(isEffort(value) ? value : null);
}

function chooseTemperature(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void store.chooseTemperature(value === '' ? null : Number(value));
}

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

// The message box: Enter sends, Shift+Enter adds a line; it starts two lines high and grows with its text, up to a
// point. Files dropped on it, pasted into it or chosen with the paperclip go with the message (docs/attachments.md).
const draft = ref('');
const composer = useTemplateRef<HTMLTextAreaElement>('composer');
const files = createDraftFiles(api.attachment);
// The images in the transcript, fetched once each for their thumbnails, and freed when the page closes.
const images = createImageCache((id) => api.attachment.content(id));
onUnmounted(() => images.clear());
const filePicker = useTemplateRef<HTMLInputElement>('filePicker');
/** Something can be sent: text or files, and no file still being added. */
const canSend = computed(() => (draft.value.trim() !== '' || files.state.files.length > 0) && !files.uploading());

/** Files are being dragged over the box: it shows where to drop them. Counted, as entering a child leaves the parent. */
const dragDepth = ref(0);
const dragging = computed(() => dragDepth.value > 0);

/** Only a drag that carries files is taken; dragged text goes to the box as usual. */
function carriesFiles(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes('Files') ?? false;
}

function onDragEnter(event: DragEvent): void {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth.value++;
}

function onDragOver(event: DragEvent): void {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
}

function onDragLeave(event: DragEvent): void {
    if (!carriesFiles(event)) return;
    dragDepth.value = Math.max(0, dragDepth.value - 1);
}

function onDrop(event: DragEvent): void {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth.value = 0;
    void files.add(event.dataTransfer?.files ?? []);
    composer.value?.focus();
}

/** Pasting a file (a screenshot, a copied file) adds it; pasted text is typed in as usual. */
function onPaste(event: ClipboardEvent): void {
    const pasted = event.clipboardData?.files;
    if (!pasted?.length) return;
    event.preventDefault();
    void files.add(pasted);
}

function onPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    void files.add(input.files ?? []);
    // The same file can be chosen again.
    input.value = '';
    composer.value?.focus();
}

/** A file in the transcript, saved to the computer. */
async function saveFile(attachment: Attachment): Promise<void> {
    try {
        const bytes = await api.attachment.content(attachment._id);
        const url = URL.createObjectURL(new Blob([bytes], { type: attachment.type }));
        const link = document.createElement('a');
        link.href = url;
        link.download = attachment.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
        state.error = errorMessage(error);
    }
}

// The microphone (docs/dictation.md): what is said is typed at the cursor as it is said. While it listens the box is
// read-only, but the cursor can move: the sentence being said finishes where it was, the next starts at the cursor.
// Each dictation is kept as a recording, and the message lists them when it is sent.
/** Where the dictated words go; null when not listening. */
let dictated: DictationText | null = null;
/** The recordings of this draft's dictations, sent with it. */
let draftDictations: Id[] = [];
/** Why the microphone stopped, when it wasn't asked to. */
const micError = ref('');
const dictation = new Dictation(
    { open: () => api.dictation.open() },
    {
        ready: (id) => draftDictations.push(id),
        text: (text) => dictated && showDictated(addText(dictated, text)),
        partial: (text) => dictated && showDictated(setPartial(dictated, text)),
        ended: (error) => {
            dictated = null;
            micError.value = error ?? '';
        }
    }
);
const listening = computed(() => dictation.state.value !== 'idle');

/** The buttons on the box's right: the microphone and the play button. With both, the box is three lines high so they have room. */
const endToolCount = computed(() => (canListen.value || listening.value ? 1 : 0) + (canSpeak.value ? 1 : 0));
watch(endToolCount, () => void nextTick(fit));
onUnmounted(() => dictation.cancel());

/** The box with the dictated words, and the cursor after them (or where it was moved to). */
function showDictated(next: DictationText): void {
    dictated = next;
    draft.value = next.text;
    void nextTick(() => {
        fit();
        const at = caret(next);
        composer.value?.setSelectionRange(at, at);
    });
}

/** The message box as it is typed in: while it listens too, what is said next goes at the cursor (`edited`). */
function onInput(): void {
    fit();
    stopDraft();
    const element = composer.value;
    if (!dictated || !element) return;
    dictated = edited(dictated, element.value, element.selectionEnd);
    if (dictated.text === element.value) return;
    // The words not settled yet were taken out.
    const { text, at } = dictated;
    draft.value = text;
    void nextTick(() => composer.value?.setSelectionRange(at, at));
}

// Proofreading: the message in the box, read back in Jarvis's voice before it is sent (a click: sound may start). Its own
// key, so it isn't the Stop button's business: the button that started it stops it.
const DRAFT: ReadKey = 'composer:draft';
const readingDraft = computed(() => reader.key.value === DRAFT);

function stopDraft(): void {
    if (readingDraft.value) reader.stop();
}

function proofread(): void {
    if (readingDraft.value) return reader.stop();
    const text = draft.value.trim();
    if (!text || listening.value) return;
    stopReading();
    stopHearing();
    store.stopReplay();
    state.speechError = '';
    reader.attach(DRAFT, plainSpokenWords(text));
    const conversation = state.conversation;
    void reader.readFrom(
        {
            key: DRAFT,
            title: t('assistant.conversation.draftTitle'),
            route: conversation ? { name: 'assistant-conversation', params: { id: conversation._id } } : { name: 'assistant-conversation' },
            error: (error) => (state.speechError = errorMessage(error))
        },
        0
    );
}

/** The microphone button: listens at the cursor, or stops (the last words still come). A click: the microphone may open. */
function toggleMic(): void {
    if (listening.value) return dictation.stop();
    stopDraft();
    micError.value = '';
    const element = composer.value;
    dictated = startDictation(draft.value, element ? element.selectionEnd : draft.value.length);
    element?.focus();
    void dictation.start();
}

// A spoken message's recordings, played one after another; its button again stops them.
/** The message whose recordings are playing. */
const hearing = ref<Id | null>(null);
let heard: HTMLAudioElement | null = null;
let heardUrl = '';
let hearRun = 0;

function stopHearing(): void {
    hearRun++;
    heard?.pause();
    heard = null;
    if (heardUrl) URL.revokeObjectURL(heardUrl);
    heardUrl = '';
    hearing.value = null;
}
onUnmounted(stopHearing);

async function hear(message: ShownMessage): Promise<void> {
    const playing = hearing.value === message._id;
    stopHearing();
    if (playing) return;
    stopReading();
    const run = hearRun;
    hearing.value = message._id;
    try {
        for (const id of message.dictations ?? []) {
            const bytes = await api.dictation.audio(id);
            if (run !== hearRun) return;
            heardUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
            heard = new Audio(heardUrl);
            const audio = heard;
            await new Promise<void>((resolve, reject) => {
                audio.onended = () => resolve();
                audio.onpause = () => resolve();
                audio.onerror = () => reject(new Error('The recording could not be played.'));
                audio.play().catch(reject);
            });
            if (run !== hearRun) return;
            URL.revokeObjectURL(heardUrl);
            heardUrl = '';
        }
    } catch (error) {
        if (run === hearRun) state.error = errorMessage(error);
    }
    if (run === hearRun) stopHearing();
}

/** The cursor moved (a click, an arrow key) while listening. */
function onCursor(): void {
    if (dictated && composer.value) dictated = moveCursor(dictated, composer.value.selectionStart);
}

/** The box's height with its two lines: what the Send button is as high as, however far the box grows. */
const rowsHeight = ref(0);

function fit(): void {
    const element = composer.value;
    if (!element) return;
    element.style.height = 'auto';
    // A textarea of `auto` height is `rows` high whatever its text.
    rowsHeight.value = element.offsetHeight;
    element.style.height = `${element.scrollHeight + 2}px`;
}
onMounted(() => void nextTick(fit));

async function send(): Promise<void> {
    const text = draft.value;
    if (!canSend.value || state.sending) return;
    // What is on screen is sent: words still on their way aren't waited for.
    dictation.cancel();
    stopDraft();
    draft.value = '';
    const attachments = files.take();
    const dictations = draftDictations;
    draftDictations = [];
    // Send is a click or a key: the moment the browser allows sound to start. A reply still being said stops.
    const feed = startReply();
    await nextTick(fit);
    // A new conversation is in the URL as soon as it is saved, while its reply is written.
    // Not when another page is open by then: the reply goes on there.
    const result = await store.send(text, {
        attachments,
        dictations,
        onCreated: (id) => {
            if (route.name === 'assistant-conversation') void router.replace({ name: 'assistant-conversation', params: { id } });
        }
    });
    feed?.end();
    // Not saved: the text and the files go back on the box, so nothing is lost.
    if (!result.sent) {
        if (!draft.value) draft.value = text;
        files.restore(attachments);
        draftDictations = [...dictations, ...draftDictations];
    }
    await nextTick(fit);
    composer.value?.focus();
}

function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void send();
    } else if (event.key === 'Escape' && listening.value) {
        event.preventDefault();
        dictation.stop();
    }
}
</script>

<template>
    <div class="d-flex flex-column flex-grow-1 min-h-0 overflow-hidden">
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

        <ConversationTranscript
            :store="store"
            :reader="reader"
            :live-key="LIVE"
            :can-speak="canSpeak"
            :images="images"
            :hearing="hearing"
            @play="play"
            @read="readFrom"
            @retry="retry"
            @save-file="saveFile"
            @hear="hear"
        />

        <form class="pt-2 border-top" @submit.prevent="send">
            <div v-if="state.error" class="alert theme-danger py-2 mb-2" role="alert">{{ state.error }}</div>
            <div v-if="micError" class="alert theme-warning py-2 mb-2" role="alert"><i class="fa-solid fa-microphone-slash me-1" aria-hidden="true"></i>{{ micError }}</div>
            <div v-if="files.state.errors.length" class="alert theme-warning py-2 mb-2" role="alert">
                <div v-for="(error, index) in files.state.errors" :key="index">{{ error }}</div>
            </div>
            <label for="composer" class="visually-hidden">{{ t('assistant.conversation.messageLabel') }}</label>
            <div class="drop-zone rounded-2" :class="{ 'is-dragging': dragging }" @dragenter="onDragEnter" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
                <ul v-if="files.state.files.length" class="list-unstyled d-flex flex-wrap gap-1 mb-1" :aria-label="t('assistant.attachment.listLabel')">
                    <li v-for="file in files.state.files" :key="file.key" class="min-w-0">
                        <AttachmentChip :name="file.name" :size="file.size" :kind="file.attachment?.kind" :pages="file.attachment?.pages" removable @remove="files.remove(file.key)" />
                    </li>
                </ul>
                <div class="d-flex gap-2 align-items-start">
                    <div class="composer-field flex-grow-1 min-w-0">
                        <textarea
                            id="composer"
                            ref="composer"
                            v-model="draft"
                            class="form-control composer"
                            :class="{ 'with-tools-end': endToolCount > 0, 'is-listening': listening }"
                            :rows="endToolCount === 2 ? 3 : 2"
                            maxlength="32000"
                            :placeholder="listening ? t('assistant.dictation.listening') : t('assistant.conversation.placeholder')"
                            @input="onInput"
                            @keydown="onKeydown"
                            @keyup="onCursor"
                            @pointerup="onCursor"
                            @paste="onPaste"
                        ></textarea>
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm composer-tool at-start"
                            :title="t('assistant.attachment.attachTitle')"
                            :aria-label="t('assistant.attachment.attach')"
                            @click="filePicker?.click()"
                        >
                            <i class="fa-solid fa-paperclip" aria-hidden="true"></i>
                        </button>
                        <button
                            v-if="canListen || listening"
                            type="button"
                            class="btn-icon btn-sm composer-tool at-end"
                            :class="listening ? 'btn-solid theme-danger mic-on' : 'btn-text'"
                            :aria-pressed="listening"
                            :title="listening ? t('assistant.dictation.stopTitle') : t('assistant.dictation.startTitle')"
                            :aria-label="t('assistant.dictation.label')"
                            @click="toggleMic"
                        >
                            <i class="fa-solid" :class="dictation.state.value === 'starting' || dictation.state.value === 'finishing' ? 'fa-spinner fa-spin' : 'fa-microphone'" aria-hidden="true"></i>
                        </button>
                        <button
                            v-if="canSpeak"
                            type="button"
                            class="btn-text btn-icon btn-sm composer-tool at-end low"
                            :class="{ 'fg-primary': readingDraft }"
                            :disabled="!readingDraft && (listening || draft.trim() === '')"
                            :aria-pressed="readingDraft"
                            :title="readingDraft ? t('assistant.dictation.proofreadStop') : listening ? t('assistant.dictation.proofreadListening') : t('assistant.dictation.proofread')"
                            :aria-label="readingDraft ? t('assistant.dictation.proofreadStop') : t('assistant.dictation.proofread')"
                            @click="proofread"
                        >
                            <i class="fa-solid" :class="readingDraft ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>
                        </button>
                    </div>
                    <input ref="filePicker" type="file" multiple class="visually-hidden" tabindex="-1" aria-hidden="true" @change="onPicked" />
                    <button
                        v-if="state.sending || reading"
                        type="button"
                        class="btn-outline theme-danger composer-send"
                        :style="rowsHeight ? { height: `${rowsHeight}px` } : undefined"
                        :disabled="state.sending && (!state.conversation || state.stopping)"
                        :title="t('assistant.conversation.stopTitle')"
                        @click="stopAll"
                    >
                        <i class="fa-solid fa-stop me-1" aria-hidden="true"></i>{{ t('assistant.conversation.stop') }}
                    </button>
                    <button
                        v-else
                        type="submit"
                        class="btn-solid theme-primary composer-send"
                        :style="rowsHeight ? { height: `${rowsHeight}px` } : undefined"
                        :disabled="!canSend"
                        :title="files.uploading() ? t('assistant.attachment.waiting') : undefined"
                    >
                        <i class="fa-solid fa-paper-plane me-1" aria-hidden="true"></i>{{ t('assistant.conversation.send') }}
                    </button>
                </div>
                <div v-if="dragging" class="drop-hint rounded-2 d-flex align-items-center justify-content-center fg-emphasis-primary" aria-hidden="true">
                    <i class="fa-solid fa-file-circle-plus me-2"></i>{{ t('assistant.attachment.dropHere') }}
                </div>
            </div>
            <div class="d-flex flex-wrap align-items-center gap-2 mt-1">
                <template v-if="state.agents.length > 0">
                    <label for="conversation-agent" class="visually-hidden">{{ t('assistant.conversation.agentLabel') }}</label>
                    <select
                        id="conversation-agent"
                        class="form-control form-control-sm agent-picker"
                        :value="currentAgent?._id ?? ''"
                        :disabled="state.sending"
                        :title="currentAgent?.description || t('assistant.conversation.agentTitle')"
                        @change="chooseAgent"
                    >
                        <option v-for="agent in state.agents" :key="agent._id" :value="agent._id">{{ agent.icon ? `${agent.icon} ${agent.name}` : agent.name }}</option>
                    </select>
                </template>
                <label for="conversation-model" class="visually-hidden">{{ t('assistant.conversation.modelLabel') }}</label>
                <select
                    id="conversation-model"
                    class="form-control form-control-sm model-picker"
                    :value="currentModel ?? ''"
                    :disabled="state.sending"
                    :title="state.modelsError || t('assistant.conversation.modelTitle')"
                    @change="chooseModel"
                >
                    <option v-if="!currentModel" value="" disabled>{{ t('assistant.conversation.modelNone') }}</option>
                    <option v-else-if="!listed" :value="currentModel">{{ t('assistant.conversation.modelUnlisted', { name: modelName(currentModel) }) }}</option>
                    <optgroup v-for="group in state.models" :key="group.engine" :label="groupLabel(group)">
                        <option v-for="model in group.models" :key="model.ref" :value="model.ref">
                            {{ model.state === 'loaded' ? t('assistant.conversation.modelLoaded', { name: model.name }) : model.name }}
                        </option>
                    </optgroup>
                </select>
                <label for="conversation-effort" class="visually-hidden">{{ t('assistant.tuning.effortLabel') }}</label>
                <select
                    id="conversation-effort"
                    class="form-control form-control-sm tuning-picker"
                    :value="effort.from === 'conversation' ? (effort.value ?? '') : ''"
                    :disabled="state.sending"
                    :title="t('assistant.tuning.effortTitle')"
                    @change="chooseEffort"
                >
                    <option value="">{{ effortDefaultLabel }}</option>
                    <option v-for="level in EFFORTS" :key="level" :value="level">{{ t('assistant.tuning.effortOption', { level: t(effortKey(level)) }) }}</option>
                </select>
                <label for="conversation-temperature" class="visually-hidden">{{ t('assistant.tuning.temperatureLabel') }}</label>
                <select
                    id="conversation-temperature"
                    class="form-control form-control-sm tuning-picker"
                    :value="temperature.from === 'conversation' && temperature.value !== null ? String(temperature.value) : ''"
                    :disabled="state.sending"
                    :title="t('assistant.tuning.temperatureTitle')"
                    @change="chooseTemperature"
                >
                    <option value="">{{ temperatureDefaultLabel }}</option>
                    <option v-for="step in temperatureSteps" :key="step" :value="String(step)">{{ t('assistant.tuning.temperatureOption', { value: formatTemperature(step) }) }}</option>
                </select>
                <span class="form-text text-xs my-0 flex-grow-1">{{ t('assistant.conversation.hint') }}</span>
                <span v-if="state.speechError" class="text-xs fg-warning" role="status"><i class="fa-solid fa-volume-xmark me-1" aria-hidden="true"></i>{{ state.speechError }}</span>
                <button
                    v-if="canSpeak"
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :aria-pressed="state.speak"
                    :title="state.speak ? t('assistant.conversation.speakOn') : t('assistant.conversation.speakOff')"
                    :aria-label="t('assistant.conversation.speakLabel')"
                    @click="toggleSpeak"
                >
                    <i class="fa-solid" :class="state.speak ? 'fa-volume-high' : 'fa-volume-xmark fg-2'" aria-hidden="true"></i>
                </button>
                <ListenButton v-if="showSttPicker" :disabled="listening" />
                <VoiceButton v-if="showVoiceButton" id-prefix="conversation" />
                <ContextMeter v-if="context && state.conversation" :use="context" :conversation-id="state.conversation._id" />
            </div>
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
    scrollbar-width: thin;
    /* Room for the paperclip on the left, and the microphone and the play button on the right. */
    padding-inline-start: 2.5rem;
}

.composer.with-tools-end {
    padding-inline-end: 2.5rem;
}

.composer.is-listening {
    border-color: var(--bs-danger-border);
}

/* The paperclip and the microphone sit inside the box, at its top corners; the play button under the microphone. */
.composer-field {
    position: relative;
}

.composer-tool {
    position: absolute;
    top: 0.375rem;
}

.composer-tool.low {
    top: auto;
    bottom: 0.375rem;
}

.composer-tool.at-start {
    inset-inline-start: 0.375rem;
}

.composer-tool.at-end {
    inset-inline-end: 0.75rem;
}

/* Send (or Stop) is at the top, as high as the box's two lines, and doesn't grow with its text. */
.composer-send {
    flex: none;
    white-space: nowrap;
}

/* Listening: the red microphone breathes. */
.mic-on {
    animation: mic-pulse 1.6s ease-in-out infinite;
}

@keyframes mic-pulse {
    50% {
        box-shadow: 0 0 0 0.2rem color-mix(in oklch, var(--bs-danger-base) 30%, transparent);
    }
}

@media (prefers-reduced-motion: reduce) {
    .mic-on {
        animation: none;
    }
}

.drop-zone {
    position: relative;
}

/* Over the box while files are dragged on it: where they go. */
.drop-hint {
    position: absolute;
    inset: 0;
    border: 2px dashed var(--bs-primary-border);
    background: color-mix(in oklch, var(--bs-primary-bg-subtle) 90%, transparent);
    pointer-events: none;
}

.model-picker,
.agent-picker,
.tuning-picker {
    width: auto;
    max-width: min(22rem, 100%);
}
</style>
