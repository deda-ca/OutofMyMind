<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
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
import ContextMeter from './ContextMeter.vue';
import { ReadAloud, type ReadKey } from '../../components/read-aloud.ts';
import { SpeechPlayer } from '../../components/speech-player.ts';
import { errorMessage } from '../../api/errors.ts';
import { STATUS_LABELS } from '../ai/common/engine.ts';
import { createConversationStore, speedChoices, speedLabel, type ModelGroup } from './common/conversation.ts';
import { contextUse, conversationLabel, modelName } from './common/conversation-format.ts';

/**
 * Assistant → Conversations (docs/conversations.md): the open conversation and the message box, with the model picker
 * and how full its context is under it, and the list in the right-hand panel. `/assistant/conversation` is a new
 * conversation, saved with its first message; `/assistant/conversation/:id` opens one.
 */
const route = useRoute();
const router = useRouter();
// Spoken replies play here, sentence by sentence, as they arrive, with the sentence and word being said highlighted
// (docs/read-aloud.md). The reply being written is "live" to the reader until it is saved with its id.
const LIVE: ReadKey = 'live';
const reader = new ReadAloud({
    player: new SpeechPlayer(),
    speak: (text, signal) => api.voice.speak(text, undefined, signal),
    onError: (error) => (state.speechError = errorMessage(error))
});
onUnmounted(() => reader.close());
/** Something is being read, or about to be: Stop shows. */
const reading = computed(() => reader.key.value !== null);
const store = createConversationStore(api.conversation, api.engine, api.agent, { audio: (audio) => reader.feed(audio), replied: (message) => reader.rekey(LIVE, message._id) }, api.voice);
const state = store.state;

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
    if (reader.key.value === id) return stopReading();
    store.stopReplay();
    const feed = reader.follow(id);
    await store.replay(id);
    feed.end();
}

/** A double click on a word of a reply: read it from there. A reply still being written goes on, unspoken. */
function readFrom(key: ReadKey, word: number): void {
    store.stopReplay();
    state.speechError = '';
    void reader.readFrom(key, word);
}

/** Retry: the reply asked for again, spoken as it comes, like a sent message's. */
async function retry(): Promise<void> {
    const feed = startReply();
    await store.retry();
    feed?.end();
}

/** A reply is asked for (a click or a key): it is followed if it will be spoken; anything being said stops. */
function startReply(): { end(): void } | null {
    store.stopReplay();
    if (state.speak && state.voiceTts) return reader.follow(LIVE);
    reader.stop();
    return null;
}

/** Nothing is said any more: the reply being said again, and the sound. */
function stopReading(): void {
    store.stopReplay();
    reader.stop();
}

// The speech pickers: the voice, and the model that speaks (which engine does the talking).
const ttsListed = computed(() => state.ttsModels.some((group) => group.models.some((model) => model.ref === state.ttsChoice)));
const ttsCount = computed(() => state.ttsModels.reduce((count, group) => count + group.models.length, 0));

function chooseVoice(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void store.chooseVoice(value === '' ? null : value);
}

function chooseSpeed(event: Event): void {
    void store.chooseSpeed(Number((event.target as HTMLSelectElement).value));
}

function chooseTts(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void store.chooseTts(value === '' ? null : value);
}

