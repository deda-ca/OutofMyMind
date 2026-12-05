<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import type { EngineFileIssue, LlamaModel, LlamaParam } from '@jarvis/api';
import { ApiError } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t } from '../../i18n/index.ts';
import { useModelOrder } from './common/model-order.ts';
import EngineParamRows from './EngineParamRows.vue';
import { EFFORTS, effortKey, isEffort } from '../assistant/common/tuning.ts';
import {
    COMMON_PARAMS,
    blankModel,
    copyModel,
    findModel,
    hasIssueUnder,
    isAbsolutePath,
    issuesByPath,
    mergeImportedModels,
    nameFromFile,
    newName,
    settingCount,
    warningsByPath
} from './common/llama-preset.ts';
import { modelsText } from './common/models-text.ts';

// AI → Engines → Models (docs/engines.md, llama.cpp models; docs/engine-plugins.md): the models of an engine whose kind sets
// them up as rows: llama.cpp's router preset, or a plugin kind's (Basalt's). A list of models on the left (and the settings
// they share), the one picked on the right. Its settings are shown as rows or as text, one switch for all models. Saving
// writes the file the engine starts with, in its kind's format. The words are the kind's own where it has them, and a
// kind that reads its engine's own file offers Import.

const props = defineProps<{
    engineId: string;
    engineName: string;
    kind: string;
    /** The plugin that brings the kind, whose text has the kind's own words; null for the core's. */
    plugin?: string | null;
}>();
const emit = defineEmits<{ saved: [] }>();

/** The dialog's words, the kind's own where it has them. */
const text = computed(() => modelsText(props.kind, props.plugin));
/** Settings offered as one types a name: llama.cpp's arguments; none for another kind. */
const suggestions = computed(() => (props.kind === 'llamacpp' ? COMMON_PARAMS : []));

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const body = useTemplateRef<HTMLElement>('body');
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const file = ref('');
/** Where a relative model file starts from. */
const modelDir = ref('');
const global = ref<LlamaParam[]>([]);
const models = ref<LlamaModel[]>([]);
/** What is picked: the shared settings, or a model by index. */
const picked = ref<'global' | number>('global');
const issues = ref<Record<string, string>>({});
const warnings = ref<EngineFileIssue[]>([]);
const restart = ref(false);
const savedOk = ref(false);
/** The preset as loaded or last saved, to tell when there are changes. */
const baseline = ref('');

/** How the settings are shown: rows, or INI text. Kept from model to model. */
const paramsView = ref<'rows' | 'ini'>('rows');
/** The INI text shown can't be read, so it isn't applied: no saving, and no leaving the model, until it is fixed. */
const iniInvalid = ref(false);

// Importing the engine's own file.
const importOpen = ref(false);
const importFile = ref('');
const importing = ref(false);
const importNotes = ref<string[]>([]);
/** Whether the kind reads its engine's own file (`import` of its kind): only then is there Import. */
const canImport = ref(false);

const current = computed(() => (typeof picked.value === 'number' ? models.value[picked.value] : undefined));
/** The picked model's default effort (docs/effort-and-sampling.md); '' for none, which leaves it out of the model. */
const currentEffort = computed({
    get: () => current.value?.effort ?? '',
    set: (value: string) => {
        if (!current.value) return;
        if (isEffort(value)) current.value.effort = value;
        else delete current.value.effort;
    }
});
const changed = computed(() => JSON.stringify({ global: global.value, models: models.value }) !== baseline.value);
const at = (field: string) => (typeof picked.value === 'number' ? issues.value[`models.${picked.value}.${field}`] : undefined);
const missing = computed(() => warningsByPath(warnings.value));
const warningAt = (field: string) => (typeof picked.value === 'number' ? missing.value[`models.${picked.value}.${field}`] : undefined);
const canSave = computed(() => changed.value && !saving.value && !loading.value && !iniInvalid.value);

// Saved is only true until the next change.
watch(changed, (isChanged) => {
    if (isChanged) savedOk.value = false;
});

/** Opens the dialog; with `target` (a model's name or alias), straight at that model. */
async function open(target?: string) {
    error.value = '';
    issues.value = {};
    warnings.value = [];
    restart.value = false;
    savedOk.value = false;
    iniInvalid.value = false;
    importOpen.value = false;
    importNotes.value = [];
    dialog.value?.showModal();
    loading.value = true;
    try {
        const [view, kinds] = await Promise.all([api.engine.preset(props.engineId), api.engine.kinds().catch(() => null)]);
        canImport.value = kinds?.kinds.find((item) => item.kind === props.kind)?.import ?? false;
        file.value = view.file;
        modelDir.value = view.modelDir;
        global.value = view.global;
        models.value = view.models;
        baseline.value = JSON.stringify({ global: view.global, models: view.models });
        const found = target === undefined ? -1 : findModel(view.models, target);
        picked.value = found >= 0 ? found : view.models.length > 0 ? 0 : 'global';
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        loading.value = false;
    }
}

