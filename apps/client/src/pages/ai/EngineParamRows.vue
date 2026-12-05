<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue';
import type { LlamaParam } from '@jarvis/api';
import type { PresetParseIssue } from '@jarvis/shared';
import type { ModelsText } from './common/models-text.ts';
import { applyParamsIni, blankHeader, blankParam, moveItem, paramsIni } from './common/llama-preset.ts';

// An engine model's settings (or the shared ones), edited in place, in one of two views of the same list (docs/engine-plugins.md):
// - Rows: a handle to drag the row (or move it with the arrow keys), the argument and its value, an On/Off button, and a
//   delete button. A header row separates groups of settings: a handle, its name, and a delete button.
// - Text: the same settings as lines (llama.cpp's INI for its models), as text. Applied as it is typed, while it reads.
// The words are the kind's (`text`), and the names offered as one types a setting's (`suggestions`): llama.cpp's for it.

const props = defineProps<{
    params: LlamaParam[];
    /** Issues by path, and where these rows sit in it (`global`, `models.0.params`). */
    issues: Record<string, string>;
    /** Missing files, by path in the same form. */
    warnings?: Record<string, string>;
    prefix: string;
    /** The dialog's words, the kind's own where it has them. */
    text: ModelsText;
    /** Settings offered as one types a name, with what each does. */
    suggestions?: readonly { key: string; hint: string }[];
}>();
/** The view, kept by the dialog so it stays as the person goes from model to model. */
const view = defineModel<'rows' | 'ini'>('view', { default: 'rows' });
/** Whether the INI text can't be read (and so isn't applied): the dialog won't save or leave it until it is fixed. */
const emit = defineEmits<{ invalid: [boolean] }>();

/** The suggestions' list, one per rows (a dialog shows the shared ones and a model's). */
const listId = useId();

const table = useTemplateRef<HTMLTableElement>('table');
const iniBox = useTemplateRef<HTMLTextAreaElement>('iniBox');

// The INI view.
const iniText = ref('');
const iniErrors = ref<PresetParseIssue[]>([]);
const iniWarnings = ref<PresetParseIssue[]>([]);
/** Rows was asked for while the text can't be read. */
const blocked = ref(false);

/** The issues and missing files under these rows, by the line the INI text shows them on (one row is one line). */
const rowNotes = computed(() => {
    const notes: { line: number; message: string; level: 'danger' | 'warning' }[] = [];
    const add = (source: Record<string, string> | undefined, level: 'danger' | 'warning') => {
        for (const [path, message] of Object.entries(source ?? {})) {
            const match = path.startsWith(`${props.prefix}.`) ? /^(\d+)\./.exec(path.slice(props.prefix.length + 1)) : null;
            if (match) notes.push({ line: Number(match[1]) + 1, message, level });
        }
    };
    add(props.issues, 'danger');
    add(props.warnings, 'warning');
    return notes.sort((a, b) => a.line - b.line);
});

function fillIni() {
    iniText.value = paramsIni(props.params);
    iniErrors.value = [];
    iniWarnings.value = [];
    blocked.value = false;
    emit('invalid', false);
}

// Opened in INI, or given a new list (the dialog reloads after a save): the text is written from the rows.
watch(
    [view, () => props.params],
    ([next]) => {
        if (next === 'ini') fillIni();
    },
    { immediate: true }
);

async function showView(next: 'rows' | 'ini') {
    if (next === view.value) return;
    if (next === 'rows' && iniErrors.value.length > 0) {
        blocked.value = true;
        await nextTick();
        iniBox.value?.focus();
        return;
    }
    blocked.value = false;
    view.value = next;
}

function iniEdited() {
    const edit = applyParamsIni(props.params, iniText.value);
    iniErrors.value = edit.errors;
    iniWarnings.value = edit.warnings;
    if (edit.errors.length === 0) blocked.value = false;
    emit('invalid', edit.errors.length > 0);
}

// Rows have no id of their own, and are moved: a key per row keeps each row's inputs with it.
const ids = new WeakMap<LlamaParam, number>();
let lastId = 0;
function rowKey(param: LlamaParam): number {
    let id = ids.get(param);
    if (id === undefined) ids.set(param, (id = ++lastId));
    return id;
}

/** After a change, puts the cursor in the last row's first field. */
async function focusLast() {
    await nextTick();
    const rows = table.value?.querySelectorAll('tbody tr');
    rows?.[rows.length - 1]?.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
}

function addSetting() {
    props.params.push(blankParam());
    void focusLast();
}

function addHeader() {
    props.params.push(blankHeader());
    void focusLast();
}

function remove(index: number) {
    props.params.splice(index, 1);
}

// Moving. Dragging the handle moves a row to where it is dropped; the arrow keys on a focused handle move it a place.
const dragFrom = ref<number | null>(null);
const dragOver = ref<number | null>(null);