const routeId = computed<Id | null>(() => (typeof route.params.id === 'string' && route.params.id ? Number(route.params.id) : null));
watch(
    routeId,
    (id) => {
        stopReading();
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
    void store.loadVoices();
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
    // Send is a click or a key: the moment the browser allows sound to start. A reply still being said stops.
    const feed = startReply();
    await nextTick(fit);
    // A new conversation is in the URL as soon as it is saved, while its reply is written.
    const result = await store.send(text, { onCreated: (id) => void router.replace({ name: 'assistant-conversation', params: { id } }) });
    feed?.end();
    // Not saved: the text goes back in the box, so nothing is lost.
    if (!result.sent && !draft.value) draft.value = text;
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

        <ConversationTranscript :store="store" :reader="reader" :live-key="LIVE" @play="play" @read="readFrom" @retry="retry" />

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
                <button
                    v-if="state.sending || reading"
                    type="button"
                    class="btn-outline theme-danger"
                    :disabled="state.sending && (!state.conversation || state.stopping)"
                    :title="t('assistant.conversation.stopTitle')"
                    @click="stopAll"
                >
                    <i class="fa-solid fa-stop me-1" aria-hidden="true"></i>{{ t('assistant.conversation.stop') }}
                </button>
                <button v-else type="submit" class="btn-solid theme-primary" :disabled="!draft.trim()">
                    <i class="fa-solid fa-paper-plane me-1" aria-hidden="true"></i>{{ t('assistant.conversation.send') }}
                </button>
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
                <span class="form-text text-xs my-0 flex-grow-1">{{ t('assistant.conversation.hint') }}</span>
                <span v-if="state.speechError" class="text-xs fg-warning" role="status"><i class="fa-solid fa-volume-xmark me-1" aria-hidden="true"></i>{{ state.speechError }}</span>
                <button
                    v-if="state.voiceTts"
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :aria-pressed="state.speak"
                    :title="state.speak ? t('assistant.conversation.speakOn') : t('assistant.conversation.speakOff')"
                    :aria-label="t('assistant.conversation.speakLabel')"
                    @click="toggleSpeak"
                >
                    <i class="fa-solid" :class="state.speak ? 'fa-volume-high' : 'fa-volume-xmark fg-2'" aria-hidden="true"></i>
                </button>
                <template v-if="state.speak && (state.voiceTts || ttsCount > 0)">
                    <template v-if="state.voices.length > 0">
                        <label for="conversation-voice" class="visually-hidden">{{ t('assistant.conversation.voiceLabel') }}</label>
                        <select
                            id="conversation-voice"
                            class="form-control form-control-sm voice-picker"
                            :value="state.voice ?? ''"
                            :title="t('assistant.conversation.voiceTitle')"
                            @change="chooseVoice"
                        >
                            <option value="">{{ t('assistant.conversation.voiceEngine') }}</option>
                            <option v-for="voice in state.voices" :key="voice.name" :value="voice.name">{{ voice.name }}</option>
                        </select>
                    </template>
                    <label for="conversation-speed" class="visually-hidden">{{ t('assistant.conversation.speedLabel') }}</label>
                    <select id="conversation-speed" class="form-control form-control-sm voice-picker" :value="state.speed" :title="t('assistant.conversation.speedTitle')" @change="chooseSpeed">
                        <option v-for="speed in speedChoices(state.speed)" :key="speed" :value="speed">{{ speedLabel(speed) }}</option>
                    </select>
                    <template v-if="ttsCount > 1 || (state.ttsChoice && !ttsListed)">
                        <label for="conversation-tts" class="visually-hidden">{{ t('assistant.conversation.ttsLabel') }}</label>
                        <select
                            id="conversation-tts"
                            class="form-control form-control-sm voice-picker"
                            :value="state.ttsChoice ?? ''"
                            :title="t('assistant.conversation.ttsTitle')"
                            @change="chooseTts"
                        >
                            <option value="">{{ t('assistant.conversation.ttsDefault', { name: state.ttsDefault ?? '' }) }}</option>
                            <option v-if="state.ttsChoice && !ttsListed" :value="state.ttsChoice">{{ state.ttsChoice }}</option>
                            <optgroup v-for="group in state.ttsModels" :key="group.engine" :label="groupLabel(group)">
                                <option v-for="model in group.models" :key="model.ref" :value="model.ref">{{ model.name }}</option>
                            </optgroup>
                        </select>
                    </template>
                </template>
                <ContextMeter v-if="context" :use="context" />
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
}

.model-picker,
.agent-picker,
.voice-picker {
    width: auto;
    max-width: min(22rem, 100%);
}
</style>