function close() {
    if (changed.value && !window.confirm(text.value('discard'))) return;
    dialog.value?.close();
}

/**
 * Shows another model (or the shared settings). Not while the INI text shown can't be read: it would be lost. The body
 * scrolls back to the top, so a short page doesn't leave the person halfway down.
 */
function pick(next: 'global' | number): void {
    if (next === picked.value || blockedByIni()) return;
    error.value = '';
    picked.value = next;
    body.value?.scrollTo({ top: 0 });
}

/** True (and says so) while the INI text shown can't be read. */
function blockedByIni(): boolean {
    if (iniInvalid.value) error.value = text.value('fixIni');
    return iniInvalid.value;
}

function addModel() {
    if (blockedByIni()) return;
    models.value.push(blankModel(newName(models.value, text.value('newModel'))));
    pick(models.value.length - 1);
}

function duplicate() {
    if (!current.value || blockedByIni()) return;
    models.value.push(copyModel(current.value, models.value));
    pick(models.value.length - 1);
}

function removeModel() {
    if (typeof picked.value !== 'number' || !current.value) return;
    if (!window.confirm(text.value('removeConfirm', { name: current.value.name }))) return;
    models.value.splice(picked.value, 1);
    issues.value = {};
    warnings.value = [];
    // Its INI text, readable or not, went with it.
    iniInvalid.value = false;
    picked.value = models.value.length > 0 ? Math.min(picked.value, models.value.length - 1) : 'global';
}

/** A model still called "New model" takes its name from the file picked for it. */
function fileChanged() {
    const model = current.value;
    if (model && model.name.startsWith(text.value('newModel')) && nameFromFile(model.model))
        model.name = newName(
            models.value.filter((item) => item !== model),
            nameFromFile(model.model)
        );
}

