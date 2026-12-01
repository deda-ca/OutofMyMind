<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import type { TodoList } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t } from '../../i18n/index.ts';

/**
 * A list's settings (docs/todos.md, The To-do screen): its name and icon, whether it is in the master, and its headings
 * (rename, reorder, delete, add). Clear done and Delete list act at once, after asking.
 */
/** `changed`: saved or cleared. `deleted`: the list is gone; the page goes to the master. */
const emit = defineEmits<{ changed: []; deleted: [] }>();

interface Draft {
    name: string;
    icon: string;
    inMaster: boolean;
    headings: { _id?: number; name: string }[];
}

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const list = ref<TodoList | null>(null);
const draft = ref<Draft | null>(null);
const baseline = ref('');
const newHeading = ref('');
const error = ref('');
const note = ref('');
const busy = ref(false);

const canSave = computed(() => draft.value !== null && JSON.stringify(draft.value) !== baseline.value && draft.value.name.trim() !== '' && !busy.value);

function open(item: TodoList): void {
    list.value = item;
    draft.value = { name: item.name, icon: item.icon, inMaster: item.inMaster, headings: item.headings.map((heading) => ({ _id: heading._id, name: heading.name })) };
    baseline.value = JSON.stringify(draft.value);
    newHeading.value = '';
    error.value = '';
    note.value = '';
    dialog.value?.showModal();
}

defineExpose({ open });

function close(): void {
    dialog.value?.close();
}

function addHeading(): void {
    const name = newHeading.value.trim();
    if (!name || !draft.value) return;
    draft.value.headings.push({ name });
    newHeading.value = '';
}

function move(at: number, by: number): void {
    const headings = draft.value!.headings;
    const [heading] = headings.splice(at, 1);
    headings.splice(at + by, 0, heading!);
}

async function run(action: () => Promise<void>): Promise<void> {
    busy.value = true;
    error.value = '';
    try {
        await action();
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = false;
    }
}

function save(): void {
    if (!canSave.value || !list.value || !draft.value) return;
    const id = list.value._id;
    const value = draft.value;
    void run(async () => {
        await api.todo.updateList(id, {
            name: value.name.trim(),
            icon: value.icon.trim(),
            inMaster: value.inMaster,
            headings: value.headings.filter((heading) => heading.name.trim()).map((heading) => ({ ...heading, name: heading.name.trim() }))
        });
        emit('changed');
        close();
    });
}

function clearDone(): void {
    if (!list.value || !window.confirm(t('assistant.todoListDialog.clearDoneConfirm', { name: list.value.name }))) return;
    const id = list.value._id;
    void run(async () => {
        const { deleted } = await api.todo.clearDone(id);
        note.value = t('assistant.todoListDialog.cleared', { count: deleted });
        emit('changed');
    });
}

function remove(): void {
    if (!list.value || !window.confirm(t('assistant.todoListDialog.deleteListConfirm', { name: list.value.name, count: list.value.open }))) return;
    const id = list.value._id;
    void run(async () => {
        await api.todo.deleteList(id);
        emit('deleted');
        close();
    });
}
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-scrollable todo-list-dialog" aria-labelledby="todo-list-dialog-title" @cancel.prevent="close">
        <div class="dialog-header">
            <h2 id="todo-list-dialog-title" class="dialog-title h5">{{ t('assistant.todoListDialog.title') }}</h2>
            <button type="button" class="btn-close" :aria-label="t('assistant.todoListDialog.close')" @click="close"></button>
        </div>

        <form v-if="draft" class="dialog-body d-grid gap-3" @submit.prevent="save">
            <div class="d-flex gap-3">
                <div class="icon-field">
                    <label class="form-label text-sm" for="todo-list-icon">{{ t('assistant.todoListDialog.icon') }}</label>
                    <input id="todo-list-icon" v-model="draft.icon" class="form-control text-center" maxlength="16" placeholder="🏠" />
                </div>
                <div class="flex-grow-1 min-w-0">
                    <label class="form-label text-sm" for="todo-list-name">{{ t('assistant.todoListDialog.name') }}</label>
                    <input id="todo-list-name" v-model="draft.name" class="form-control" maxlength="60" required />
                </div>
            </div>

            <label class="d-flex align-items-center gap-2">
                <input v-model="draft.inMaster" type="checkbox" class="check" />
                <span>{{ t('assistant.todoListDialog.inMaster') }}</span>
            </label>

            <fieldset>
                <legend class="form-label text-sm">{{ t('assistant.todoListDialog.headings') }}</legend>
                <p v-if="!draft.headings.length" class="text-sm fg-2 mb-2">{{ t('assistant.todoListDialog.noHeadings') }}</p>
                <ul class="list-unstyled d-grid gap-1 mb-2">
                    <li v-for="(heading, at) in draft.headings" :key="heading._id ?? `new-${at}`" class="d-flex align-items-center gap-1">
                        <input v-model="heading.name" class="form-control form-control-sm" maxlength="80" :aria-label="t('assistant.todoListDialog.headingName')" />
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :disabled="at === 0"
                            :title="t('assistant.todoListDialog.moveUp', { name: heading.name })"
                            :aria-label="t('assistant.todoListDialog.moveUp', { name: heading.name })"
                            @click="move(at, -1)"
                        >
                            <i class="fa-solid fa-arrow-up" aria-hidden="true"></i>
                        </button>
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :disabled="at === draft.headings.length - 1"
                            :title="t('assistant.todoListDialog.moveDown', { name: heading.name })"
                            :aria-label="t('assistant.todoListDialog.moveDown', { name: heading.name })"
                            @click="move(at, 1)"
                        >
                            <i class="fa-solid fa-arrow-down" aria-hidden="true"></i>
                        </button>
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :title="t('assistant.todoListDialog.removeHeading', { name: heading.name })"
                            :aria-label="t('assistant.todoListDialog.removeHeading', { name: heading.name })"
                            @click="draft.headings.splice(at, 1)"
                        >
                            <i class="fa-solid fa-trash" aria-hidden="true"></i>
                        </button>
                    </li>
                </ul>
                <input
                    v-model="newHeading"
                    class="form-control form-control-sm"
                    maxlength="80"
                    :placeholder="t('assistant.todoListDialog.addHeading')"
                    :aria-label="t('assistant.todo.addHeadingLabel')"
                    @keydown.enter.prevent="addHeading"
                    @blur="addHeading"
                />
                <div class="form-text text-xs">{{ t('assistant.todoListDialog.headingsHint') }}</div>
            </fieldset>
            <p v-if="note" class="text-sm fg-2 mb-0" role="status">{{ note }}</p>
        </form>

        <div class="dialog-footer flex-wrap">
            <button type="button" class="btn-outline theme-danger" :disabled="busy" @click="remove">
                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('assistant.todoListDialog.deleteList') }}
            </button>
            <button type="button" class="btn-outline theme-secondary" :disabled="busy" @click="clearDone">
                <i class="fa-solid fa-broom me-1" aria-hidden="true"></i>{{ t('assistant.todoListDialog.clearDone') }}
            </button>
            <span class="me-auto text-sm fg-danger" role="status">{{ error }}</span>
            <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('assistant.todoListDialog.cancel') }}</button>
            <button type="button" class="btn-solid theme-primary" :disabled="!canSave" @click="save">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('assistant.todoListDialog.save') }}
            </button>
        </div>
    </dialog>
</template>

<style scoped>
.icon-field {
    width: 5rem;
}

/* At the top of the screen, as the other dialogs. */
.todo-list-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
