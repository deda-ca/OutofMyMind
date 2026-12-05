<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import { RouterLink } from 'vue-router';
import type { Todo, TodoList, TodoStep, TodoUpdate } from '@jarvis/api';
import { estimateText, parseEstimate, type TodoPriority, type TodoStage } from '@jarvis/shared';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t } from '../../i18n/index.ts';
import { whenText } from './common/notification.ts';
import { DUE_CHOICES, DUE_CHOICE_LABEL, PRIORITY_LABEL, TODO_PRIORITIES, choiceOf, dueOf, stageLabel, stageOf, type DueChoice } from './common/todo.ts';

/**
 * A to-do opened (docs/todos.md, The To-do screen): its title, notes and steps, due day, priority, pin, its place in the
 * master, and its list and heading (to move it); its stage, the stage's note and its estimate (docs/todos.md, Stages);
 * who made it and when. Delete is here too.
 */
const props = defineProps<{ lists: TodoList[]; today: string; stages: TodoStage[] }>();
/** `changed`: saved or deleted; the page reloads. */
const emit = defineEmits<{ changed: [] }>();

interface Draft {
    title: string;
    notes: string;
    steps: TodoStep[];
    dueChoice: DueChoice;
    dueDate: string;
    priority: TodoPriority;
    pinned: boolean;
    master: Todo['master'];
    listId: number;
    headingId: number | null;
    /** A stage's id, or '' for none. */
    stage: string;
    stageNote: string;
    /** As typed: "2 h", "30 min". */
    estimate: string;
}

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const todo = ref<Todo | null>(null);
const draft = ref<Draft | null>(null);
const baseline = ref('');
const newStep = ref('');
const error = ref('');
const busy = ref(false);

const changed = computed(() => draft.value !== null && JSON.stringify(draft.value) !== baseline.value);
/** The estimate typed, in minutes: null for none, `undefined` when it can't be read. */
const estimate = computed<number | null | undefined>(() => {
    try {
        return parseEstimate(draft.value?.estimate ?? '');
    } catch {
        return undefined;
    }
});
const canSave = computed(() => changed.value && !!draft.value?.title.trim() && !busy.value && (draft.value.dueChoice !== 'date' || draft.value.dueDate !== '') && estimate.value !== undefined);
const headings = computed(() => props.lists.find((list) => list._id === draft.value?.listId)?.headings ?? []);

/** Opens the dialog on a to-do. */
function open(item: Todo): void {
    todo.value = item;
    const { choice, date } = choiceOf(item.due, props.today);
    draft.value = {
        title: item.title,
        notes: item.notes,
        steps: item.steps.map((step) => ({ ...step })),
        dueChoice: choice,
        dueDate: date,
        priority: item.priority,
        pinned: item.pinned,
        master: item.master,
        listId: item.listId,
        headingId: item.headingId,
        stage: stageOf(item, props.stages)?.id ?? '',
        stageNote: item.stageNote,
        estimate: item.estimate ? estimateText(item.estimate) : ''
    };
    baseline.value = JSON.stringify(draft.value);
    newStep.value = '';
    error.value = '';
    dialog.value?.showModal();
}

defineExpose({ open });

function close(): void {
    dialog.value?.close();
}

/** A new list: no heading there yet. */
function moveTo(listId: number): void {
    if (!draft.value) return;
    draft.value.listId = listId;
    draft.value.headingId = null;
}

function addStep(): void {
    const title = newStep.value.trim();
    if (!title || !draft.value || draft.value.steps.length >= 50) return;
    draft.value.steps.push({ title, done: false });
    newStep.value = '';
}

/** What changed, as an update: only those fields. */
function update(): TodoUpdate {
    const before = JSON.parse(baseline.value) as Draft;
    const now = draft.value!;
    const out: TodoUpdate = {};
    if (now.title.trim() !== before.title) out.title = now.title.trim();
    if (now.notes !== before.notes) out.notes = now.notes;
    if (JSON.stringify(now.steps) !== JSON.stringify(before.steps)) out.steps = now.steps.filter((step) => step.title.trim()).map((step) => ({ title: step.title.trim(), done: step.done }));
    if (now.dueChoice !== before.dueChoice || now.dueDate !== before.dueDate) out.due = dueOf(now.dueChoice, props.today, now.dueDate);
    if (now.priority !== before.priority) out.priority = now.priority;
    if (now.pinned !== before.pinned) out.pinned = now.pinned;
    if (now.master !== before.master) out.master = now.master;
    if (now.listId !== before.listId) out.listId = now.listId;
    if (now.headingId !== before.headingId || now.listId !== before.listId) out.headingId = now.headingId;
    if (now.stage !== before.stage) out.stage = now.stage || null;
    if (now.stage && (now.stageNote !== before.stageNote || now.stage !== before.stage)) out.stageNote = now.stageNote.trim();
    if (now.estimate !== before.estimate) out.estimate = estimate.value ?? null;
    return out;
}