/** Reads the engine's own file into the dialog: its models are added, and nothing is saved until Save. */
async function importConfig() {
    if (blockedByIni()) return;
    importing.value = true;
    error.value = '';
    importNotes.value = [];
    try {
        const imported = await api.engine.importPreset(props.engineId, importFile.value);
        const before = models.value.length;
        const names = mergeImportedModels({ global: global.value, models: models.value }, imported);
        importNotes.value = [text.value('imported', { count: names.length }), ...imported.warnings];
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
        const saved = await api.engine.savePreset(props.engineId, { global: global.value, models: models.value });
        warnings.value = saved.warnings;
        restart.value = saved.restart;
        importNotes.value = [];
        // The server trims and drops dashes: show what was kept.
        const view = await api.engine.preset(props.engineId);
        global.value = view.global;
        models.value = view.models;
        baseline.value = JSON.stringify({ global: view.global, models: view.models });
        savedOk.value = true;
        emit('saved');
    } catch (e) {
        if (e instanceof ApiError && e.key === 'api.error.validation') {
            issues.value = issuesByPath(e.issues);
            error.value = text.value('invalid');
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
    <dialog ref="dialog" class="dialog dialog-xl dialog-scrollable llama-dialog" aria-labelledby="llama-models-title" @cancel.prevent="close">
        <div class="dialog-header">
            <div class="min-w-0">
                <h2 id="llama-models-title" class="dialog-title h5"><i class="fa-solid fa-layer-group me-2" aria-hidden="true"></i>{{ text('title', { name: engineName }) }}</h2>
                <div class="text-sm fg-2 text-truncate">
                    {{ text('file') }} <span class="font-monospace">{{ file }}</span>
                </div>
            </div>
            <button type="button" class="btn-close" :aria-label="text('close')" @click="close"></button>
        </div>

        <div ref="body" class="dialog-body">
            <p v-if="loading" class="fg-2">{{ t('ai.engine.loading') }}</p>
            <template v-else>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <!-- The models, and the settings they share. -->
                    <nav :aria-label="text('listLabel')">
                        <div class="list-group mb-2">
                            <button type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2" :class="{ active: picked === 'global' }" @click="pick('global')">
                                <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                                <span class="me-auto">{{ text('shared') }}</span>
                                <span class="badge theme-secondary">{{ settingCount(global) }}</span>
                                <i v-if="hasIssueUnder(issues, 'global')" class="fa-solid fa-circle-exclamation fg-danger" aria-hidden="true"></i>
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
                                :title="text('dragModel')"
                                @click="pick(index)"
                                @keydown.enter.self.prevent="pick(index)"
                                @keydown.space.self.prevent="pick(index)"
                                @keydown="keyMove($event, index)"
                                @dragstart="dragStart($event, index)"
                                @dragend="dragEnd"
                                @dragover="dragHover($event, index)"
                                @drop="drop($event, index)"
                            >
                                <i class="fa-solid fa-cube" aria-hidden="true"></i>
                                <span class="me-auto min-w-0">
                                    <span class="d-block text-truncate font-monospace text-sm">{{ model.name || text('unnamed') }}</span>
                                    <span v-if="model.alias" class="d-block text-truncate text-xs opacity-75">{{ text('aliasShort', { alias: model.alias }) }}</span>
                                </span>
                                <span v-if="!model.enabled" class="badge theme-secondary">{{ text('off') }}</span>
                                <i v-if="hasIssueUnder(issues, `models.${index}`)" class="fa-solid fa-circle-exclamation fg-danger" aria-hidden="true"></i>
                                <i v-else-if="hasIssueUnder(missing, `models.${index}`)" class="fa-solid fa-triangle-exclamation fg-warning" :title="text('hasMissing')" aria-hidden="true"></i>
                            </div>
                        </div>
                        <div class="d-flex flex-column gap-2">
                            <button type="button" class="btn-outline theme-primary btn-sm w-100" @click="addModel">
                                <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ text('addModel') }}
                            </button>
                            <button v-if="canImport" type="button" class="btn-outline theme-secondary btn-sm w-100" :aria-expanded="importOpen" @click="importOpen = !importOpen">
                                <i class="fa-solid fa-file-import me-1" aria-hidden="true"></i>{{ text('import') }}
                            </button>
                        </div>
                        <form v-if="canImport && importOpen" class="mt-2" @submit.prevent="importConfig">
                            <label class="form-label text-sm" for="models-import-file">{{ text('importFile') }}</label>
                            <input
                                id="models-import-file"
                                v-model="importFile"
                                type="text"
                                class="form-control form-control-sm font-monospace"
                                :placeholder="text('importPlaceholder')"
                                spellcheck="false"
                            />
                            <div class="fg-2 text-xs mb-2">{{ text('importHint') }}</div>
                            <button type="submit" class="btn-solid theme-primary btn-sm" :disabled="importing || importFile.trim() === ''">
                                {{ importing ? text('importing') : text('read') }}
                            </button>
                        </form>
                        <ul v-if="importNotes.length > 0" class="text-sm mt-2 mb-0 ps-3" role="status">
                            <li v-for="(note, index) in importNotes" :key="index" :class="index === 0 ? 'fg-success' : 'fg-warning'">{{ note }}</li>
                        </ul>
                    </nav>

                    <!-- The shared settings. -->
                    <section v-if="picked === 'global'" class="md:g-col-2">
                        <h3 class="h6">{{ text('shared') }}</h3>
                        <p class="fg-2 text-sm">{{ text('sharedHint') }}</p>
                        <EngineParamRows
                            v-model:view="paramsView"
                            :params="global"
                            :issues="issues"
                            :warnings="missing"
                            prefix="global"
                            :text="text"
                            :suggestions="suggestions"
                            @invalid="iniInvalid = $event"
                        />
                    </section>

                    <!-- One model. -->
                    <section v-else-if="current" class="md:g-col-2">
                        <div class="d-flex align-items-center gap-2 mb-3">
                            <button
                                type="button"
                                class="btn-sm text-nowrap llama-include"
                                :class="current.enabled ? 'btn-solid theme-success' : 'btn-outline theme-secondary'"
                                :aria-pressed="current.enabled"
                                @click="current.enabled = !current.enabled"
                            >
                                <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ current.enabled ? text('toggleOn') : text('toggleOff') }}
                            </button>
                            <span class="me-auto" :class="{ 'fg-2': !current.enabled }">{{ text('enabled') }}</span>
                            <button type="button" class="btn-outline theme-secondary btn-sm" @click="duplicate">
                                <i class="fa-solid fa-clone me-1" aria-hidden="true"></i>{{ text('duplicate') }}
                            </button>
                            <button type="button" class="btn-outline theme-danger btn-sm" @click="removeModel"><i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ text('remove') }}</button>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
                            <div>
                                <label class="form-label text-sm" for="llama-name">{{ text('name') }}</label>
                                <input id="llama-name" v-model="current.name" type="text" class="form-control font-monospace" :class="{ 'is-invalid': at('name') }" spellcheck="false" />
                                <div class="text-xs" :class="at('name') ? 'fg-danger' : 'fg-2'">{{ at('name') ?? text('nameHint') }}</div>
                            </div>
                            <div>
                                <label class="form-label text-sm" for="llama-alias">{{ text('alias') }}</label>
                                <input
                                    id="llama-alias"
                                    v-model="current.alias"
                                    type="text"
                                    class="form-control font-monospace"
                                    :class="{ 'is-invalid': at('alias') }"
                                    :placeholder="text('aliasPlaceholder')"
                                    spellcheck="false"
                                />
                                <div class="text-xs" :class="at('alias') ? 'fg-danger' : 'fg-2'">{{ at('alias') ?? text('aliasHint') }}</div>
                            </div>
                        </div>
                        <div class="mb-2">
                            <label class="form-label text-sm" for="llama-model">{{ text('model') }}</label>
                            <input
                                id="llama-model"
                                v-model="current.model"
                                type="text"
                                class="form-control font-monospace text-sm"
                                :class="{ 'is-invalid': at('model') }"
                                :placeholder="text('modelPlaceholder')"
                                spellcheck="false"
                                @change="fileChanged"
                            />
                            <div v-if="at('model')" class="fg-danger text-xs">{{ at('model') }}</div>
                            <div v-else-if="warningAt('model')" class="fg-warning text-xs">{{ warningAt('model') }}</div>
                            <div v-else class="fg-2 text-xs">{{ isAbsolutePath(current.model) ? text('modelAbsolute') : text('modelRelative', { dir: modelDir }) }}</div>
                        </div>
                        <div class="mb-3">
                            <label class="form-label text-sm" for="llama-effort">{{ t('assistant.tuning.presetEffort') }}</label>
                            <select id="llama-effort" v-model="currentEffort" class="form-control effort-field">
                                <option value="">{{ t('assistant.tuning.presetEffortDefault') }}</option>
                                <option v-for="level in EFFORTS" :key="level" :value="level">{{ t(effortKey(level)) }}</option>
                            </select>
                            <div class="fg-2 text-xs">{{ t('assistant.tuning.presetEffortHint') }}</div>
                        </div>
                        <div class="mb-3">
                            <label class="form-label text-sm" for="llama-notes">{{ text('notes') }}</label>
                            <textarea id="llama-notes" v-model="current.notes" class="form-control text-sm" rows="2"></textarea>
                        </div>

                        <h3 class="h6">{{ text('settings') }}</h3>
                        <p class="fg-2 text-sm">{{ text('settingsHint') }}</p>
                        <EngineParamRows
                            :key="picked"
                            v-model:view="paramsView"
                            :params="current.params"
                            :issues="issues"
                            :warnings="missing"
                            :prefix="`models.${picked}.params`"
                            :text="text"
                            :suggestions="suggestions"
                            @invalid="iniInvalid = $event"
                        />
                    </section>
                </div>
            </template>
        </div>

        <div class="dialog-footer flex-wrap">
            <div class="me-auto text-sm" role="status">
                <span v-if="error" class="fg-danger">{{ error }}</span>
                <span v-else-if="iniInvalid" class="fg-danger">{{ text('iniNotApplied') }}</span>
                <template v-else-if="savedOk">
                    <span class="fg-success">{{ text('saved') }}</span>
                    <span v-if="restart" class="fg-warning"> {{ text('restart', { name: engineName }) }}</span>
                    <span v-if="warnings.length > 0" class="fg-warning"> {{ text('missingFiles', { count: warnings.length }) }}</span>
                </template>
                <span v-else-if="changed" class="fg-2">{{ text('unsaved') }}</span>
            </div>
            <button type="button" class="btn-outline theme-secondary" @click="close">{{ text('close') }}</button>
            <button type="button" class="btn-solid theme-primary" :disabled="!canSave" @click="save">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ saving ? text('saving') : text('save') }}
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

.effort-field {
    max-width: 16rem;
}

/* The same width On or Off, like the settings' buttons. */
.llama-include {
    min-width: 4.75rem;
}
/*
 * At the top of the screen, not centred: a dialog's margin is auto all round, so a short page (the shared settings, empty)
 * would move it to the middle, and a long one back up. Its top stays put; only its bottom moves.
 */
.llama-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
