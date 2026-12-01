<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import type { EngineListView, VoiceChoiceUpdate, VoiceListView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { SpeechPlayer } from '../../components/speech-player.ts';
import { modelGroups, speedChoices, speedLabel } from '../assistant/common/conversation.ts';
import { VOICE_AUDIO_MAX, VOICE_NAME, fileToBase64, megabytes } from './common/voice.ts';

/**
 * AI → Voices (docs/voices.md): the model that speaks and the voice it speaks with, the model that listens (dictation,
 * docs/dictation.md), the voice library (each voice's recording, a sentence said with it, Use, Delete), and a form to add
 * one: a WAV and what it says.
 */
const view = ref<VoiceListView | null>(null);
const engines = ref<EngineListView | null>(null);
const error = ref('');
const notice = ref('');
const busy = ref<string | null>(null);

const ttsGroups = computed(() => (engines.value ? modelGroups(engines.value, 'tts') : []));
const listed = computed(() => ttsGroups.value.some((group) => group.models.some((model) => model.ref === view.value?.model)));
const sttGroups = computed(() => (engines.value ? modelGroups(engines.value, 'stt') : []));
const sttListed = computed(() => sttGroups.value.some((group) => group.models.some((model) => model.ref === view.value?.stt)));

async function load(): Promise<void> {
    try {
        [view.value, engines.value] = await Promise.all([api.voice.list(), api.engine.list()]);
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}
onMounted(load);

async function choose(change: VoiceChoiceUpdate): Promise<void> {
    try {
        await api.voice.choose(change);
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
    await load();
}

function chooseModel(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void choose({ model: value === '' ? null : value });
}

function chooseStt(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void choose({ stt: value === '' ? null : value });
}

function chooseSpeed(event: Event): void {
    void choose({ speed: Number((event.target as HTMLSelectElement).value) });
}

function chooseVoice(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void choose({ voice: value === '' ? null : value });
}

// Listening: a voice's recording, or a sentence said with it. One sound at a time.
const player = new SpeechPlayer();
let recording: HTMLAudioElement | null = null;
let recordingUrl = '';

function stopSound(): void {
    player.stop();
    recording?.pause();
    recording = null;
    if (recordingUrl) URL.revokeObjectURL(recordingUrl);
    recordingUrl = '';
}
onUnmounted(() => {
    stopSound();
    player.close();
});

async function listen(name: string): Promise<void> {
    stopSound();
    busy.value = `listen:${name}`;
    try {
        const wav = await api.voice.audio(name);
        recordingUrl = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
        recording = new Audio(recordingUrl);
        await recording.play();
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = null;
    }
}

async function tryVoice(name: string): Promise<void> {
    stopSound();
    // A click: the moment the browser lets sound start.
    player.unlock();
    busy.value = `try:${name}`;
    try {
        const spoken = await api.voice.speak(t('ai.voice.trySentence'), name);
        player.play(spoken);
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = null;
    }
}

async function remove(name: string): Promise<void> {
    if (!window.confirm(t('ai.voice.deleteConfirm', { name }))) return;
    try {
        await api.voice.delete(name);
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
    await load();
}

// Adding a voice.
const name = ref('');
const transcript = ref('');
const file = ref<File | null>(null);
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
const adding = ref(false);
const addError = ref('');

const nameValid = computed(() => VOICE_NAME.test(name.value.trim()));
const fileProblem = computed(() => (file.value && file.value.size > VOICE_AUDIO_MAX ? t('ai.voice.fileTooLarge', { size: megabytes(file.value.size) }) : ''));
const canAdd = computed(() => nameValid.value && transcript.value.trim() !== '' && file.value !== null && !fileProblem.value && !adding.value);

function pickFile(event: Event): void {
    file.value = (event.target as HTMLInputElement).files?.[0] ?? null;
    // The name, from the file's, when none is typed yet.
    if (file.value && !name.value.trim())
        name.value = file.value.name
            .replace(/\.wav$/i, '')
            .replace(/[^A-Za-z0-9 _-]/g, '-')
            .slice(0, 40);
}

async function add(): Promise<void> {
    if (!canAdd.value || !file.value) return;
    adding.value = true;
    addError.value = '';
    notice.value = '';
    try {
        const added = name.value.trim();
        await api.voice.add({ name: added, transcript: transcript.value.trim(), audio: await fileToBase64(file.value) });
        notice.value = t('ai.voice.added', { name: added });
        name.value = '';
        transcript.value = '';
        file.value = null;
        if (fileInput.value) fileInput.value.value = '';
        await load();
    } catch (caught) {
        addError.value = errorMessage(caught);
    } finally {
        adding.value = false;
    }
}
</script>

<template>
    <PageHeader :title="t('menu.item.voice')" :icon="ICONS.voice" />

    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <p v-if="!view && !error" class="fg-2">{{ t('ai.voice.loading') }}</p>

    <template v-if="view">
        <section class="card mb-3" aria-labelledby="voice-speaking">
            <div class="card-header">
                <h2 id="voice-speaking" class="text-md fw-semibold mb-0">{{ t('ai.voice.speaking') }}</h2>
            </div>
            <div class="card-body grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                    <label class="form-label text-sm" for="voice-model">{{ t('ai.voice.model') }}</label>
                    <select id="voice-model" class="form-control" :value="view.model ?? ''" @change="chooseModel">
                        <option value="">{{ view.defaultModel ? t('ai.voice.modelDefault', { name: view.defaultModel }) : t('ai.voice.modelNoDefault') }}</option>
                        <option v-if="view.model && !listed" :value="view.model">{{ view.model }}</option>
                        <optgroup v-for="group in ttsGroups" :key="group.engine" :label="group.name">
                            <option v-for="model in group.models" :key="model.ref" :value="model.ref">{{ model.name }}</option>
                        </optgroup>
                    </select>
                    <div class="form-text text-xs">{{ t('ai.voice.modelHint') }}</div>
                </div>
                <div>
                    <label class="form-label text-sm" for="voice-voice">{{ t('ai.voice.voice') }}</label>
                    <select id="voice-voice" class="form-control" :value="view.voice ?? ''" @change="chooseVoice">
                        <option value="">{{ t('ai.voice.voiceEngine') }}</option>
                        <option v-for="voice in view.voices" :key="voice.name" :value="voice.name">{{ voice.name }}</option>
                    </select>
                    <div class="form-text text-xs">{{ t('ai.voice.voiceHint') }}</div>
                </div>
                <div>
                    <label class="form-label text-sm" for="voice-speed">{{ t('ai.voice.speed') }}</label>
                    <select id="voice-speed" class="form-control" :value="view.speed" @change="chooseSpeed">
                        <option v-for="speed in speedChoices(view.speed)" :key="speed" :value="speed">
                            {{ speed === 1 ? t('ai.voice.speedNormal', { speed: speedLabel(speed) }) : speedLabel(speed) }}
                        </option>
                    </select>
                    <div class="form-text text-xs">{{ t('ai.voice.speedHint') }}</div>
                </div>
            </div>
        </section>

        <section class="card mb-3" aria-labelledby="voice-listening">
            <div class="card-header">
                <h2 id="voice-listening" class="text-md fw-semibold mb-0">{{ t('ai.voice.listening') }}</h2>
            </div>
            <div class="card-body grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                    <label class="form-label text-sm" for="voice-stt">{{ t('ai.voice.stt') }}</label>
                    <select id="voice-stt" class="form-control" :value="view.stt ?? ''" @change="chooseStt">
                        <option value="">{{ view.sttDefault ? t('ai.voice.modelDefault', { name: view.sttDefault }) : t('ai.voice.sttNoDefault') }}</option>
                        <option v-if="view.stt && !sttListed" :value="view.stt">{{ view.stt }}</option>
                        <optgroup v-for="group in sttGroups" :key="group.engine" :label="group.name">
                            <option v-for="model in group.models" :key="model.ref" :value="model.ref">{{ model.name }}</option>
                        </optgroup>
                    </select>
                    <div class="form-text text-xs">{{ t('ai.voice.sttHint') }}</div>
                </div>
            </div>
        </section>

        <section class="card mb-3" aria-labelledby="voice-library">
            <div class="card-header">
                <h2 id="voice-library" class="text-md fw-semibold mb-0">{{ t('ai.voice.library') }}</h2>
            </div>
            <div class="card-body">
                <p class="fg-2 text-sm">
                    {{ t('ai.voice.folder') }}: <span class="font-monospace text-break">{{ view.dir }}</span>. {{ t('ai.voice.folderHint') }}
                </p>
                <p v-if="view.voices.length === 0" class="fg-2 mb-0">{{ t('ai.voice.noVoices') }}</p>
                <ul v-else class="list-group">
                    <li v-for="voice in view.voices" :key="voice.name" class="list-group-item d-flex flex-wrap align-items-center gap-2">
                        <div class="flex-grow-1 min-w-0">
                            <div class="d-flex align-items-center gap-2">
                                <span class="fw-semibold">{{ voice.name }}</span>
                                <span class="text-xs fg-2">{{ t('ai.voice.seconds', { seconds: voice.seconds }) }}</span>
                                <span v-if="view.voice === voice.name" class="badge theme-success">{{ t('ai.voice.inUse') }}</span>
                            </div>
                            <div class="text-sm fg-2 text-truncate" :title="voice.transcript">{{ voice.transcript }}</div>
                        </div>
                        <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('ai.voice.listenTitle')" :disabled="busy !== null" @click="listen(voice.name)">
                            <i class="fa-solid fa-file-audio me-1" :class="{ 'fa-fade': busy === `listen:${voice.name}` }" aria-hidden="true"></i>{{ t('ai.voice.listen') }}
                        </button>
                        <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('ai.voice.tryTitle')" :disabled="busy !== null" @click="tryVoice(voice.name)">
                            <i class="fa-solid fa-play me-1" :class="{ 'fa-fade': busy === `try:${voice.name}` }" aria-hidden="true"></i>{{ t('ai.voice.try') }}
                        </button>
                        <button
                            v-if="view.voice !== voice.name"
                            type="button"
                            class="btn-outline theme-primary btn-sm text-nowrap"
                            :title="t('ai.voice.useTitle')"
                            @click="choose({ voice: voice.name })"
                        >
                            {{ t('ai.voice.use') }}
                        </button>
                        <button type="button" class="btn-text btn-icon btn-sm" :title="t('ai.voice.delete')" :aria-label="t('ai.voice.delete')" @click="remove(voice.name)">
                            <i class="fa-solid fa-trash" aria-hidden="true"></i>
                        </button>
                    </li>
                </ul>
            </div>
        </section>

        <section class="card" aria-labelledby="voice-add">
            <div class="card-header">
                <h2 id="voice-add" class="text-md fw-semibold mb-0">{{ t('ai.voice.add') }}</h2>
            </div>
            <form class="card-body d-grid gap-3" @submit.prevent="add">
                <p class="fg-2 text-sm mb-0">{{ t('ai.voice.addHint') }}</p>
                <div v-if="addError" class="alert theme-danger mb-0" role="alert">{{ addError }}</div>
                <div v-if="notice" class="alert theme-success mb-0" role="status">{{ notice }}</div>
                <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                        <label class="form-label text-sm" for="voice-file">{{ t('ai.voice.file') }}</label>
                        <input id="voice-file" ref="fileInput" type="file" class="form-control" accept=".wav,audio/wav,audio/x-wav" @change="pickFile" />
                        <div v-if="fileProblem" class="form-text text-xs fg-danger">{{ fileProblem }}</div>
                    </div>
                    <div>
                        <label class="form-label text-sm" for="voice-name">{{ t('ai.voice.name') }}</label>
                        <input id="voice-name" v-model="name" type="text" class="form-control" maxlength="40" :placeholder="t('ai.voice.namePlaceholder')" />
                        <div class="form-text text-xs" :class="{ 'fg-danger': name.trim() !== '' && !nameValid }">{{ t('ai.voice.nameRule') }}</div>
                    </div>
                </div>
                <div>
                    <label class="form-label text-sm" for="voice-transcript">{{ t('ai.voice.transcript') }}</label>
                    <textarea id="voice-transcript" v-model="transcript" class="form-control" rows="3" maxlength="2000" :placeholder="t('ai.voice.transcriptPlaceholder')"></textarea>
                </div>
                <div>
                    <button type="submit" class="btn-solid theme-primary" :disabled="!canAdd">
                        <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ adding ? t('ai.voice.adding') : t('ai.voice.add') }}
                    </button>
                </div>
            </form>
        </section>
    </template>
</template>