async function run(action: () => Promise<unknown>): Promise<void> {
    busy.value = true;
    error.value = '';
    try {
        await action();
        emit('changed');
        close();
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = false;
    }
}

function save(): void {
    if (!canSave.value || !todo.value) return;
    const id = todo.value._id;
    void run(() => api.todo.update(id, update()));
}

function remove(): void {
    if (!todo.value || !window.confirm(t('assistant.todoDialog.deleteConfirm', { name: todo.value.title }))) return;
    const id = todo.value._id;
    void run(() => api.todo.delete(id));
}

/** Who made it and when, in words. */
const madeText = computed(() => {
    const item = todo.value;
    if (!item) return '';
    const at = whenText(item.createdAt);
    if (item.createdBy.kind === 'conversation') return t('assistant.todoDialog.madeConversation', { at });
    if (item.createdBy.kind === 'import') return t('assistant.todoDialog.madeImport', { at });
    return t('assistant.todoDialog.madeScreen', { at });
});
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-lg dialog-scrollable todo-dialog" aria-labelledby="todo-dialog-title" @cancel.prevent="close">
        <div class="dialog-header">
            <h2 id="todo-dialog-title" class="dialog-title h5">{{ t('assistant.todoDialog.title') }}</h2>
            <button type="button" class="btn-close" :aria-label="t('assistant.todoDialog.close')" @click="close"></button>
        </div>

        <form v-if="draft && todo" class="dialog-body d-grid gap-3" @submit.prevent="save">
            <div>
                <label class="form-label text-sm" for="todo-title">{{ t('assistant.todoDialog.name') }}</label>
                <input id="todo-title" v-model="draft.title" class="form-control" maxlength="200" required />
            </div>

            <div class="d-flex flex-wrap gap-3">
                <div class="field">
                    <label class="form-label text-sm" for="todo-due">{{ t('assistant.todoDialog.due') }}</label>
                    <select id="todo-due" v-model="draft.dueChoice" class="form-control">
                        <option v-for="choice in DUE_CHOICES" :key="choice" :value="choice">{{ t(DUE_CHOICE_LABEL[choice]) }}</option>
                    </select>
                </div>
                <div v-if="draft.dueChoice === 'date'" class="field">
                    <label class="form-label text-sm" for="todo-due-date">{{ t('assistant.todoDialog.dueDate') }}</label>
                    <input id="todo-due-date" v-model="draft.dueDate" type="date" class="form-control" required />
                </div>
                <div class="field">
                    <label class="form-label text-sm" for="todo-priority">{{ t('assistant.todoDialog.priority') }}</label>
                    <select id="todo-priority" v-model="draft.priority" class="form-control">
                        <option v-for="priority in TODO_PRIORITIES" :key="priority" :value="priority">{{ t(PRIORITY_LABEL[priority]) }}</option>
                    </select>
                </div>
            </div>

            <fieldset>
                <legend class="form-label text-sm">{{ t('assistant.todoDialog.steps') }}</legend>
                <ul class="list-unstyled d-grid gap-1 mb-2">
                    <li v-for="(step, at) in draft.steps" :key="at" class="d-flex align-items-center gap-2">
                        <input v-model="step.done" type="checkbox" class="check" :aria-label="t('assistant.todoDialog.stepDone', { name: step.title })" />
                        <input v-model="step.title" class="form-control form-control-sm" maxlength="200" :class="{ 'text-decoration-line-through fg-2': step.done }" />
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :title="t('assistant.todoDialog.removeStep', { name: step.title })"
                            :aria-label="t('assistant.todoDialog.removeStep', { name: step.title })"
                            @click="draft.steps.splice(at, 1)"
                        >
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                    </li>
                </ul>
                <input
                    v-model="newStep"
                    class="form-control form-control-sm"
                    maxlength="200"
                    :placeholder="t('assistant.todoDialog.addStep')"
                    :aria-label="t('assistant.todoDialog.addStepLabel')"
                    @keydown.enter.prevent="addStep"
                    @blur="addStep"
                />
            </fieldset>

            <div>
                <label class="form-label text-sm" for="todo-notes">{{ t('assistant.todoDialog.notes') }}</label>
                <textarea id="todo-notes" v-model="draft.notes" class="form-control" rows="3" maxlength="4000"></textarea>
            </div>

            <div class="d-flex flex-wrap gap-3">
                <div class="field">
                    <label class="form-label text-sm" for="todo-list">{{ t('assistant.todoDialog.list') }}</label>
                    <select id="todo-list" :value="draft.listId" class="form-control" @change="moveTo(Number(($event.target as HTMLSelectElement).value))">
                        <option v-for="list in lists" :key="list._id" :value="list._id">{{ list.icon ? `${list.icon} ` : '' }}{{ list.name }}</option>
                    </select>
                </div>
                <div class="field">
                    <label class="form-label text-sm" for="todo-heading">{{ t('assistant.todoDialog.heading') }}</label>
                    <select id="todo-heading" v-model="draft.headingId" class="form-control">
                        <option :value="null">{{ t('assistant.todo.noHeading') }}</option>
                        <option v-for="heading in headings" :key="heading._id" :value="heading._id">{{ heading.name }}</option>
                    </select>
                </div>
                <div class="field">
                    <label class="form-label text-sm" for="todo-master">{{ t('assistant.todoDialog.master') }}</label>
                    <select id="todo-master" v-model="draft.master" class="form-control">
                        <option value="auto">{{ t('assistant.todoDialog.masterAuto') }}</option>
                        <option value="show">{{ t('assistant.todoDialog.masterShow') }}</option>
                        <option value="hide">{{ t('assistant.todoDialog.masterHide') }}</option>
                    </select>
                </div>
            </div>

            <div class="d-flex flex-wrap gap-3">
                <div class="field">
                    <label class="form-label text-sm" for="todo-stage">{{ t('assistant.todoDialog.stage') }}</label>
                    <select id="todo-stage" v-model="draft.stage" class="form-control" :disabled="todo.done">
                        <option value="">{{ t('assistant.todoDialog.noStage') }}</option>
                        <option v-for="stage in stages" :key="stage.id" :value="stage.id">{{ stageLabel(stage) }}</option>
                    </select>
                </div>
                <div v-if="draft.stage" class="field field-wide">
                    <label class="form-label text-sm" for="todo-stage-note">{{ t('assistant.todoDialog.stageNote') }}</label>
                    <input id="todo-stage-note" v-model="draft.stageNote" class="form-control" maxlength="300" :placeholder="t('assistant.todoDialog.stageNotePlaceholder')" />
                </div>
                <div class="field">
                    <label class="form-label text-sm" for="todo-estimate">{{ t('assistant.todoDialog.estimate') }}</label>
                    <input
                        id="todo-estimate"
                        v-model="draft.estimate"
                        class="form-control"
                        maxlength="40"
                        :placeholder="t('assistant.todoDialog.estimatePlaceholder')"
                        :class="{ 'is-invalid': estimate === undefined }"
                        :aria-invalid="estimate === undefined"
                        aria-describedby="todo-estimate-hint"
                    />
                    <div id="todo-estimate-hint" class="form-text text-xs">{{ estimate === undefined ? t('assistant.todoDialog.estimateInvalid') : t('assistant.todoDialog.estimateHint') }}</div>
                </div>
            </div>

            <label class="d-flex align-items-center gap-2">
                <input v-model="draft.pinned" type="checkbox" class="check" :disabled="todo.done" />
                <span>{{ t('assistant.todoDialog.pinned') }}</span>
            </label>

            <div class="text-xs fg-2 d-grid gap-1">
                <span
                    >{{ madeText }}
                    <RouterLink v-if="todo.createdBy.kind === 'conversation' && todo.createdBy.id" :to="{ name: 'assistant-conversation', params: { id: todo.createdBy.id } }">{{
                        t('assistant.todoDialog.openConversation')
                    }}</RouterLink></span
                >
                <span v-if="todo.updatedAt !== todo.createdAt">{{ t('assistant.todoDialog.changed', { at: whenText(todo.updatedAt) }) }}</span>
                <span v-if="todo.doneAt">{{ t('assistant.todoDialog.doneAt', { at: whenText(todo.doneAt) }) }}</span>
            </div>
        </form>

        <div class="dialog-footer flex-wrap">
            <button type="button" class="btn-outline theme-danger" :disabled="busy" @click="remove">
                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('assistant.todoDialog.delete') }}
            </button>
            <span class="me-auto text-sm fg-danger" role="status">{{ error }}</span>
            <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('assistant.todoDialog.cancel') }}</button>
            <button type="button" class="btn-solid theme-primary" :disabled="!canSave" @click="save">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('assistant.todoDialog.save') }}
            </button>
        </div>
    </dialog>
</template>

<style scoped>
.field {
    flex: 1 1 10rem;
}

.field-wide {
    flex-basis: 16rem;
}

/* At the top of the screen, as the other dialogs. */
.todo-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
