<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import type { EngineKindView, EngineSettingsKey, EngineView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import {
    COMPATIBLE_URLS,
    ENGINE_PRESETS,
    emptyForm,
    enginePresets,
    engineErrorText,
    formFromSettings,
    formProblems,
    freeId,
    hasModelRows,
    hasPresetField,
    kindOptions,
    presetForm,
    presetLabel,
    settingsFromForm,
    slugify,
    type EngineApiName,
    type EngineForm,
    type EnginePresetId
} from './common/engine-form.ts';

// AI → Engines → Add engine, or an engine's Edit (docs/engines.md, Adding and editing engines on the screen): one dialog
// for any engine, local or cloud. The server writes its block in config.jsonc; a key typed here goes to the Vault and is
// never shown again.

const emit = defineEmits<{ saved: [message: string] }>();

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
/** The engine being changed; null when adding. */
const editing = ref<{ id: string; name: string } | null>(null);
const presetId = ref<EnginePresetId>('openai');
const form = ref<EngineForm>(emptyForm());
/** A cloud engine: no command, and the privacy line. */
const cloud = ref(false);
/** The ids taken by the other engines. */
const taken = ref<string[]>([]);
/** The id was typed: the name no longer fills it. */
const idTyped = ref(false);
/** How the saved engine's key is kept (editing); null when adding. */
const savedKey = ref<EngineSettingsKey | null>(null);
/** What happens to the key on Save: kept, replaced by the one typed, or removed. */
const keyMode = ref<'keep' | 'replace' | 'remove'>('replace');
const keyInput = ref('');
const loading = ref(false);
const saving = ref(false);
const testing = ref(false);
const testResult = ref<{ ok: boolean; text: string } | null>(null);
const error = ref('');
/** The engine kinds, the core's and the plugins' (docs/engine-plugins.md): read each time the dialog opens. */
const kinds = ref<EngineKindView[]>([]);
const presets = computed(() => enginePresets(kinds.value));
const kindChoices = computed(() => kindOptions(kinds.value, form.value.kind));

const problems = computed(() => formProblems(form.value));
const canSave = computed(
    () => !saving.value && !loading.value && form.value.name.trim() !== '' && form.value.url.trim() !== '' && (!form.value.local || form.value.command.trim() !== '') && problems.value.length === 0
);
const hasKeyBox = computed(() => savedKey.value === null || savedKey.value.state === 'none' || savedKey.value.state === 'missing' || keyMode.value === 'replace');
const keyOptional = computed(() => !cloud.value && form.value.kind !== 'openai' && form.value.kind !== 'anthropic');
const showLocalSwitch = computed(() => !cloud.value);
const isCompatible = computed(() => editing.value === null && presetId.value === 'compatible');

// While adding, the id follows the name until it is typed.
watch(
    () => form.value.name,
    (name) => {
        if (editing.value === null && !idTyped.value) form.value.id = freeId(slugify(name), taken.value);
    }
);

/** Opens the dialog: for an engine to change, or (none) to add one. */
async function open(engine: EngineView | null, ids: string[]): Promise<void> {
    // The kinds first: the presets and the Kind list are made from them. Without them (an older server), the core's.
    kinds.value = await api.engine
        .kinds()
        .then((answer) => answer.kinds)
        .catch(() => []);
    editing.value = engine ? { id: engine.id, name: engine.name } : null;
    taken.value = ids.filter((id) => id !== engine?.id);
    error.value = '';
    testResult.value = null;
    keyInput.value = '';
    idTyped.value = false;
    savedKey.value = null;
    keyMode.value = 'replace';
    if (engine) {
        cloud.value = engine.cloud !== null;
        form.value = emptyForm();
        loading.value = true;
        dialog.value?.showModal();
        try {
            const view = await api.engine.settings(engine.id);
            form.value = formFromSettings(view.settings);
            savedKey.value = view.key;
            keyMode.value = view.key.state === 'none' || view.key.state === 'missing' ? 'replace' : 'keep';
        } catch (caught) {
            error.value = errorMessage(caught);
        } finally {
            loading.value = false;
        }
        return;
    }
    pickPreset('openai');
    dialog.value?.showModal();
}

function close(): void {
    keyInput.value = '';
    dialog.value?.close();
}

function pickPreset(id: EnginePresetId): void {
    const preset = presets.value.find((item) => item.id === id) ?? ENGINE_PRESETS[0]!;
    presetId.value = id;
    cloud.value = preset.cloud;
    form.value = presetForm(preset);
    form.value.id = freeId(form.value.id, taken.value);
    idTyped.value = false;
    testResult.value = null;
}

function typeId(event: Event): void {
    idTyped.value = true;
    form.value.id = (event.target as HTMLInputElement).value;
}

function setFlag(name: 'enabled' | 'preset' | 'autoStart' | 'gateway', event: Event): void {
    form.value[name] = (event.target as HTMLInputElement).checked;
}

function toggleApi(name: EngineApiName): void {
    const apis = form.value.apis;
    form.value.apis = apis.includes(name) ? apis.filter((item) => item !== name) : [...apis, name];
}

/** The key to send: the one typed, when it is to be set. */
function typedKey(): string | undefined {
    return hasKeyBox.value && keyInput.value.trim() !== '' ? keyInput.value.trim() : undefined;
}

async function test(): Promise<void> {
    testing.value = true;
    testResult.value = null;
    try {
        const result = await api.engine.test({ ...(editing.value ? { id: editing.value.id } : {}), kind: form.value.kind, url: form.value.url.trim() }, typedKey());
        const name = form.value.name.trim() || form.value.url.trim();
        testResult.value = result.ok
            ? { ok: true, text: t('ai.engine.testOk', { count: result.models }) }
            : {
                  ok: false,
                  text: t('ai.engine.testFailed', { reason: (result.error && engineErrorText(result.error, { name, url: form.value.url.trim(), ...result.params })) ?? t('api.error.unknown') })
              };
    } catch (caught) {
        testResult.value = { ok: false, text: errorMessage(caught) };
    } finally {
        testing.value = false;
    }
}

async function save(): Promise<void> {
    if (!canSave.value) return;
    saving.value = true;
    error.value = '';
    try {
        const settings = settingsFromForm(form.value, kinds.value);
        if (editing.value === null) await api.engine.add(settings, typedKey());
        else await api.engine.change(editing.value.id, settings, { key: typedKey(), removeKey: keyMode.value === 'remove' ? true : undefined });
        emit('saved', t('ai.engine.saved', { name: settings.name }));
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
    <dialog ref="dialog" class="dialog dialog-lg dialog-scrollable" aria-labelledby="engine-dialog-title" @close="keyInput = ''">
        <form class="d-contents" autocomplete="off" @submit.prevent="save">
            <div class="dialog-header">
                <h2 id="engine-dialog-title" class="dialog-title h5">
                    <i :class="ICONS.engine" class="me-2" aria-hidden="true"></i>{{ editing === null ? t('ai.engine.dialogAdd') : t('ai.engine.dialogEdit', { name: editing.name }) }}
                </h2>
                <button type="button" class="btn-close" :aria-label="t('ai.engine.close')" @click="close"></button>
            </div>
            <div class="dialog-body d-grid gap-3">
                <div v-if="error" class="alert theme-danger mb-0" role="alert">{{ error }}</div>

                <div v-if="editing === null">
                    <div class="form-label text-sm">{{ t('ai.engine.preset') }}</div>
                    <div class="d-flex flex-wrap gap-2" role="group" :aria-label="t('ai.engine.preset')">
                        <button
                            v-for="preset in presets"
                            :key="preset.id"
                            type="button"
                            class="btn-sm"
                            :class="presetId === preset.id ? 'btn-solid theme-primary' : 'btn-outline theme-secondary'"
                            :aria-pressed="presetId === preset.id"
                            @click="pickPreset(preset.id)"
                        >
                            <span v-if="preset.cloud" aria-hidden="true">☁️ </span>{{ presetLabel(preset) }}
                        </button>
                    </div>
                    <div class="form-text text-xs">{{ t('ai.engine.presetHint') }}</div>
                </div>

                <div v-if="cloud" class="alert theme-info mb-0 text-sm" role="note">☁️ {{ t('ai.engine.cloudPresetHint') }}</div>

                <div class="d-grid gap-3 engine-dialog-pair">
                    <div>
                        <label class="form-label text-sm" for="engine-name">{{ t('ai.engine.name') }}</label>
                        <input id="engine-name" v-model="form.name" type="text" class="form-control" maxlength="80" required :disabled="loading" />
                        <div class="form-text text-xs">{{ t('ai.engine.nameHint') }}</div>
                    </div>
                    <div>
                        <label class="form-label text-sm" for="engine-id">{{ t('ai.engine.id') }}</label>
                        <input id="engine-id" :value="form.id" type="text" class="form-control font-monospace" maxlength="40" :readonly="editing !== null" :disabled="loading" @input="typeId" />
                        <div class="form-text text-xs" :class="{ 'fg-danger': form.id !== '' && problems.some((problem) => problem.key === 'ai.engine.idInvalid') }">
                            {{ form.id !== '' && problems.some((problem) => problem.key === 'ai.engine.idInvalid') ? t('ai.engine.idInvalid') : t('ai.engine.idHint') }}
                        </div>
                    </div>
                </div>

                <div class="d-grid gap-3 engine-dialog-pair">
                    <div>
                        <label class="form-label text-sm" for="engine-kind">{{ t('ai.engine.kind') }}</label>
                        <select id="engine-kind" v-model="form.kind" class="form-control" :disabled="loading">
                            <option v-for="item in kindChoices" :key="item.kind" :value="item.kind">{{ item.label }}</option>
                        </select>
                        <div class="form-text text-xs">{{ t('ai.engine.kindHint') }}</div>
                    </div>
                    <div>
                        <label class="form-label text-sm" for="engine-url">{{ t('ai.engine.url') }}</label>
                        <input
                            id="engine-url"
                            v-model="form.url"
                            type="url"
                            class="form-control font-monospace"
                            maxlength="500"
                            required
                            :list="isCompatible ? 'engine-url-suggestions' : undefined"
                            :disabled="loading"
                        />
                        <datalist id="engine-url-suggestions">
                            <option v-for="item in COMPATIBLE_URLS" :key="item.url" :value="item.url">{{ item.name }}</option>
                        </datalist>
                        <div class="form-text text-xs">{{ isCompatible ? t('ai.engine.urlCompatibleHint') : t('ai.engine.urlHint') }}</div>
                    </div>
                </div>

                <!-- The API key: typed once, kept in the Vault; afterwards only whether it is set. -->
                <div>
                    <label class="form-label text-sm" for="engine-key">{{ t('ai.engine.key') }}</label>
                    <div v-if="savedKey && savedKey.state !== 'none' && savedKey.state !== 'missing'" class="d-flex flex-wrap align-items-center gap-2 mb-2">
                        <span class="text-sm">
                            <i class="fa-solid fa-key me-1 fg-2" aria-hidden="true"></i>
                            <template v-if="savedKey.state === 'vault'">{{ t('ai.engine.keySet') }}</template>
                            <template v-else-if="savedKey.state === 'env'">{{ t('ai.engine.keyFromEnv', { ref: savedKey.ref ?? '' }) }}</template>
                            <template v-else>{{ t('ai.engine.keyInFile') }}</template>
                        </span>
                        <button v-if="keyMode === 'keep'" type="button" class="btn-outline theme-secondary btn-sm" @click="keyMode = 'replace'">{{ t('ai.engine.keyReplace') }}</button>
                        <button v-if="keyMode === 'keep'" type="button" class="btn-outline theme-danger btn-sm" @click="keyMode = 'remove'">{{ t('ai.engine.keyRemove') }}</button>
                        <button v-if="keyMode !== 'keep'" type="button" class="btn-text btn-sm" @click="((keyMode = 'keep'), (keyInput = ''))">{{ t('ai.engine.keyKeep') }}</button>
                    </div>
                    <div v-if="savedKey?.state === 'missing'" class="form-text text-xs fg-warning mb-1">{{ t('ai.engine.keyMissingHere') }}</div>
                    <div v-if="keyMode === 'remove'" class="form-text text-xs fg-danger">{{ t('ai.engine.keyRemoved') }}</div>
                    <input
                        v-else-if="hasKeyBox"
                        id="engine-key"
                        v-model="keyInput"
                        type="password"
                        class="form-control font-monospace"
                        maxlength="1000"
                        autocomplete="new-password"
                        :placeholder="t('ai.engine.keyPlaceholder')"
                        :disabled="loading"
                    />
                    <div class="form-text text-xs">
                        {{ t('ai.engine.keyHint') }}<template v-if="keyOptional"> {{ t('ai.engine.keyOptional') }}</template>
                    </div>
                </div>

                <div>
                    <label class="d-flex align-items-center gap-2 text-sm m-0">
                        <span class="switch"><input type="checkbox" role="switch" :checked="form.enabled === true" :disabled="loading" @change="setFlag('enabled', $event)" /></span
                        >{{ t('ai.engine.enabledField') }}
                    </label>
                    <div class="form-text text-xs">
                        {{ t('ai.engine.enabledFieldHint') }}<template v-if="typeof form.enabled === 'string'"> {{ t('ai.engine.fromEnv', { value: form.enabled }) }}</template>
                    </div>
                </div>

                <div class="d-flex flex-wrap align-items-center gap-2">
                    <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="testing || loading || form.url.trim() === ''" :title="t('ai.engine.testTitle')" @click="test">
                        <i class="fa-solid fa-plug me-1" :class="{ 'fa-fade': testing }" aria-hidden="true"></i>{{ testing ? t('ai.engine.testRunning') : t('ai.engine.test') }}
                    </button>
                    <span v-if="testResult" class="text-sm" :class="testResult.ok ? 'fg-success' : 'fg-danger'" role="status">{{ testResult.text }}</span>
                </div>

                <!-- Runs on this machine: the process Jarvis starts. Not for a cloud service. -->
                <template v-if="showLocalSwitch">
                    <label class="d-flex align-items-center gap-2 text-sm m-0">
                        <span class="switch"><input v-model="form.local" type="checkbox" role="switch" :disabled="loading" /></span>{{ t('ai.engine.local') }}
                    </label>
                    <div v-if="!form.local" class="form-text text-xs">{{ t('ai.engine.localHint') }}</div>
                    <div v-else class="d-grid gap-3 border-start ps-3">
                        <div>
                            <label class="form-label text-sm" for="engine-command">{{ t('ai.engine.command') }}</label>
                            <input id="engine-command" v-model="form.command" type="text" class="form-control font-monospace" maxlength="1000" required />
                            <div class="form-text text-xs">{{ t('ai.engine.commandHint') }}</div>
                        </div>
                        <div class="d-grid gap-3 engine-dialog-pair">
                            <div>
                                <label class="form-label text-sm" for="engine-args">{{ t('ai.engine.args') }}</label>
                                <textarea id="engine-args" v-model="form.args" class="form-control font-monospace text-sm" rows="4" spellcheck="false"></textarea>
                                <div class="form-text text-xs">{{ t('ai.engine.argsHint') }}</div>
                            </div>
                            <div>
                                <label class="form-label text-sm" for="engine-env">{{ t('ai.engine.env') }}</label>
                                <textarea id="engine-env" v-model="form.env" class="form-control font-monospace text-sm" rows="4" spellcheck="false" placeholder="CUDA_VISIBLE_DEVICES=0"></textarea>
                                <div v-for="problem in problems.filter((item) => item.key === 'ai.engine.envInvalid')" :key="String(problem.params?.line)" class="form-text text-xs fg-danger">
                                    {{ t(problem.key, problem.params) }}
                                </div>
                                <div class="form-text text-xs">{{ t('ai.engine.envHint') }}</div>
                            </div>
                        </div>
                        <div class="d-grid gap-3 engine-dialog-pair">
                            <div>
                                <label class="form-label text-sm" for="engine-cwd">{{ t('ai.engine.cwd') }}</label>
                                <input id="engine-cwd" v-model="form.cwd" type="text" class="form-control font-monospace" maxlength="1000" />
                                <div class="form-text text-xs">{{ t('ai.engine.cwdHint') }}</div>
                            </div>
                            <div>
                                <label class="form-label text-sm" for="engine-timeout">{{ t('ai.engine.startTimeout') }}</label>
                                <input id="engine-timeout" v-model="form.startTimeout" type="text" class="form-control font-monospace" maxlength="40" placeholder="5min" />
                                <div class="form-text text-xs">{{ t('ai.engine.startTimeoutHint') }}</div>
                            </div>
                        </div>
                        <div v-if="hasModelRows(form.kind, kinds) || form.modelDir">
                            <label class="form-label text-sm" for="engine-model-dir">{{ t('ai.engine.modelDir') }}</label>
                            <input id="engine-model-dir" v-model="form.modelDir" type="text" class="form-control font-monospace" maxlength="1000" />
                            <div class="form-text text-xs">{{ t('ai.engine.modelDirHint') }}</div>
                        </div>
                        <div v-if="hasPresetField(form.kind, kinds)">
                            <label class="d-flex align-items-center gap-2 text-sm m-0">
                                <input class="check" type="checkbox" :checked="form.preset === true" @change="setFlag('preset', $event)" />{{ t('ai.engine.presetField') }}
                            </label>
                            <div class="form-text text-xs">
                                {{ t('ai.engine.presetFieldHint') }}<template v-if="typeof form.preset === 'string'"> {{ t('ai.engine.fromEnv', { value: form.preset }) }}</template>
                            </div>
                        </div>
                        <div>
                            <label class="d-flex align-items-center gap-2 text-sm m-0">
                                <input class="check" type="checkbox" :checked="form.autoStart === true" @change="setFlag('autoStart', $event)" />{{ t('ai.engine.autoStartField') }}
                            </label>
                            <div v-if="typeof form.autoStart === 'string'" class="form-text text-xs">{{ t('ai.engine.fromEnv', { value: form.autoStart }) }}</div>
                        </div>
                    </div>
                </template>

                <details v-if="!cloud">
                    <summary class="text-sm fg-2">{{ t('ai.engine.moreFields') }}</summary>
                    <div class="d-grid gap-3 mt-2">
                        <div>
                            <label class="d-flex align-items-center gap-2 text-sm m-0">
                                <input class="check" type="checkbox" :checked="form.gateway === true" @change="setFlag('gateway', $event)" />{{ t('ai.engine.gatewayField') }}
                            </label>
                            <div class="form-text text-xs">
                                {{ t('ai.engine.gatewayFieldHint') }}<template v-if="typeof form.gateway === 'string'"> {{ t('ai.engine.fromEnv', { value: form.gateway }) }}</template>
                            </div>
                        </div>
                        <div>
                            <div class="form-label text-sm">{{ t('ai.engine.apis') }}</div>
                            <div class="d-flex gap-3">
                                <label v-for="name in ['openai', 'anthropic'] as const" :key="name" class="d-flex align-items-center gap-2 text-sm m-0">
                                    <input class="check" type="checkbox" :checked="form.apis.includes(name)" @change="toggleApi(name)" />{{ t(`ai.engine.${name}`) }}
                                </label>
                            </div>
                            <div class="form-text text-xs">{{ t('ai.engine.apisHint') }}</div>
                        </div>
                    </div>
                </details>
            </div>
            <div class="dialog-footer">
                <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('ai.engine.cancel') }}</button>
                <button type="submit" class="btn-solid theme-primary" :disabled="!canSave">
                    <i :class="editing === null ? 'fa-solid fa-plus' : 'fa-solid fa-check'" class="me-1" aria-hidden="true"></i>
                    {{ saving ? t('ai.engine.saving') : editing === null ? t('ai.engine.addButton') : t('ai.engine.save') }}
                </button>
            </div>
        </form>
    </dialog>
</template>

<style scoped>
/* Two fields side by side where there is room. */
.engine-dialog-pair {
    grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
}
</style>
