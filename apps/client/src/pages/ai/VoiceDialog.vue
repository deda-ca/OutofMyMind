<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import type { VoiceInfo } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { useVoicePlayback } from './common/voice-playback.ts';
import { VOICE_AUDIO_MAX, VOICE_NAME, fileToBase64, megabytes } from './common/voice.ts';

// AI → Voices → a voice (docs/voices.md): one dialog to add a voice, change one (its transcript, and its recording when a
// new file is picked; the name stays, it is the voice's folder) or delete it.

const emit = defineEmits<{ saved: [message: string]; deleted: [name: string] }>();

const { busy, error: playError, stop, listen, tryVoice } = useVoicePlayback();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
/** The voice being changed; null when adding. */
const editing = ref<string | null>(null);
const name = ref('');
const transcript = ref('');
const file = ref<File | null>(null);
const saving = ref(false);
const error = ref('');

const nameValid = computed(() => VOICE_NAME.test(name.value.trim()));
const fileProblem = computed(() => (file.value && file.value.size > VOICE_AUDIO_MAX ? t('ai.voice.fileTooLarge', { size: megabytes(file.value.size) }) : ''));
const canSave = computed(() => {
    if (saving.value || transcript.value.trim() === '' || fileProblem.value) return false;
    return editing.value === null ? nameValid.value && file.value !== null : true;
});

/** Opens the dialog: for a voice to change, or (none) to add one. */
function open(voice?: VoiceInfo): void {
    editing.value = voice?.name ?? null;
    name.value = voice?.name ?? '';
    transcript.value = voice?.transcript ?? '';
    file.value = null;
    if (fileInput.value) fileInput.value.value = '';
    error.value = '';
    stop();
    dialog.value?.showModal();
}

function close(): void {
    stop();
    dialog.value?.close();
}

function pickFile(event: Event): void {
    file.value = (event.target as HTMLInputElement).files?.[0] ?? null;
    // The name, from the file's, when adding and none is typed yet.
    if (editing.value === null && file.value && !name.value.trim())
        name.value = file.value.name
            .replace(/\.wav$/i, '')
            .replace(/[^A-Za-z0-9 _-]/g, '-')
            .slice(0, 40);
}

async function save(): Promise<void> {
    if (!canSave.value) return;
    saving.value = true;
    error.value = '';
    try {
        const audio = file.value ? await fileToBase64(file.value) : undefined;
        if (editing.value === null) {
            const added = name.value.trim();
            await api.voice.add({ name: added, transcript: transcript.value.trim(), audio: audio ?? '' });
            emit('saved', t('ai.voice.added', { name: added }));
        } else {
            await api.voice.update(editing.value, { transcript: transcript.value.trim(), ...(audio === undefined ? {} : { audio }) });
            emit('saved', t('ai.voice.updated', { name: editing.value }));
        }
        close();
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        saving.value = false;
    }
}

async function remove(): Promise<void> {
    const target = editing.value;
    if (target === null || !window.confirm(t('ai.voice.deleteConfirm', { name: target }))) return;
    saving.value = true;
    error.value = '';
    try {
        await api.voice.delete(target);
        emit('deleted', target);
        close();
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        saving.value = false;
    }
}

defineExpose({ open });
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-lg dialog-scrollable" aria-labelledby="voice-dialog-title">
        <form class="d-contents" @submit.prevent="save">
            <div class="dialog-header">
                <h2 id="voice-dialog-title" class="dialog-title h5">
                    <i :class="ICONS.voice" class="me-2" aria-hidden="true"></i>{{ editing === null ? t('ai.voice.add') : t('ai.voice.edit', { name: editing }) }}
                </h2>
                <button type="button" class="btn-close" :aria-label="t('ai.voice.close')" @click="close"></button>
            </div>
            <div class="dialog-body d-grid gap-3">
                <p class="fg-2 text-sm mb-0">{{ editing === null ? t('ai.voice.addHint') : t('ai.voice.editHint') }}</p>
                <div v-if="error || playError" class="alert theme-danger mb-0" role="alert">{{ error || playError }}</div>
                <div>
                    <label class="form-label text-sm" for="voice-name">{{ t('ai.voice.name') }}</label>
                    <input id="voice-name" v-model="name" type="text" class="form-control" maxlength="40" :readonly="editing !== null" :placeholder="t('ai.voice.namePlaceholder')" />
                    <div v-if="editing === null" class="form-text text-xs" :class="{ 'fg-danger': name.trim() !== '' && !nameValid }">{{ t('ai.voice.nameRule') }}</div>
                </div>
                <div>
                    <label class="form-label text-sm" for="voice-file">{{ editing === null ? t('ai.voice.file') : t('ai.voice.fileNew') }}</label>
                    <input id="voice-file" ref="fileInput" type="file" class="form-control" accept=".wav,audio/wav,audio/x-wav" @change="pickFile" />
                    <div v-if="fileProblem" class="form-text text-xs fg-danger">{{ fileProblem }}</div>
                    <div v-if="editing !== null" class="d-flex flex-wrap align-items-center gap-2 mt-2">
                        <span class="text-sm fg-2 me-1">{{ t('ai.voice.current') }}</span>
                        <button type="button" class="btn-outline theme-secondary btn-sm" :title="t('ai.voice.listenTitle')" :disabled="busy !== null" @click="listen(editing)">
                            <i class="fa-solid fa-file-audio me-1" :class="{ 'fa-fade': busy === `listen:${editing}` }" aria-hidden="true"></i>{{ t('ai.voice.listen') }}
                        </button>
                        <button type="button" class="btn-outline theme-secondary btn-sm" :title="t('ai.voice.tryTitle')" :disabled="busy !== null" @click="tryVoice(editing)">
                            <i class="fa-solid fa-play me-1" :class="{ 'fa-fade': busy === `try:${editing}` }" aria-hidden="true"></i>{{ t('ai.voice.try') }}
                        </button>
                    </div>
                </div>
                <div>
                    <label class="form-label text-sm" for="voice-transcript">{{ t('ai.voice.transcript') }}</label>
                    <textarea id="voice-transcript" v-model="transcript" class="form-control" rows="4" maxlength="2000" :placeholder="t('ai.voice.transcriptPlaceholder')"></textarea>
                </div>
            </div>
            <div class="dialog-footer">
                <button v-if="editing !== null" type="button" class="btn-outline theme-danger me-auto" :disabled="saving" @click="remove">
                    <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('ai.voice.delete') }}
                </button>
                <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('ai.voice.cancel') }}</button>
                <button type="submit" class="btn-solid theme-primary" :disabled="!canSave">
                    <i :class="editing === null ? 'fa-solid fa-plus' : 'fa-solid fa-check'" class="me-1" aria-hidden="true"></i>
                    {{ saving ? t('ai.voice.saving') : editing === null ? t('ai.voice.addButton') : t('ai.voice.save') }}
                </button>
            </div>
        </form>
    </dialog>
</template>
