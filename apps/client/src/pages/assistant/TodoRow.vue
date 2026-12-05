<script setup lang="ts">
import { computed } from 'vue';
import type { Todo } from '@jarvis/api';
import type { TodoStage } from '@jarvis/shared';
import { t } from '../../i18n/index.ts';
import { PRIORITY_ICON, PRIORITY_LABEL, dueText, estimateLabel, stageLabel } from './common/todo.ts';

/**
 * One to-do on the To-do screen (docs/todos.md): its box, its title (a click selects it, for the bubble: docs/bubble.md,
 * Selecting), and what it carries: where it is (in the master), its due day and priority, a notes mark after the title, and its steps listed under it. The pencil opens
 * it (as a double click does); the pencil and the pin show on hover or when selected, and the pin always when pinned.
 * Its stage, when it is in one, is a badge (docs/todos.md, Stages), and its estimate after it. The `menu` slot is its
 * Move menu (docs/todos.md, Dragging: the way without the mouse). A row is dragged by the page, through its attributes.
 */
const props = defineProps<{ todo: Todo; today: string; where?: string; busy?: boolean; selected?: boolean; stage?: TodoStage | null }>();
/** `done`: the box was ticked or unticked. `pin`: pinned or unpinned. `select`: the title was clicked. `open`: the pencil (or a double click). */
const emit = defineEmits<{ done: [done: boolean]; pin: [pinned: boolean]; select: []; open: [] }>();

const due = computed(() => (props.todo.due ? dueText(props.todo.due, props.today) : null));
</script>

<template>
    <li class="list-group-item todo-row" :class="{ 'is-done': todo.done, 'is-pinned': todo.pinned, 'is-selected': selected }">
        <input
            type="checkbox"
            class="check todo-check"
            :checked="todo.done"
            :disabled="busy"
            :aria-label="todo.done ? t('assistant.todo.markOpen', { name: todo.title }) : t('assistant.todo.markDone', { name: todo.title })"
            @change="emit('done', ($event.target as HTMLInputElement).checked)"
        />
        <div class="flex-grow-1 min-w-0">
            <button type="button" class="todo-open text-start w-100" :aria-pressed="selected ?? false" @click="emit('select')" @dblclick="emit('open')">
                <span class="todo-title">
                    <i v-if="PRIORITY_ICON[todo.priority] && !todo.done" :class="PRIORITY_ICON[todo.priority]" class="me-1" :title="t(PRIORITY_LABEL[todo.priority])" aria-hidden="true"></i
                    ><span class="visually-hidden">{{ t(PRIORITY_LABEL[todo.priority]) }}: </span>{{ todo.title
                    }}<span v-if="todo.notes" class="d-inline-block fg-2 text-xs ms-2" :title="t('assistant.todo.notesTitle')"
                        ><i class="fa-regular fa-note-sticky" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.todo.notesTitle') }}</span></span
                    >
                </span>
                <span v-if="where || due || todo.master !== 'auto' || (stage && !todo.done) || todo.estimate" class="d-flex flex-wrap align-items-center gap-2 text-xs fg-2 mt-1">
                    <span v-if="where" class="todo-where">{{ where }}</span>
                    <span v-if="stage && !todo.done" class="badge theme-info" :title="t('assistant.todo.inStage', { name: stage.name })"
                        ><i class="fa-solid fa-table-columns me-1" aria-hidden="true"></i>{{ stageLabel(stage) }}</span
                    >
                    <span v-if="todo.estimate && !todo.done" :title="t('assistant.todo.estimateTitle')">{{ estimateLabel(todo.estimate) }}</span>
                    <span v-if="due && !todo.done" class="badge" :class="due.overdue ? 'theme-danger' : due.soon ? 'theme-warning' : 'theme-secondary'">
                        <i class="fa-regular fa-calendar me-1" aria-hidden="true"></i>{{ due.text }}
                    </span>
                    <span v-if="todo.master === 'hide'"><i class="fa-solid fa-eye-slash me-1" aria-hidden="true"></i>{{ t('assistant.todo.offMaster') }}</span>
                    <span v-else-if="todo.master === 'show'"><i class="fa-solid fa-star me-1" aria-hidden="true"></i>{{ t('assistant.todo.onMaster') }}</span>
                </span>
            </button>
            <ul v-if="todo.steps.length" class="todo-steps text-sm fg-2" :aria-label="t('assistant.todoDialog.steps')">
                <li v-for="(step, index) in todo.steps" :key="index" class="todo-step" :class="{ 'is-step-done': step.done }">
                    <i :class="step.done ? 'fa-regular fa-square-check' : 'fa-regular fa-square'" class="me-2" aria-hidden="true"></i
                    ><span v-if="step.done" class="visually-hidden">{{ t('assistant.todo.stepIsDone') }}: </span>{{ step.title }}
                </li>
            </ul>
        </div>
        <slot name="menu" />
        <button type="button" class="btn-text btn-icon btn-sm todo-edit" :title="t('assistant.todo.edit')" :aria-label="t('assistant.todo.editTodo', { name: todo.title })" @click="emit('open')">
            <i class="fa-solid fa-pen" aria-hidden="true"></i>
        </button>
        <button
            v-if="!todo.done"
            type="button"
            class="btn-text btn-icon btn-sm todo-pin"
            :disabled="busy"
            :aria-pressed="todo.pinned"
            :title="todo.pinned ? t('assistant.todo.unpin') : t('assistant.todo.pin')"
            :aria-label="todo.pinned ? t('assistant.todo.unpin') : t('assistant.todo.pin')"
            @click="emit('pin', !todo.pinned)"
        >
            <i class="fa-solid fa-thumbtack" :class="{ 'fg-2': !todo.pinned }" aria-hidden="true"></i>
        </button>
    </li>
