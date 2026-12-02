<script setup lang="ts">
import { computed, onUnmounted, ref, useTemplateRef } from 'vue';
import type { Id } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { Dictation } from '../../components/dictation.ts';
import { ICONS } from '../../icons.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';

// AI → People → Train my voice (docs/hands-free.md, Training your voice): a sentence at a time, read aloud into the
// microphone as a dictation (so it is kept as a recording, and its words show as it is read); each is checked on the server
// and kept as a clip of your voice, or refused with why (too short, or not like your other clips).

const emit = defineEmits<{ kept: [] }>();

const PROMPTS: TranslationKey[] = [
    'ai.personPrompts.p1',
    'ai.personPrompts.p2',
    'ai.personPrompts.p3',
    'ai.personPrompts.p4',
    'ai.personPrompts.p5',
    'ai.personPrompts.p6',
    'ai.personPrompts.p7',
    'ai.personPrompts.p8'
];

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const at = ref(0);
const heard = ref('');
const checking = ref(false);
/** What the last recording came to, as a sentence; and whether it was kept. */
const outcome = ref<{ text: string; kept: boolean } | null>(null);
const error = ref('');
const keptCount = ref(0);
/** The dictation recording the sentence being read. */
let recording: Id | null = null;

const dictation = new Dictation(
    { open: () => api.dictation.open() },
    {
        ready: (id) => (recording = id),
        text: (text) => (heard.value += text),
        partial: () => undefined,
        ended: (failed) => {
            if (failed) error.value = failed;
            else void check();
        }
    }
);
const state = dictation.state;
const listening = computed(() => state.value !== 'idle');
const done = computed(() => at.value >= PROMPTS.length);

/** Opens it at the first sentence. */
function open(): void {
    at.value = 0;
    keptCount.value = 0;
    reset();
    dialog.value?.showModal();
}

function reset(): void {
    heard.value = '';
    outcome.value = null;
    error.value = '';
    recording = null;
}

function close(): void {
    dictation.cancel();
    dialog.value?.close();
}

/** Record, or Stop (the last words still come, then the recording is checked). */
function toggle(): void {
    if (listening.value) return dictation.stop();
    reset();
    void dictation.start();
}

/** The sentence just read: kept as a clip, or why not. */
async function check(): Promise<void> {
    const id = recording;
    if (id === null) return;
    checking.value = true;
    try {
        const result = await api.person.train({ dictation: id, text: t(PROMPTS[at.value]!), device: dictation.device.value });
        if (result.kept) {
            keptCount.value++;
            const similarity = result.clip.similarity;
            outcome.value = {
                kept: true,
                text: similarity === null ? t('ai.personTrain.keptFirst') : t('ai.personTrain.kept', { similarity: t('ai.personTrain.keptLike', { similarity: similarity.toFixed(2) }) })
            };
            emit('kept');
            at.value++;
            heard.value = '';
        } else if (result.reason === 'tooShort') outcome.value = { kept: false, text: t('ai.personTrain.tooShort', { seconds: result.seconds.toFixed(1) }) };
        else if (result.reason === 'notSame') outcome.value = { kept: false, text: t('ai.personTrain.notSame', { similarity: (result.similarity ?? 0).toFixed(2) }) };
        else outcome.value = { kept: false, text: t('ai.personTrain.noModel') };
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        checking.value = false;
    }
}

function skip(): void {
    at.value++;
    reset();
}

/** After the last sentence: another round, for more clips (another microphone, say). */
function again(): void {
    at.value = 0;
    reset();
}

onUnmounted(() => dictation.cancel());

defineExpose({ open });
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-lg" aria-labelledby="train-voice-title" @cancel="dictation.cancel()">
        <div class="dialog-header">
            <h2 id="train-voice-title" class="dialog-title h5"><i :class="ICONS.person" class="me-2" aria-hidden="true"></i>{{ t('ai.personTrain.title') }}</h2>
            <button type="button" class="btn-close" :aria-label="t('ai.personTrain.close')" @click="close"></button>
        </div>
        <div class="dialog-body d-grid gap-3">
            <p class="fg-2 text-sm mb-0">{{ t('ai.personTrain.hint') }}</p>
            <div v-if="error" class="alert theme-danger mb-0" role="alert">{{ error }}</div>
            <template v-if="!done">
                <div class="text-xs fg-2">{{ t('ai.personTrain.progress', { at: at + 1, count: PROMPTS.length }) }}</div>
                <blockquote class="fs-lg fw-semibold mb-0">“{{ t(PROMPTS[at]!) }}”</blockquote>
                <p class="text-sm mb-0" :class="listening ? '' : 'fg-2'" role="status" aria-live="polite">
                    {{ checking ? t('ai.personTrain.checking') : heard || (listening ? t('ai.personTrain.listening') : '') }}
                </p>
            </template>
            <div v-else class="alert theme-success mb-0" role="status">{{ t('ai.personTrain.done', { count: keptCount }) }}</div>
            <div v-if="outcome" class="alert mb-0" :class="outcome.kept ? 'theme-success' : 'theme-warning'" role="status">{{ outcome.text }}</div>
        </div>
        <div class="dialog-footer">
            <template v-if="!done">
                <button type="button" class="btn-outline theme-secondary me-auto" :disabled="listening || checking" @click="skip">{{ t('ai.personTrain.skip') }}</button>
                <button type="button" :class="listening ? 'btn-solid theme-danger' : 'btn-solid theme-primary'" :disabled="checking || state === 'starting' || state === 'finishing'" @click="toggle">
                    <i class="fa-solid me-1" :class="listening ? 'fa-stop' : 'fa-microphone'" aria-hidden="true"></i>{{ listening ? t('ai.personTrain.stop') : t('ai.personTrain.record') }}
                </button>
            </template>
            <template v-else>
                <button type="button" class="btn-outline theme-secondary me-auto" @click="again">{{ t('ai.personTrain.again') }}</button>
                <button type="button" class="btn-solid theme-primary" @click="close">{{ t('ai.personTrain.close') }}</button>
            </template>
        </div>
    </dialog>
</template>
