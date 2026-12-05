<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import type { AudioModel, AudioParam, EngineFileIssue } from '@jarvis/api';
import { ApiError } from '@jarvis/api';
import { AUDIO_MODES, AUDIO_TASKS } from '@jarvis/shared';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t } from '../../i18n/index.ts';
import { useModelOrder } from './common/model-order.ts';
import AudioParamRows from './AudioParamRows.vue';
import { FAMILIES, MODEL_PARAMS, SERVER_PARAMS, audioNameFromFile, blankAudioModel, copyAudioModel, extrasInvalid, globalJson, mergeImported, modelJson } from './common/audio-preset.ts';
import { hasIssueUnder, isAbsolutePath, issuesByPath, newName, warningsByPath } from './common/llama-preset.ts';

// AI → Engines → Models (docs/engines.md, audio.cpp models): an audio.cpp engine's models. The same dialog as llama.cpp's:
// a list of models on the left (and the server's settings), the one picked on the right, each with its settings as rows.
// It writes JSON, not an INI: the second view shows the JSON a model makes. Saving writes the file the engine starts with.

const props = defineProps<{ engineId: string; engineName: string }>();
const emit = defineEmits<{ saved: [] }>();

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const body = useTemplateRef<HTMLElement>('body');
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const file = ref('');
/** Where a relative model file starts from. */
const modelDir = ref('');
const global = ref<AudioParam[]>([]);
const extras = ref('');
const models = ref<AudioModel[]>([]);
/** What is picked: the server's settings, or a model by index. */
const picked = ref<'global' | number>('global');
const issues = ref<Record<string, string>>({});
const warnings = ref<EngineFileIssue[]>([]);
const restart = ref(false);
const savedOk = ref(false);
/** The models as loaded or last saved, to tell when there are changes. */
const baseline = ref('');
/** How the settings are shown: as rows, or as the JSON they make. Kept from model to model. */
const view = ref<'rows' | 'json'>('rows');

// Importing a config file.
const importOpen = ref(false);
const importFile = ref('');
const importing = ref(false);
const importNotes = ref<string[]>([]);

const snapshot = () => JSON.stringify({ global: global.value, extras: extras.value, models: models.value });
const current = computed(() => (typeof picked.value === 'number' ? models.value[picked.value] : undefined));
const changed = computed(() => snapshot() !== baseline.value);
const at = (field: string) => (typeof picked.value === 'number' ? issues.value[`models.${picked.value}.${field}`] : undefined);
const missing = computed(() => warningsByPath(warnings.value));
const warningAt = (field: string) => (typeof picked.value === 'number' ? missing.value[`models.${picked.value}.${field}`] : undefined);
/** Extras text that isn't an object, in the server's settings or in a model: it can't be saved. */
const badExtras = computed(() => extrasInvalid(extras.value) || models.value.some((model) => extrasInvalid(model.extras)));
const canSave = computed(() => changed.value && !saving.value && !loading.value && !badExtras.value);
const shownJson = computed(() => (current.value ? modelJson(current.value) : globalJson({ global: global.value, extras: extras.value })));

// Saved is only true until the next change.
watch(changed, (isChanged) => {
    if (isChanged) savedOk.value = false;
});

/** Shows what the server sent. */
function show(view: { global: AudioParam[]; extras: string; models: AudioModel[] }) {
    global.value = view.global;
    extras.value = view.extras;
    models.value = view.models;
    baseline.value = snapshot();
}

/** Opens the dialog; with `target` (a model's name), straight at that model. */
async function open(target?: string) {
    error.value = '';
    issues.value = {};
    warnings.value = [];
    restart.value = false;
    savedOk.value = false;
    importOpen.value = false;
    importNotes.value = [];
    dialog.value?.showModal();
    loading.value = true;
    try {
        const loaded = await api.engine.audioPreset(props.engineId);
        file.value = loaded.file;
        modelDir.value = loaded.modelDir;
        show(loaded);
        const found = target === undefined ? -1 : loaded.models.findIndex((model) => model.name === target);
        picked.value = found >= 0 ? found : loaded.models.length > 0 ? 0 : 'global';
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        loading.value = false;
    }
}