</template>

<style scoped>
.todo-row {
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    padding: 0.5rem 0.75rem 0.5rem 1.5rem;
    border: 0;
}

.todo-check {
    margin-top: 0.2rem;
    flex-shrink: 0;
}

.todo-open {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    cursor: pointer;
}

.todo-title {
    overflow-wrap: anywhere;
}

/* The steps: under the title, indented past it and a size smaller, so they read as part of the to-do. */
.todo-steps {
    list-style: none;
    margin: 0.25rem 0 0;
    padding-left: 1.25rem;
}

.todo-step {
    overflow-wrap: anywhere;
}

.is-step-done,
.is-done .todo-step {
    text-decoration: line-through;
}

.is-done .todo-title {
    text-decoration: line-through;
    color: var(--bs-fg-2);
}

.is-pinned {
    box-shadow: inset 3px 0 0 var(--bs-primary-bg);
}

.todo-where {
    font-weight: 600;
}

/* Selected for the bubble: what "this" means when talking to Jarvis. */
.is-selected {
    background: var(--bs-bg-3);
    outline: 2px solid var(--bs-primary-bg);
    outline-offset: -2px;
}

/* The pencil, the pin and the Move menu show on hover, focus or when selected, the pin always when pinned (and all on touch screens, which have no hover). */
.todo-pin,
.todo-edit,
.todo-row :slotted(.todo-menu) {
    opacity: 0;
}

.is-pinned .todo-pin,
.is-selected .todo-pin,
.is-selected .todo-edit,
.todo-row.is-selected :slotted(.todo-menu),
.todo-row:hover .todo-pin,
.todo-row:hover .todo-edit,
.todo-row:hover :slotted(.todo-menu),
.todo-row:focus-within .todo-pin,
.todo-row:focus-within .todo-edit,
.todo-row:focus-within :slotted(.todo-menu) {
    opacity: 1;
}

@media (hover: none) {
    .todo-pin,
    .todo-edit,
    .todo-row :slotted(.todo-menu) {
        opacity: 1;
    }
}

/* Dragged (docs/todos.md, Dragging): where it would land is a line above or below a row. */
.todo-row[draggable='true'] {
    cursor: grab;
}

.todo-row.drop-before {
    box-shadow: inset 0 2px 0 var(--bs-primary-bg);
}

.todo-row.drop-after {
    box-shadow: inset 0 -2px 0 var(--bs-primary-bg);
}
</style>
