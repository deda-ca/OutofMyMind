<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import type { Id, PeopleView, VoiceClip } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { useSpeech } from '../../speech.ts';
import TrainVoiceDialog from './TrainVoiceDialog.vue';

/**
 * AI → People (docs/hands-free.md, Who is speaking): your voice, trained from sentences read aloud, as a table of clips
 * (play, remove, restore: nothing is deleted); and Jarvis's own voice, learned from its speech model. Other people come in
 * the next step.
 */
const view = ref<PeopleView | null>(null);
const error = ref('');
const { voice } = useSpeech();
const canListen = computed(() => voice.listener() !== null);
const active = computed(() => view.value?.clips.filter((clip) => !clip.deletedAt) ?? []);

async function load(): Promise<void> {
    try {
        view.value = await api.person.view();
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}
onMounted(() => {
    void load();
    void voice.load();
});

const trainDialog = useTemplateRef<InstanceType<typeof TrainVoiceDialog>>('trainDialog');

// Playing a clip: one at a time.
const playing = ref<Id | null>(null);
let audio: HTMLAudioElement | null = null;
let url: string | null = null;

function stopPlaying(): void {
    audio?.pause();
    audio = null;
    if (url) URL.revokeObjectURL(url);
    url = null;
    playing.value = null;
}

async function play(clip: VoiceClip): Promise<void> {
    const was = playing.value;
    stopPlaying();
    if (was === clip._id) return;
    try {
        url = URL.createObjectURL(new Blob([await api.person.audio(clip._id)], { type: 'audio/wav' }));
        audio = new Audio(url);
        playing.value = clip._id;
        audio.onended = stopPlaying;
        await audio.play();
    } catch (caught) {
        stopPlaying();
        error.value = errorMessage(caught);
    }
}
onUnmounted(stopPlaying);

async function setRemoved(clip: VoiceClip, removed: boolean): Promise<void> {
    try {
        if (removed) await api.person.remove(clip._id);
        else await api.person.restore(clip._id);
    } catch (caught) {
        error.value = errorMessage(caught);
    }
    await load();
}

const added = (clip: VoiceClip) => new Date(clip.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
</script>

<template>
    <PageHeader :title="t('menu.item.person')" :icon="ICONS.person" />

    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <p v-if="!view && !error" class="fg-2">{{ t('ai.person.loading') }}</p>

    <template v-if="view">
        <div v-if="!view.enabled" class="alert theme-warning" role="alert">{{ t('ai.person.disabled', { file: view.modelFile }) }}</div>

        <section class="card mb-3" aria-labelledby="person-you">
            <div class="card-header flex-row align-items-center justify-content-between gap-2">
                <h2 id="person-you" class="text-md fw-semibold mb-0">{{ t('ai.person.you') }}</h2>
                <button type="button" class="btn-solid theme-primary btn-sm" :disabled="!view.enabled || !canListen" :title="canListen ? '' : t('ai.personTrain.noMic')" @click="trainDialog?.open()">
                    <i class="fa-solid fa-microphone me-1" aria-hidden="true"></i>{{ active.length ? t('ai.person.trainMore') : t('ai.person.train') }}
                </button>
            </div>
            <div class="card-body">
                <p class="fg-2 text-sm">{{ t('ai.person.youHint') }}</p>
                <p class="text-sm fw-semibold">
                    {{ active.length ? t('ai.person.trained', { count: active.length, threshold: view.threshold.toFixed(2) }) : t('ai.person.untrained') }}
                </p>
                <div v-if="view.clips.length" class="table-responsive">
                    <table class="table table-sm table-hover align-middle mb-0">
                        <thead>
                            <tr>
                                <th scope="col">{{ t('ai.person.sentence') }}</th>
                                <th scope="col">{{ t('ai.person.device') }}</th>
                                <th scope="col" class="text-nowrap">{{ t('ai.person.length') }}</th>
                                <th scope="col" class="text-nowrap">{{ t('ai.person.match') }}</th>
                                <th scope="col" class="text-nowrap">{{ t('ai.person.added') }}</th>
                                <th scope="col" class="text-end">{{ t('ai.person.actions') }}</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="clip in view.clips" :key="clip._id" :class="{ 'opacity-50': clip.deletedAt }">
                                <td class="text-sm" :class="{ 'text-decoration-line-through': clip.deletedAt }">{{ clip.text }}</td>
                                <td class="text-sm fg-2">{{ clip.device ?? t('ai.person.unknownDevice') }}</td>
                                <td class="text-sm fg-2 text-nowrap">{{ t('ai.person.seconds', { seconds: clip.seconds }) }}</td>
                                <td class="text-sm fg-2 text-nowrap">{{ clip.similarity === null ? t('ai.person.first') : clip.similarity.toFixed(2) }}</td>
                                <td class="text-sm fg-2 text-nowrap">{{ added(clip) }}</td>
                                <td class="text-end text-nowrap">
                                    <div class="d-inline-flex gap-2">
                                        <button type="button" class="btn-outline theme-secondary btn-sm" @click="play(clip)">
                                            <i class="fa-solid me-1" :class="playing === clip._id ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>{{ t('ai.person.play') }}
                                        </button>
                                        <button v-if="!clip.deletedAt" type="button" class="btn-outline theme-secondary btn-sm" @click="setRemoved(clip, true)">
                                            <i class="fa-solid fa-xmark me-1" aria-hidden="true"></i>{{ t('ai.person.remove') }}
                                        </button>
                                        <button v-else type="button" class="btn-outline theme-primary btn-sm" @click="setRemoved(clip, false)">
                                            <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('ai.person.restore') }}
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                    <p v-if="view.clips.some((clip) => clip.deletedAt)" class="form-text text-xs mb-0 mt-2">{{ t('ai.person.removedHint') }}</p>
                </div>
            </div>
        </section>

        <section class="card mb-3" aria-labelledby="person-jarvis">
            <div class="card-header">
                <h2 id="person-jarvis" class="text-md fw-semibold mb-0">{{ t('ai.person.jarvis') }}</h2>
            </div>
            <div class="card-body">
                <p class="text-sm mb-0">
                    {{
                        view.jarvis
                            ? t('ai.person.jarvisHint', { model: view.jarvis.model ?? t('ai.person.defaultName'), voice: view.jarvis.voice ?? t('ai.person.defaultName') })
                            : t('ai.person.jarvisUnknown')
                    }}
                </p>
            </div>
        </section>

        <TrainVoiceDialog ref="trainDialog" @kept="load" />
    </template>
</template>
