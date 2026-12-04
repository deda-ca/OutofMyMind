<script lang="ts">
import type { Id, ToolCallView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import type { ReadKey } from '../../components/read-aloud.ts';
import { useSpeech } from '../../speech.ts';
import { LIVE, followLastConversation, lastConversation, openConversation as openInStore, rememberConversation, setSpeak, useConversations } from '../../conversations.ts';
import { pageFollows } from '../../last-conversation.ts';
import { messageKey } from './common/conversation.ts';
import { routeScreen } from '../../screen.ts';
import { openedPlace, placeRoute } from '../../screen-place.ts';

// Spoken replies play sentence by sentence as they arrive, with the sentence and word being said highlighted
// (docs/read-aloud.md), by the app's reader (`speech.ts`). Jarvis talks back wherever you are: the store is one for the
// app (`conversations.ts`), shared with the bubble, so a reply goes on being written, and said, while another page is
// open, and coming back shows it still being written.
const speech = useSpeech();
const store = useConversations();

/** The conversation whose message is being read: opening another stops it; leaving the page doesn't. */
let readingIn: Id | null = null;
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, provide, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Attachment } from '@jarvis/api';
import PageHeader from '../../components/PageHeader.vue';
import TextSizeButtons from '../../components/TextSizeButtons.vue';
import { useTextSize, zoomKeyStep } from '../../components/text-size.ts';
import SidePanel from '../../components/SidePanel.vue';
import { closeNarrowPanel } from '../../components/side-panel.ts';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import ConversationList from './ConversationList.vue';
import ConversationTranscript from './ConversationTranscript.vue';
import ContextMeter from './ContextMeter.vue';
import type { ReadSource } from '../../components/read-aloud.ts';
import { errorMessage } from '../../api/errors.ts';
import type { ShownMessage } from './common/conversation.ts';
import VoiceButton from '../ai/VoiceButton.vue';
import HandsFreeButton from '../HandsFreeButton.vue';
import { useHandsFree } from '../../hands-free.ts';
import AgentButton from './AgentButton.vue';
import ModelButton from '../ai/ModelButton.vue';
import MicrophoneButton from './MicrophoneButton.vue';
import { ttsCount } from '../ai/common/voice-settings.ts';
import { contextUse, conversationLabel } from './common/conversation-format.ts';
import { createDraftFiles } from './common/draft-files.ts';
import { createImageCache } from './common/attachment-images.ts';
import AttachmentChip from './AttachmentChip.vue';
import { Dictation } from '../../components/dictation.ts';
import { routeToSpeaker } from '../../components/speakers.ts';
import SpeakerButton from './SpeakerButton.vue';
import { addText, caret, placeCaret, edited, moveCursor, setPartial, startDictation, type DictationText } from './common/dictation-text.ts';
import { plainSpokenWords } from '../../components/spoken-words.ts';
import { MESSAGE_IMAGES } from '../../components/message-images.ts';
import { createMessageImages } from './common/workspace.ts';
import { onWorkspaceEvent } from '../../alerts.ts';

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

// The speaker button: replies are spoken, or not. Remembered in this browser, and the bubble's too.
// Hands-free (docs/hands-free.md): the same switch as the bubble's; while it is on, the hint says what it hears.
const handsFree = useHandsFree();
/** The round button (Stop, or the hands-free switch) shows beside the box. */
const roundShown = computed(() => state.sending || reading.value || canListen.value || handsFree.status.value !== 'off');
const handsFreeHint = computed(() => {
    const status = handsFree.status.value;
    if (status !== 'listening' && status !== 'waiting') return '';
    if (status === 'waiting') return t('ui.handsFree.waiting');
    if (handsFree.hearing.value) return handsFree.hearing.value;
    if (handsFree.speech.value) return t('ui.handsFree.hearing');
    if (handsFree.state.value === 'conversation') return handsFree.nameOnly.value ? t('ui.handsFree.nameOnly') : t('ui.handsFree.conversation');
    return t('ui.handsFree.idle');
});
// When what it hears is wider than its room, the start fades (the CSS keeps the end in sight); measured after each change and when the window resizes.
const hintBox = useTemplateRef<HTMLElement>('hintBox');
const hintOverflows = ref(false);
function measureHint(): void {
    const box = hintBox.value;
    const text = box?.firstElementChild as HTMLElement | null | undefined;
    hintOverflows.value = !!box && !!text && text.offsetWidth > box.clientWidth;
}
watch(handsFreeHint, measureHint, { flush: 'post' });
onMounted(() => window.addEventListener('resize', measureHint));
onUnmounted(() => window.removeEventListener('resize', measureHint));

