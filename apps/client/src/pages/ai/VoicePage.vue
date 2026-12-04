<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import type { EngineListView, VoiceChoiceUpdate, VoiceListView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { disabledEngines, engineOff, modelGroups, speedChoices, speedLabel } from '../assistant/common/conversation.ts';
import { useVoicePlayback } from './common/voice-playback.ts';
import VoiceDialog from './VoiceDialog.vue';

/**
 * AI → Voices (docs/voices.md): the model that speaks and the voice it speaks with, the model that listens (dictation,
 * docs/dictation.md), the voice library as a table (each voice's recording, a sentence said with it, Use, Edit), and a dialog
 * to add, change or delete a voice.
 */
const view = ref<VoiceListView | null>(null);
const engines = ref<EngineListView | null>(null);
const error = ref('');
const notice = ref('');

const ttsGroups = computed(() => (engines.value ? modelGroups(engines.value, 'tts') : []));
const listed = computed(() => ttsGroups.value.some((group) => group.models.some((model) => model.ref === view.value?.model)));
const sttGroups = computed(() => (engines.value ? modelGroups(engines.value, 'stt') : []));
const sttListed = computed(() => sttGroups.value.some((group) => group.models.some((model) => model.ref === view.value?.stt)));
/** The engines turned off: a model chosen on one is kept, and marked. */
const offEngines = computed(() => (engines.value ? disabledEngines(engines.value) : []));

/** A model in a picker's first options: marked when its engine is turned off. */
function refLabel(ref: string): string {
    return engineOff(ref, offEngines.value) ? t('ai.voice.modelDisabled', { name: ref }) : ref;
}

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

// Listening: a voice's recording, or a sentence said with it.
const { busy, error: playError, listen, tryVoice } = useVoicePlayback();

// Adding, changing and deleting a voice: the dialog.
const voiceDialog = useTemplateRef<InstanceType<typeof VoiceDialog>>('voiceDialog');

async function saved(message: string): Promise<void> {
    notice.value = message;
    await load();
}

async function deleted(): Promise<void> {
    notice.value = '';
    await load();
}
</script>

<template>
    <PageHeader :title="t('menu.item.voice')" :icon="ICONS.voice" />

    <div v-if="error || playError" class="alert theme-danger" role="alert">{{ error || playError }}</div>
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
                        <option value="">{{ view.defaultModel ? t('ai.voice.modelDefault', { name: refLabel(view.defaultModel) }) : t('ai.voice.modelNoDefault') }}</option>
                        <option v-if="view.model && !listed" :value="view.model">{{ refLabel(view.model) }}</option>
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
                        <option value="">{{ view.sttDefault ? t('ai.voice.modelDefault', { name: refLabel(view.sttDefault) }) : t('ai.voice.sttNoDefault') }}</option>
                        <option v-if="view.stt && !sttListed" :value="view.stt">{{ refLabel(view.stt) }}</option>
                        <optgroup v-for="group in sttGroups" :key="group.engine" :label="group.name">
                            <option v-for="model in group.models" :key="model.ref" :value="model.ref">{{ model.name }}</option>
                        </optgroup>
                    </select>
                    <div class="form-text text-xs">{{ t('ai.voice.sttHint') }}</div>
                </div>
            </div>
        </section>

        <section class="card mb-3" aria-labelledby="voice-library">
            <div class="card-header flex-row align-items-center justify-content-between gap-2">
                <h2 id="voice-library" class="text-md fw-semibold mb-0">{{ t('ai.voice.library') }}</h2>
                <button type="button" class="btn-solid theme-primary btn-sm" @click="voiceDialog?.open()"><i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('ai.voice.add') }}</button>
            </div>
            <div class="card-body">
                <div v-if="notice" class="alert theme-success" role="status">{{ notice }}</div>
                <p class="fg-2 text-sm">
                    {{ t('ai.voice.folder') }}: <span class="font-monospace text-break">{{ view.dir }}</span>. {{ t('ai.voice.folderHint') }}
                </p>
                <p v-if="view.voices.length === 0" class="fg-2 mb-0">{{ t('ai.voice.noVoices') }}</p>
                <div v-else class="table-responsive">
                    <table class="table table-sm table-hover align-middle mb-0">
                        <thead>
                            <tr>
                                <th scope="col">{{ t('ai.voice.name') }}</th>
                                <th scope="col" class="text-nowrap">{{ t('ai.voice.length') }}</th>
                                <th scope="col" class="text-end">{{ t('ai.voice.actions') }}</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="voice in view.voices" :key="voice.name">
                                <td class="text-nowrap">
                                    <span class="fw-semibold">{{ voice.name }}</span>
                                    <span v-if="view.voice === voice.name" class="badge theme-success ms-2">{{ t('ai.voice.inUse') }}</span>
                                </td>
                                <td class="text-nowrap fg-2 text-sm">{{ t('ai.voice.seconds', { seconds: voice.seconds }) }}</td>
                                <td class="text-end text-nowrap">
                                    <div class="d-inline-flex gap-2">
                                        <button type="button" class="btn-outline theme-secondary btn-sm" :title="t('ai.voice.listenTitle')" :disabled="busy !== null" @click="listen(voice.name)">
                                            <i class="fa-solid fa-file-audio me-1" :class="{ 'fa-fade': busy === `listen:${voice.name}` }" aria-hidden="true"></i>{{ t('ai.voice.listen') }}
                                        </button>
                                        <button type="button" class="btn-outline theme-secondary btn-sm" :title="t('ai.voice.tryTitle')" :disabled="busy !== null" @click="tryVoice(voice.name)">
                                            <i class="fa-solid fa-play me-1" :class="{ 'fa-fade': busy === `try:${voice.name}` }" aria-hidden="true"></i>{{ t('ai.voice.try') }}
                                        </button>
                                        <button
                                            type="button"
                                            class="btn-outline theme-primary btn-sm"
                                            :title="t('ai.voice.useTitle')"
                                            :disabled="view.voice === voice.name"
                                            @click="choose({ voice: voice.name })"
                                        >
                                            {{ t('ai.voice.use') }}
                                        </button>
                                        <button type="button" class="btn-outline theme-secondary btn-sm" :title="t('ai.voice.editTitle')" @click="voiceDialog?.open(voice)">
                                            <i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('ai.voice.editButton') }}
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>
        </section>

        <VoiceDialog ref="voiceDialog" @saved="saved" @deleted="deleted" />
    </template>
</template>