function close() {
    if (changed.value && !window.confirm(t('ai.models.discard'))) return;
    dialog.value?.close();
}

/** Shows another model (or the server's settings). The body scrolls back to the top, so a short page doesn't leave the person halfway down. */
function pick(next: 'global' | number): void {
    if (next === picked.value) return;
    error.value = '';
    picked.value = next;
    body.value?.scrollTo({ top: 0 });
}

function addModel() {
    models.value.push(blankAudioModel(newName(models.value, t('ai.audio.newModel'))));
    pick(models.value.length - 1);
}

function duplicate() {
    if (!current.value) return;
    models.value.push(copyAudioModel(current.value, newName(models.value, `${current.value.name} copy`)));
    pick(models.value.length - 1);
}

function removeModel() {
    if (typeof picked.value !== 'number' || !current.value) return;
    if (!window.confirm(t('ai.models.removeConfirm', { name: current.value.name }))) return;
    models.value.splice(picked.value, 1);
    issues.value = {};
    warnings.value = [];
    picked.value = models.value.length > 0 ? Math.min(picked.value, models.value.length - 1) : 'global';
}

/** A model still called "New model" takes its name from the file picked for it. */
function fileChanged() {
    const model = current.value;
    if (model && model.name.startsWith(t('ai.audio.newModel')) && audioNameFromFile(model.path))
        model.name = newName(
            models.value.filter((item) => item !== model),
            audioNameFromFile(model.path)
        );
}

/** Reads a config file into the dialog: its models are added, and nothing is saved until Save. */
async function importConfig() {
    importing.value = true;
    error.value = '';
    importNotes.value = [];
    try {
        const imported = await api.engine.importAudio(props.engineId, importFile.value);
        const before = models.value.length;
        const names = mergeImported({ global: global.value, models: models.value }, imported);
        if (extras.value.trim() === '') extras.value = imported.extras;
        importNotes.value = [t('ai.audio.imported', { count: names.length }), ...imported.warnings];
        importOpen.value = false;
        if (names.length > 0) pick(before);
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        importing.value = false;
    }
}

async function save() {
    saving.value = true;
    error.value = '';
    issues.value = {};
    savedOk.value = false;
    try {
        const saved = await api.engine.saveAudioPreset(props.engineId, { global: global.value, extras: extras.value, models: models.value });
        warnings.value = saved.warnings;
        restart.value = saved.restart;
        importNotes.value = [];
        // The server trims: show what was kept.
        show(await api.engine.audioPreset(props.engineId));
        savedOk.value = true;
        emit('saved');
    } catch (e) {
        if (e instanceof ApiError && e.key === 'api.error.validation') {
            issues.value = issuesByPath(e.issues);
            error.value = t('ai.models.invalid');
            // Show the first model with a problem.
            const first = models.value.findIndex((_, index) => hasIssueUnder(issues.value, `models.${index}`));
            if (first >= 0 && !hasIssueUnder(issues.value, typeof picked.value === 'number' ? `models.${picked.value}` : 'global')) pick(first);
        } else {
            error.value = errorMessage(e);
        }
    } finally {
        saving.value = false;
    }
}

/** Dragging a model to reorder the list: the order is kept in the file, so it is the order the engine lists them in. */
const { dragStart, dragEnd, dragHover, drop, keyMove, rowClass } = useModelOrder(models, picked, () => {
    issues.value = {};
    warnings.value = [];
});

