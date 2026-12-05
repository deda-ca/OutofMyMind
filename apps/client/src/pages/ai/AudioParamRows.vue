<script setup lang="ts">
import { nextTick, useTemplateRef } from 'vue';
import type { AudioParam } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { blankAudioParam } from './common/audio-preset.ts';

// An audio.cpp model's settings (or the server's), edited in place: the key, its value, an On/Off button and a delete
// button. A JSON object has neither comments nor an order that matters, so there are no headers and no moving, as in the
// models dialog’s rows (EngineParamRows.vue).

const props = defineProps<{
    params: AudioParam[];
    /** The keys offered while typing one: `{ key, hint }`. */
    suggestions: readonly { key: string; hint: string }[];
    /** Issues by path, and where these rows sit in it (`global`, `models.0.params`). */
    issues: Record<string, string>;
    /** Missing files, by path in the same form. */
    warnings?: Record<string, string>;
    prefix: string;
    /** An id for the list of suggestions: unique on the page. */
    listId: string;
}>();

const table = useTemplateRef<HTMLTableElement>('table');

// Rows have no id of their own: a key per row keeps each row's inputs with it when one is removed.
const ids = new WeakMap<AudioParam, number>();
let lastId = 0;
function rowKey(param: AudioParam): number {
    let id = ids.get(param);
    if (id === undefined) ids.set(param, (id = ++lastId));
    return id;
}

/** After adding a row, puts the cursor in its key. */
async function add() {
    props.params.push(blankAudioParam());
    await nextTick();
    const rows = table.value?.querySelectorAll('tbody tr');
    rows?.[rows.length - 1]?.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
}
</script>

<template>
    <datalist :id="listId">
        <option v-for="item in suggestions" :key="item.key" :value="item.key">{{ item.hint }}</option>
    </datalist>
    <table v-if="params.length > 0" ref="table" class="table table-sm table-borderless align-middle mb-2">
        <thead>
            <tr>
                <th scope="col" class="text-sm fw-normal fg-2">{{ t('ai.audio.key') }}</th>
                <th scope="col" class="text-sm fw-normal fg-2">{{ t('ai.audio.value') }}</th>
                <th scope="col" class="text-sm fw-normal fg-2 text-center" style="width: 1%">{{ t('ai.models.on') }}</th>
                <th scope="col" style="width: 1%">
                    <span class="visually-hidden">{{ t('ai.models.removeSetting') }}</span>
                </th>
            </tr>
        </thead>
        <tbody>
            <tr v-for="(param, index) in params" :key="rowKey(param)" :class="{ 'audio-off': !param.enabled }">
                <td>
                    <input
                        v-model="param.key"
                        type="text"
                        :list="listId"
                        class="form-control form-control-sm font-monospace"
                        :class="{ 'is-invalid': issues[`${prefix}.${index}.key`] }"
                        :placeholder="t('ai.audio.keyPlaceholder')"
                        :aria-label="t('ai.audio.key')"
                        spellcheck="false"
                    />
                    <div v-if="issues[`${prefix}.${index}.key`]" class="fg-danger text-xs">{{ issues[`${prefix}.${index}.key`] }}</div>
                </td>
                <td>
                    <input
                        v-model="param.value"
                        type="text"
                        class="form-control form-control-sm font-monospace"
                        :class="{ 'is-invalid': issues[`${prefix}.${index}.value`] }"
                        :placeholder="t('ai.models.valuePlaceholder')"
                        :aria-label="t('ai.audio.value')"
                        spellcheck="false"
                    />
                    <div v-if="issues[`${prefix}.${index}.value`]" class="fg-danger text-xs">{{ issues[`${prefix}.${index}.value`] }}</div>
                    <div v-else-if="warnings?.[`${prefix}.${index}.value`]" class="fg-warning text-xs">{{ warnings[`${prefix}.${index}.value`] }}</div>
                </td>
                <td class="text-center">
                    <button
                        type="button"
                        class="btn-sm text-nowrap audio-toggle"
                        :class="param.enabled ? 'btn-solid theme-success' : 'btn-outline theme-secondary'"
                        :aria-pressed="param.enabled"
                        :title="param.enabled ? t('ai.audio.toggleOnHint') : t('ai.audio.toggleOffHint')"
                        @click="param.enabled = !param.enabled"
                    >
                        <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ param.enabled ? t('ai.models.toggleOn') : t('ai.models.toggleOff') }}
                    </button>
                </td>
                <td>
                    <button type="button" class="btn-icon btn-sm" :aria-label="t('ai.models.removeSetting')" :title="t('ai.models.removeSetting')" @click="params.splice(index, 1)">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                </td>
            </tr>
        </tbody>
    </table>
    <button type="button" class="btn-outline theme-secondary btn-sm" @click="add"><i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('ai.models.addSetting') }}</button>
</template>

<style scoped>
/* A setting that is off: the whole row faded, still there and editable (as in the llama.cpp rows). */
.audio-off {
    opacity: 0.35;
}
.audio-off:has(input:focus) {
    opacity: 0.75;
}
/* The same width On or Off, so the column doesn't shift when a setting is switched. */
.audio-toggle {
    min-width: 4.75rem;
}
</style>