function dragStart(event: DragEvent, index: number) {
    const transfer = event.dataTransfer;
    if (!transfer) return;
    transfer.effectAllowed = 'move';
    // Firefox starts a drag only when something is set.
    transfer.setData('text/plain', String(index));
    // The whole row follows the pointer, not just the handle.
    const row = (event.target as HTMLElement).closest('tr');
    if (row) transfer.setDragImage(row, 16, row.offsetHeight / 2);
    dragFrom.value = index;
}

function dragEnd() {
    dragFrom.value = null;
    dragOver.value = null;
}

/** Only a row of this list being dragged is accepted (not text or a file dragged in from elsewhere). */
function dragHover(event: DragEvent, index: number) {
    if (dragFrom.value === null) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    dragOver.value = index;
}

function drop(event: DragEvent, index: number) {
    if (dragFrom.value === null) return;
    event.preventDefault();
    moveItem(props.params, dragFrom.value, index);
    dragEnd();
}

async function keyMove(event: KeyboardEvent, index: number) {
    const to = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : null;
    if (to === null) return;
    event.preventDefault();
    if (!moveItem(props.params, index, to)) return;
    // The moved row's handle keeps the focus.
    await nextTick();
    table.value?.querySelectorAll<HTMLElement>('tbody tr .llama-handle')[to]?.focus();
}
</script>