defineExpose({ open });
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-xl dialog-scrollable audio-dialog" aria-labelledby="audio-models-title" @cancel.prevent="close">
        <div class="dialog-header">
            <div class="min-w-0">
                <h2 id="audio-models-title" class="dialog-title h5"><i class="fa-solid fa-layer-group me-2" aria-hidden="true"></i>{{ t('ai.models.title', { name: engineName }) }}</h2>
                <div class="text-sm fg-2 text-truncate">
                    {{ t('ai.models.file') }} <span class="font-monospace">{{ file }}</span>
                </div>
            </div>
            <button type="button" class="btn-close" :aria-label="t('ai.models.close')" @click="close"></button>
        </div>

        <div ref="body" class="dialog-body">
            <p v-if="loading" class="fg-2">{{ t('ai.engine.loading') }}</p>
            <template v-else>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <!-- The models, and the server's settings. -->
                    <nav :aria-label="t('ai.models.listLabel')">
                        <div class="list-group mb-2">
                            <button type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2" :class="{ active: picked === 'global' }" @click="pick('global')">
                                <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                                <span class="me-auto">{{ t('ai.audio.server') }}</span>
                                <span class="badge theme-secondary">{{ global.length }}</span>
                                <i v-if="hasIssueUnder(issues, 'global') || hasIssueUnder(issues, 'extras')" class="fa-solid fa-circle-exclamation fg-danger" aria-hidden="true"></i>
                            </button>
                            <!-- A div, not a button: Firefox can't drag a button. Drag a model to where it should be in the list. -->
                            <div
                                v-for="(model, index) in models"
                                :key="index"
                                role="button"
                                tabindex="0"
                                draggable="true"
                                class="list-group-item list-group-item-action d-flex align-items-center gap-2 model-row"
                                :class="[{ active: picked === index, 'fg-3': !model.enabled && picked !== index }, rowClass(index)]"
                                :title="t('ai.models.dragModel')"
                                @click="pick(index)"
                                @keydown.enter.self.prevent="pick(index)"
                                @keydown.space.self.prevent="pick(index)"
                                @keydown="keyMove($event, index)"
                                @dragstart="dragStart($event, index)"
                                @dragend="dragEnd"
                                @dragover="dragHover($event, index)"
                                @drop="drop($event, index)"
                            >
                                <i class="fa-solid fa-microphone-lines" aria-hidden="true"></i>
                                <span class="me-auto min-w-0">
                                    <span class="d-block text-truncate font-monospace text-sm">{{ model.name || t('ai.models.unnamed') }}</span>
                                    <span v-if="model.task || model.family" class="d-block text-truncate text-xs opacity-75">{{ [model.task, model.family].filter(Boolean).join(' · ') }}</span>
                                </span>
                                <span v-if="!model.enabled" class="badge theme-secondary">{{ t('ai.models.off') }}</span>
                                <i v-if="hasIssueUnder(issues, `models.${index}`)" class="fa-solid fa-circle-exclamation fg-danger" aria-hidden="true"></i>
                                <i v-else-if="hasIssueUnder(missing, `models.${index}`)" class="fa-solid fa-triangle-exclamation fg-warning" :title="t('ai.models.hasMissing')" aria-hidden="true"></i>
                            </div>
                        </div>
                        <div class="d-flex flex-column gap-2">
                            <button type="button" class="btn-outline theme-primary btn-sm w-100" @click="addModel">
                                <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('ai.models.addModel') }}
                            </button>
                            <button type="button" class="btn-outline theme-secondary btn-sm w-100" :aria-expanded="importOpen" @click="importOpen = !importOpen">
                                <i class="fa-solid fa-file-import me-1" aria-hidden="true"></i>{{ t('ai.audio.import') }}
                            </button>
                        </div>
                        <form v-if="importOpen" class="mt-2" @submit.prevent="importConfig">
                            <label class="form-label text-sm" for="audio-import-file">{{ t('ai.audio.importFile') }}</label>
                            <input
                                id="audio-import-file"
                                v-model="importFile"
                                type="text"
                                class="form-control form-control-sm font-monospace"
                                :placeholder="t('ai.audio.importPlaceholder')"
                                spellcheck="false"
                            />
                            <div class="fg-2 text-xs mb-2">{{ t('ai.audio.importHint') }}</div>
                            <button type="submit" class="btn-solid theme-primary btn-sm" :disabled="importing || importFile.trim() === ''">
                                {{ importing ? t('ai.audio.importing') : t('ai.audio.read') }}
                            </button>
                        </form>
                        <ul v-if="importNotes.length > 0" class="text-sm mt-2 mb-0 ps-3" role="status">
                            <li v-for="(note, index) in importNotes" :key="index" :class="index === 0 ? 'fg-success' : 'fg-warning'">{{ note }}</li>
                        </ul>
                    </nav>

                    <!-- The server's settings. -->
                    <section v-if="picked === 'global'" class="md:g-col-2">
                        <h3 class="h6">{{ t('ai.audio.server') }}</h3>
                        <p class="fg-2 text-sm">{{ t('ai.audio.serverHint') }}</p>
                        <div class="d-flex justify-content-end mb-2">
                            <div class="btn-group" role="group" :aria-label="t('ai.audio.viewLabel')">
                                <button
                                    v-for="option in ['rows', 'json'] as const"
                                    :key="option"
                                    type="button"
                                    class="btn-sm"
                                    :class="view === option ? 'btn-solid theme-secondary' : 'btn-outline theme-secondary'"
                                    :aria-pressed="view === option"
                                    @click="view = option"
                                >
                                    <i class="fa-solid me-1" :class="option === 'rows' ? 'fa-table-list' : 'fa-file-code'" aria-hidden="true"></i
                                    >{{ option === 'rows' ? t('ai.models.viewRows') : t('ai.audio.viewJson') }}
                                </button>
                            </div>
                        </div>
                        <template v-if="view === 'rows'">
                            <AudioParamRows :params="global" :suggestions="SERVER_PARAMS" :issues="issues" :warnings="missing" prefix="global" list-id="audio-server-keys" />
                            <h3 class="h6 mt-3">{{ t('ai.audio.extras') }}</h3>
                            <p class="fg-2 text-sm mb-1">{{ t('ai.audio.extrasServerHint') }}</p>
                            <textarea
                                v-model="extras"
                                class="form-control font-monospace text-sm audio-json"
                                :class="{ 'is-invalid': extrasInvalid(extras) || issues.extras }"
                                rows="4"
                                spellcheck="false"
                                :aria-label="t('ai.audio.extras')"
                                placeholder='{ "live_ingest": { … } }'
                            ></textarea>
                            <div v-if="extrasInvalid(extras)" class="fg-danger text-xs">{{ t('ai.audio.extrasInvalid') }}</div>
                            <div v-else-if="issues.extras" class="fg-danger text-xs">{{ issues.extras }}</div>
                        </template>
                        <template v-else>
                            <pre class="audio-json text-sm bg-2 border rounded p-2 mb-1">{{ shownJson }}</pre>
                            <p class="fg-2 text-xs mb-0">{{ t('ai.audio.jsonHint') }}</p>
                        </template>
                    </section>

                    <!-- One model. -->
                    <section v-else-if="current" class="md:g-col-2">
                        <div class="d-flex align-items-center gap-2 mb-3">
                            <button
                                type="button"
                                class="btn-sm text-nowrap audio-include"
                                :class="current.enabled ? 'btn-solid theme-success' : 'btn-outline theme-secondary'"
                                :aria-pressed="current.enabled"
                                @click="current.enabled = !current.enabled"
                            >
                                <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ current.enabled ? t('ai.models.toggleOn') : t('ai.models.toggleOff') }}
                            </button>
                            <span class="me-auto" :class="{ 'fg-2': !current.enabled }">{{ t('ai.audio.enabled') }}</span>
                            <button type="button" class="btn-outline theme-secondary btn-sm" @click="duplicate">
                                <i class="fa-solid fa-clone me-1" aria-hidden="true"></i>{{ t('ai.models.duplicate') }}
                            </button>
                            <button type="button" class="btn-outline theme-danger btn-sm" @click="removeModel">
                                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('ai.models.remove') }}
                            </button>
                        </div>

                        <div class="mb-2">
                            <label class="form-label text-sm" for="audio-name">{{ t('ai.models.name') }}</label>
                            <input id="audio-name" v-model="current.name" type="text" class="form-control font-monospace" :class="{ 'is-invalid': at('name') }" spellcheck="false" />
                            <div class="text-xs" :class="at('name') ? 'fg-danger' : 'fg-2'">{{ at('name') ?? t('ai.audio.nameHint') }}</div>
                        </div>
                        <div class="mb-2">
                            <label class="form-label text-sm" for="audio-path">{{ t('ai.audio.path') }}</label>
                            <input
                                id="audio-path"
                                v-model="current.path"
                                type="text"
                                class="form-control font-monospace text-sm"
                                :class="{ 'is-invalid': at('path') }"
                                :placeholder="t('ai.audio.pathPlaceholder')"
                                spellcheck="false"
                                @change="fileChanged"
                            />
                            <div v-if="at('path')" class="fg-danger text-xs">{{ at('path') }}</div>
                            <div v-else-if="warningAt('path')" class="fg-warning text-xs">{{ warningAt('path') }}</div>
                            <div v-else class="fg-2 text-xs">{{ isAbsolutePath(current.path) ? t('ai.audio.pathAbsolute') : t('ai.audio.pathRelative', { dir: modelDir }) }}</div>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-2">
                            <div>
                                <label class="form-label text-sm" for="audio-family">{{ t('ai.audio.family') }}</label>
                                <input
                                    id="audio-family"
                                    v-model="current.family"
                                    type="text"
                                    list="audio-families"
                                    class="form-control font-monospace"
                                    :class="{ 'is-invalid': at('family') }"
                                    spellcheck="false"
                                />
                                <datalist id="audio-families">
                                    <option v-for="family in FAMILIES" :key="family" :value="family"></option>
                                </datalist>
                                <div class="text-xs" :class="at('family') ? 'fg-danger' : 'fg-2'">{{ at('family') ?? t('ai.audio.familyHint') }}</div>
                            </div>
                            <div>
                                <label class="form-label text-sm" for="audio-task">{{ t('ai.audio.task') }}</label>
                                <input
                                    id="audio-task"
                                    v-model="current.task"
                                    type="text"
                                    list="audio-tasks"
                                    class="form-control font-monospace"
                                    :class="{ 'is-invalid': at('task') }"
                                    spellcheck="false"
                                />
                                <datalist id="audio-tasks">
                                    <option v-for="task in AUDIO_TASKS" :key="task" :value="task"></option>
                                </datalist>
                                <div class="text-xs" :class="at('task') ? 'fg-danger' : 'fg-2'">{{ at('task') ?? t('ai.audio.taskHint') }}</div>
                            </div>
                            <div>
                                <label class="form-label text-sm" for="audio-mode">{{ t('ai.audio.mode') }}</label>
                                <select id="audio-mode" v-model="current.mode" class="form-control" :class="{ 'is-invalid': at('mode') }">
                                    <option value="">{{ t('ai.audio.modeDefault') }}</option>
                                    <option v-for="mode in AUDIO_MODES" :key="mode" :value="mode">{{ mode }}</option>
                                </select>
                                <div class="text-xs" :class="at('mode') ? 'fg-danger' : 'fg-2'">{{ at('mode') ?? t('ai.audio.modeHint') }}</div>
                            </div>
                        </div>
                        <div class="mb-3">
                            <label class="form-label text-sm" for="audio-notes">{{ t('ai.models.notes') }}</label>
                            <textarea id="audio-notes" v-model="current.notes" class="form-control text-sm" rows="2"></textarea>
                            <div class="fg-2 text-xs">{{ t('ai.audio.notesHint') }}</div>
                        </div>

                        <div class="d-flex align-items-center mb-1">
                            <h3 class="h6 me-auto mb-0">{{ t('ai.models.settings') }}</h3>
                            <div class="btn-group" role="group" :aria-label="t('ai.audio.viewLabel')">
                                <button
                                    v-for="option in ['rows', 'json'] as const"
                                    :key="option"
                                    type="button"
                                    class="btn-sm"
                                    :class="view === option ? 'btn-solid theme-secondary' : 'btn-outline theme-secondary'"
                                    :aria-pressed="view === option"
                                    @click="view = option"
                                >
                                    <i class="fa-solid me-1" :class="option === 'rows' ? 'fa-table-list' : 'fa-file-code'" aria-hidden="true"></i
                                    >{{ option === 'rows' ? t('ai.models.viewRows') : t('ai.audio.viewJson') }}
                                </button>
                            </div>
                        </div>
                        <template v-if="view === 'rows'">
                            <p class="fg-2 text-sm">{{ t('ai.audio.settingsHint') }}</p>
                            <AudioParamRows
                                :key="picked"
                                :params="current.params"
                                :suggestions="MODEL_PARAMS"
                                :issues="issues"
                                :warnings="missing"
                                :prefix="`models.${picked}.params`"
                                list-id="audio-model-keys"
                            />
                            <h3 class="h6 mt-3">{{ t('ai.audio.extras') }}</h3>
                            <p class="fg-2 text-sm mb-1">{{ t('ai.audio.extrasModelHint') }}</p>
                            <textarea
                                v-model="current.extras"
                                class="form-control font-monospace text-sm audio-json"
                                :class="{ 'is-invalid': extrasInvalid(current.extras) || at('extras') }"
                                rows="4"
                                spellcheck="false"
                                :aria-label="t('ai.audio.extras')"
                                placeholder='{ "voice_presets": { … } }'
                            ></textarea>
                            <div v-if="extrasInvalid(current.extras)" class="fg-danger text-xs">{{ t('ai.audio.extrasInvalid') }}</div>
                            <div v-else-if="at('extras')" class="fg-danger text-xs">{{ at('extras') }}</div>
                        </template>
                        <template v-else>
                            <pre class="audio-json text-sm bg-2 border rounded p-2 mb-1 mt-2">{{ shownJson }}</pre>
                            <p class="fg-2 text-xs mb-0">{{ t('ai.audio.jsonHint') }}</p>
                        </template>
                    </section>
                </div>
            </template>
        </div>

        <div class="dialog-footer flex-wrap">
            <div class="me-auto text-sm" role="status">
                <span v-if="error" class="fg-danger">{{ error }}</span>
                <span v-else-if="badExtras" class="fg-danger">{{ t('ai.audio.extrasNotSaved') }}</span>
                <template v-else-if="savedOk">
                    <span class="fg-success">{{ t('ai.models.saved') }}</span>
                    <span v-if="restart" class="fg-warning"> {{ t('ai.audio.restart', { name: engineName }) }}</span>
                    <span v-if="warnings.length > 0" class="fg-warning"> {{ t('ai.models.missingFiles', { count: warnings.length }) }}</span>
                </template>
                <span v-else-if="changed" class="fg-2">{{ t('ai.models.unsaved') }}</span>
            </div>
            <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('ai.models.close') }}</button>
            <button type="button" class="btn-solid theme-primary" :disabled="!canSave" @click="save">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ saving ? t('ai.models.saving') : t('ai.models.save') }}
            </button>
        </div>
    </dialog>
</template>

<style scoped>
/* Bootstrap has no class for a row being dragged or a drop line. */
.model-row {
    cursor: pointer;
}
.model-dragging {
    opacity: 0.4;
}
.model-drop-above {
    box-shadow: inset 0 2px 0 var(--bs-primary, #0d6efd);
}
.model-drop-below {
    box-shadow: inset 0 -2px 0 var(--bs-primary, #0d6efd);
}

/* The same width On or Off, like the settings' buttons. */
.audio-include {
    min-width: 4.75rem;
}
/* At the top of the screen, not centred, as the llama.cpp dialog: a short page doesn't move it to the middle. */
.audio-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
/* Source text: no wrapping, scrolls sideways. */
.audio-json {
    white-space: pre;
    overflow: auto;
}
</style>