function toggleSpeak(): void {
    setSpeak(!state.speak);
    if (!state.speak) stopReading();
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
        void openInStore(id);
    },
    { immediate: true }
);

// Coming back to Conversations opens the last one (the one open when the person left, here or in the bubble), or the
// newest. Only on arrival: "New" afterwards stays a new conversation.
async function openLast(): Promise<void> {
    const id = await lastConversation();
    if (routeId.value !== null || state.conversation || id === null) return;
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

// The model, effort and temperature of the next reply, in one button (ModelButton; docs/effort-and-sampling.md).
const currentModel = computed(() => store.currentModel());
const currentAgent = computed(() => store.currentAgent());
const context = computed(() => contextUse(state.messages, currentModel.value));

function chooseAgent(id: Id): void {
    void store.chooseAgent(id);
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
    // New is the last conversation opened, on every screen and device.
    rememberConversation(null);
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
// Workspace images in the messages (`![Soup](recipes/images/soup.jpg)`, docs/workspace.md, In a conversation): fetched once
// each, again when Jarvis changes the file, and freed when the page closes.
const workspaceImages = createMessageImages((at) => api.workspace.image(at));
provide(MESSAGE_IMAGES, workspaceImages);
onUnmounted(workspaceImages.clear);
onUnmounted(onWorkspaceEvent(workspaceImages.forget));
const filePicker = useTemplateRef<HTMLInputElement>('filePicker');

// The last conversation opened changed elsewhere (the bubble on another screen, the phone): this page moves to it only if
// it was showing the previous one and nothing is being typed or written here (docs/conversations.md, The last
// conversation opened), so a conversation is never pulled away mid-message.
const stopFollowing = followLastConversation((previous, next) => {
    const typing = draft.value.trim() !== '' || files.state.files.length > 0;
    if (!pageFollows({ showing: state.conversation?._id ?? null, sending: state.sending, typing }, previous, next)) return;
    void router.push(next === null ? { name: 'assistant-conversation' } : { name: 'assistant-conversation', params: { id: next } });
});
onUnmounted(stopFollowing);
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

onUnmounted(() => dictation.cancel());

/** The box with the dictated words, and the cursor after them (or where it was moved to). */
function showDictated(next: DictationText): void {
    dictated = next;
    draft.value = next.text;
    void nextTick(() => {
        const at = caret(next);
        if (composer.value) placeCaret(composer.value, at);
    });
}

/** The message box as it is typed in: while it listens too, what is said next goes at the cursor (`edited`). */
function onInput(): void {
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
/** What the play button says it does, or why it can't. */
const proofreadTitle = computed(() =>
    readingDraft.value
        ? t('assistant.dictation.proofreadStop')
        : listening.value
          ? t('assistant.dictation.proofreadListening')
          : draft.value.trim() === ''
            ? t('assistant.dictation.proofreadEmpty')
            : t('assistant.dictation.proofread')
);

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
            await routeToSpeaker(audio);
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
    // The screen is this page, so Jarvis can open places from here too (screen__open, docs/bubble.md, Step 3): the page
    // moves when it does; another conversation opens once the reply is done, so the reply isn't cut off.
    const screen = routeScreen(route.name, route.meta.title ? t(route.meta.title) : '');
    let openAfter: ReturnType<typeof placeRoute> | null = null;
    const onTool = (call: ToolCallView): void => {
        const place = openedPlace(call);
        if (!place) return;
        const to = placeRoute(place, state.conversation?._id ?? null);
        if (place.place === 'conversation' && place.id !== state.conversation?._id) openAfter = to;
        else void router.push(to);
    };
    // A new conversation is in the URL as soon as it is saved, while its reply is written.
    // Not when another page is open by then: the reply goes on there.
    const result = await store.send(text, {
        attachments,
        dictations,
        ...(screen ? { screen } : {}),
        onTool,
        onCreated: (id) => {
            if (route.name === 'assistant-conversation') void router.replace({ name: 'assistant-conversation', params: { id } });
        }
    });
    feed?.end();
    if (openAfter) void router.push(openAfter);
    // Not saved: the text and the files go back on the box, so nothing is lost.
    if (!result.sent) {
        if (!draft.value) draft.value = text;
        files.restore(attachments);
        draftDictations = [...dictations, ...draftDictations];
    }
    composer.value?.focus();
}

// The transcript's text size (A− and A+, + and −), remembered in this browser apart from the other pages' (shared with
// Read aloud, To-do and Workspace, its own key).
const { zoom, setZoom } = useTextSize('jarvis.conversation.zoom');

/** + and − change the text size; not while typing (the message box, any box) or with a dialog open. */
function onPageKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest('dialog, input, textarea, select, [contenteditable]')) return;
    const step = zoomKeyStep(event.key);
    if (!step || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    setZoom(step);
}
onMounted(() => window.addEventListener('keydown', onPageKeydown));
onUnmounted(() => window.removeEventListener('keydown', onPageKeydown));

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
            <TextSizeButtons :zoom="zoom" @step="setZoom" />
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
            :zoom="zoom"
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
                <div class="d-flex align-items-end gap-2">
                    <div class="form-control composer-box flex-grow-1 min-w-0" :class="{ 'is-listening': listening }">
                        <textarea
                            id="composer"
                            ref="composer"
                            v-model="draft"
                            class="composer"
                            rows="2"
                            maxlength="32000"
                            :placeholder="listening ? t('assistant.dictation.listening') : t('assistant.conversation.placeholder')"
                            @input="onInput"
                            @keydown="onKeydown"
                            @keyup="onCursor"
                            @pointerup="onCursor"
                            @paste="onPaste"
                        ></textarea>
                        <div class="composer-tools d-flex align-items-center gap-1">
                            <button
                                type="button"
                                class="btn-text btn-icon btn-sm"
                                :title="t('assistant.attachment.attachTitle')"
                                :aria-label="t('assistant.attachment.attach')"
                                @click="filePicker?.click()"
                            >
                                <i class="fa-solid fa-paperclip" aria-hidden="true"></i>
                            </button>
                            <!-- What hands-free hears, from the left of the space beside the paperclip, in a fixed share of its width. -->
                            <div class="flex-grow-1 min-w-0 d-flex justify-content-start ps-3">
                                <span v-if="handsFreeHint" class="form-text text-xs my-0 d-flex align-items-center hands-free-hint" role="status" aria-live="polite"
                                    ><i class="fa-solid fa-ear-listen me-1" aria-hidden="true"></i
                                    ><span ref="hintBox" class="hands-free-hint-text" :class="{ overflows: hintOverflows }"
                                        ><span>{{ handsFreeHint }}</span></span
                                    ></span
                                >
                            </div>
                            <MicrophoneButton
                                v-if="canListen || listening"
                                :listening="listening"
                                :busy="dictation.state.value === 'starting' || dictation.state.value === 'finishing'"
                                @toggle="toggleMic"
                            />
                            <SpeakerButton v-if="canSpeak" :on="state.speak" @toggle="toggleSpeak" />
                            <!-- The tooltip is on a wrapper: a disabled button shows none, and this one is disabled while there is nothing to read or the microphone is on. -->
                            <span v-if="canSpeak" class="d-inline-flex" :title="proofreadTitle">
                                <button
                                    type="button"
                                    class="btn-text btn-icon btn-sm"
                                    :class="{ 'fg-primary': readingDraft }"
                                    :disabled="!readingDraft && (listening || draft.trim() === '')"
                                    :aria-pressed="readingDraft"
                                    :aria-label="readingDraft ? t('assistant.dictation.proofreadStop') : t('assistant.dictation.proofread')"
                                    @click="proofread"
                                >
                                    <i class="fa-solid" :class="readingDraft ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>
                                </button>
                            </span>
                        </div>
                    </div>
                    <input ref="filePicker" type="file" multiple class="visually-hidden" tabindex="-1" aria-hidden="true" @change="onPicked" />
                    <!-- Beside the box, as Send was: Stop while a reply is written or read, otherwise the hands-free switch. Round. Enter sends, so there is no Send. -->
                    <button
                        v-if="state.sending || reading"
                        type="button"
                        class="btn-outline theme-danger composer-round"
                        :disabled="state.sending && (!state.conversation || state.stopping)"
                        :title="t('assistant.conversation.stopTitle')"
                        :aria-label="t('assistant.conversation.stop')"
                        @click="stopAll"
                    >
                        <i class="fa-solid fa-stop" aria-hidden="true"></i>
                    </button>
                    <HandsFreeButton v-else-if="roundShown" round class="composer-round" />
                </div>
                <div v-if="dragging" class="drop-hint rounded-2 d-flex align-items-center justify-content-center fg-emphasis-primary" aria-hidden="true">
                    <i class="fa-solid fa-file-circle-plus me-2"></i>{{ t('assistant.attachment.dropHere') }}
                </div>
            </div>
            <div class="d-flex flex-wrap align-items-center gap-2 mt-1" :class="{ 'under-box': roundShown }">
                <AgentButton v-if="state.agents.length > 0" :agents="state.agents" :agent="currentAgent" :disabled="state.sending" @choose="chooseAgent" />
                <ModelButton
                    id-prefix="conversation"
                    :models="state.models"
                    :disabled-engines="state.disabledEngines"
                    :model="currentModel"
                    :effort="store.currentEffort()"
                    :temperature="store.currentTemperature()"
                    :agent-name="currentAgent?.name"
                    :error="state.modelsError"
                    :disabled="state.sending"
                    @open="store.loadModels()"
                    @model="store.chooseModel"
                    @effort="store.chooseEffort"
                    @temperature="store.chooseTemperature"
                />
                <VoiceButton v-if="showVoiceButton" id-prefix="conversation" placement="top-start" />
                <span v-if="handsFreeHint" class="flex-grow-1"></span>
                <span v-else class="form-text text-xs my-0 flex-grow-1">{{ t('assistant.conversation.hint') }}</span>
                <span v-if="state.speechError" class="text-xs fg-warning" role="status"><i class="fa-solid fa-volume-xmark me-1" aria-hidden="true"></i>{{ state.speechError }}</span>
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
/* The rounded box: the text on top, a row of buttons along the bottom (the paperclip at the start; the microphone, its inputs and the play button at the end). It is a form-control for the border, the radius and the focus ring. */
.composer-box {
    display: flex;
    flex-direction: column;
    padding: 0;
}

.composer-box.is-listening {
    border-color: var(--bs-danger-border);
}

/* Two lines, whatever is written: more scrolls. */
.composer {
    resize: none;
    overflow-y: auto;
    scrollbar-width: thin;
    width: 100%;
    padding: 0.5rem 0.75rem 0.25rem;
    border: 0;
    outline: 0;
    background: transparent;
    color: inherit;
    font: inherit;
}

.composer::placeholder {
    color: var(--bs-control-placeholder-color);
    opacity: 1;
}

.composer-tools {
    flex: none;
    padding: 0.125rem 0.375rem 0.25rem;
}

/* What hands-free hears: one line, left-aligned in the box's tool row at 60% of its width, the newest words at the end; as more is said the older words slide out on the left, fading. */
.hands-free-hint {
    flex: none;
    width: 60%;
    min-width: 0;
}

.hands-free-hint > i {
    flex: none;
}

.hands-free-hint-text {
    display: flex;
    justify-content: flex-end;
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
}

.hands-free-hint-text.overflows {
    mask-image: linear-gradient(to right, transparent, black 1.5rem);
}

/* Short text starts at the left, like normal text; only text wider than the room is pinned to its end. */
.hands-free-hint-text > span {
    flex: none;
    margin-right: auto;
}

/* The row under the box ends where the box does, not under the round button beside it: its width, its side margins (0.75rem each) and the gap (0.5rem). */
.under-box {
    margin-right: 6.5rem;
}

/* The round button beside the box (Stop, or the hands-free switch), centred beside the box. */
.composer-round {
    flex: none;
    align-self: center;
    width: 4.5rem;
    height: 4.5rem;
    /* Room at the sides for the glow and the expanding ring. None above or below: that would make the row taller than the box, and the glow can spill over the page's padding. */
    margin: 0 0.75rem;
    padding: 0;
    font-size: 1.9rem;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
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
</style>