<template>
    <div class="d-flex justify-content-end mb-2">
        <div class="btn-group" role="group" :aria-label="text('viewLabel')">
            <button
                v-for="option in ['rows', 'ini'] as const"
                :key="option"
                type="button"
                class="btn-sm"
                :class="view === option ? 'btn-solid theme-secondary' : 'btn-outline theme-secondary'"
                :aria-pressed="view === option"
                @click="showView(option)"
            >
                <i class="fa-solid me-1" :class="option === 'rows' ? 'fa-table-list' : 'fa-file-lines'" aria-hidden="true"></i>{{ option === 'rows' ? text('viewRows') : text('viewIni') }}
            </button>
        </div>
    </div>

    <!-- INI: these settings as the lines llama.cpp reads. -->
    <div v-if="view === 'ini'">
        <textarea
            ref="iniBox"
            v-model="iniText"
            class="form-control font-monospace text-sm llama-ini"
            :class="{ 'is-invalid': iniErrors.length > 0 }"
            :rows="Math.min(Math.max(params.length + 2, 8), 30)"
            spellcheck="false"
            :aria-label="text('viewIni')"
            @input="iniEdited"
        ></textarea>
        <p class="fg-2 text-xs mt-1 mb-0">{{ text('iniHint') }}</p>
        <p v-if="blocked" class="fg-danger text-sm mt-2 mb-0" role="alert">{{ text('fixIni') }}</p>
        <ul v-if="iniErrors.length > 0" class="fg-danger text-sm mt-2 mb-0 ps-3" role="alert">
            <li v-for="item in iniErrors" :key="`${item.line}-${item.message}`">{{ text('iniLine', { line: item.line }) }}: {{ item.message }}</li>
        </ul>
        <template v-else>
            <ul v-if="iniWarnings.length > 0" class="fg-warning text-sm mt-2 mb-0 ps-3">
                <li v-for="item in iniWarnings" :key="`${item.line}-${item.message}`">{{ text('iniLine', { line: item.line }) }}: {{ item.message }}</li>
            </ul>
            <ul v-if="rowNotes.length > 0" class="text-sm mt-2 mb-0 ps-3">
                <li v-for="item in rowNotes" :key="`${item.line}-${item.message}`" :class="`fg-${item.level}`">{{ text('iniLine', { line: item.line }) }}: {{ item.message }}</li>
            </ul>
        </template>
    </div>

    <template v-else>
        <datalist v-if="suggestions?.length" :id="listId">
            <option v-for="param in suggestions" :key="param.key" :value="param.key">{{ param.hint }}</option>
        </datalist>
        <table v-if="params.length > 0" ref="table" class="table table-sm table-borderless align-middle mb-2">
            <thead>
                <tr>
                    <th scope="col" style="width: 1%">
                        <span class="visually-hidden">{{ text('move') }}</span>
                    </th>
                    <th scope="col" class="text-sm fw-normal fg-2">{{ text('key') }}</th>
                    <th scope="col" class="text-sm fw-normal fg-2">{{ text('value') }}</th>
                    <th scope="col" class="text-sm fw-normal fg-2 text-center" style="width: 1%">{{ text('on') }}</th>
                    <th scope="col" style="width: 1%">
                        <span class="visually-hidden">{{ text('removeSetting') }}</span>
                    </th>
                </tr>
            </thead>
            <tbody>
                <tr
                    v-for="(param, index) in params"
                    :key="rowKey(param)"
                    :class="{
                        'llama-off': !param.header && !param.enabled,
                        'llama-dragging': dragFrom === index,
                        'llama-drop-above': dragFrom !== null && dragOver === index && dragFrom > index,
                        'llama-drop-below': dragFrom !== null && dragOver === index && dragFrom < index,
                        'bg-2': param.header
                    }"
                    @dragover="dragHover($event, index)"
                    @drop="drop($event, index)"
                >
                    <td>
                        <!-- A span, not a button: Firefox can't drag a button. -->
                        <span
                            class="btn-icon btn-sm llama-handle"
                            role="button"
                            tabindex="0"
                            draggable="true"
                            :aria-label="text('move')"
                            :title="text('moveHint')"
                            @dragstart="dragStart($event, index)"
                            @dragend="dragEnd"
                            @keydown="keyMove($event, index)"
                        >
                            <i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i>
                        </span>
                    </td>

                    <!-- A header: its name, across the argument and value columns. -->
                    <template v-if="param.header">
                        <td colspan="2">
                            <input
                                v-model="param.value"
                                type="text"
                                class="form-control form-control-sm fw-semibold"
                                :class="{ 'is-invalid': issues[`${prefix}.${index}.value`] }"
                                :placeholder="text('headerPlaceholder')"
                                :aria-label="text('headerLabel')"
                            />
                            <div v-if="issues[`${prefix}.${index}.value`]" class="fg-danger text-xs">{{ issues[`${prefix}.${index}.value`] }}</div>
                        </td>
                        <td></td>
                    </template>

                    <!-- A setting. -->
                    <template v-else>
                        <td>
                            <input
                                v-model="param.key"
                                type="text"
                                :list="suggestions?.length ? listId : undefined"
                                class="form-control form-control-sm font-monospace"
                                :class="{ 'is-invalid': issues[`${prefix}.${index}.key`] }"
                                :placeholder="text('keyPlaceholder')"
                                :aria-label="text('key')"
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
                                :placeholder="text('valuePlaceholder')"
                                :aria-label="text('value')"
                                spellcheck="false"
                            />
                            <div v-if="issues[`${prefix}.${index}.value`]" class="fg-danger text-xs">{{ issues[`${prefix}.${index}.value`] }}</div>
                            <div v-else-if="warnings?.[`${prefix}.${index}.value`]" class="fg-warning text-xs">{{ warnings[`${prefix}.${index}.value`] }}</div>
                        </td>
                        <td class="text-center">
                            <button
                                type="button"
                                class="btn-sm text-nowrap llama-toggle"
                                :class="param.enabled ? 'btn-solid theme-success' : 'btn-outline theme-secondary'"
                                :aria-pressed="param.enabled"
                                :title="param.enabled ? text('toggleOnHint') : text('toggleOffHint')"
                                @click="param.enabled = !param.enabled"
                            >
                                <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ param.enabled ? text('toggleOn') : text('toggleOff') }}
                            </button>
                        </td>
                    </template>

                    <td>
                        <button type="button" class="btn-icon btn-sm" :aria-label="text('removeSetting')" :title="text('removeSetting')" @click="remove(index)">
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                    </td>
                </tr>
            </tbody>
        </table>
        <div class="d-flex gap-2 flex-wrap">
            <button type="button" class="btn-outline theme-secondary btn-sm" @click="addSetting"><i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ text('addSetting') }}</button>
            <button type="button" class="btn-outline theme-secondary btn-sm" @click="addHeader"><i class="fa-solid fa-heading me-1" aria-hidden="true"></i>{{ text('addHeader') }}</button>
        </div>
    </template>
</template>

<style scoped>
/* Bootstrap has no class for a drag handle, a row being dragged, or a drop line. */
.llama-handle {
    cursor: grab;
}
.llama-handle:active {
    cursor: grabbing;
}
.llama-dragging {
    opacity: 0.4;
}
/*
 * A setting that is off: the whole row faded so it's obvious. It is still there and editable, and comes back only while
 * a text box in it has the focus (not when its On/Off button was just clicked, which would leave it half faded).
 */
.llama-off {
    opacity: 0.35;
}
.llama-off:has(input:focus) {
    opacity: 0.75;
}
.llama-drop-above > td {
    box-shadow: inset 0 2px 0 var(--bs-primary, #0d6efd);
}
.llama-drop-below > td {
    box-shadow: inset 0 -2px 0 var(--bs-primary, #0d6efd);
}
/* Source text: no wrapping, scrolls sideways. */
.llama-ini {
    white-space: pre;
    overflow: auto;
}
/* The same width On or Off, so the column doesn't shift when a setting is switched. */
.llama-toggle {
    min-width: 4.75rem;
}
</style>
