<script setup lang="ts">
import { computed } from 'vue';
import type { Todo } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { PRIORITY_ICON, PRIORITY_LABEL, dueText, stepsText } from './common/todo.ts';

/**
 * One to-do on the To-do screen (docs/todos.md): its box, its title (which opens it), and what it carries: where it is
 * (in the master), its due day, priority, steps and notes. The pin shows on hover, and always when pinned.
 */
const props = defineProps<{ todo: Todo; today: string; where?: string; busy?: boolean }>();
/** `done`: the box was ticked or unticked. `pin`: pinned or unpinned. `open`: the title was clicked. */
const emit = defineEmits<{ done: [done: boolean]; pin: [pinned: boolean]; open: [] }>();

const due = computed(() => (props.todo.due ? dueText(props.todo.due, props.today) : null));
const steps = computed(() => stepsText(props.todo));
</script>

<template>
    <li class="list-group-item todo-row" :class="{ 'is-done': todo.done, 'is-pinned': todo.pinned }">
        <input
            type="checkbox"
            class="check todo-check"
            :checked="todo.done"
            :disabled="busy"
            :aria-label="todo.done ? t('assistant.todo.markOpen', { name: todo.title }) : t('assistant.todo.markDone', { name: todo.title })"
            @change="emit('done', ($event.target as HTMLInputElement).checked)"
        />
        <button type="button" class="todo-open text-start flex-grow-1 min-w-0" @click="emit('open')">
            <span class="todo-title">
                <i v-if="PRIORITY_ICON[todo.priority] && !todo.done" :class="PRIORITY_ICON[todo.priority]" class="me-1" :title="t(PRIORITY_LABEL[todo.priority])" aria-hidden="true"></i
                ><span class="visually-hidden">{{ t(PRIORITY_LABEL[todo.priority]) }}: </span>{{ todo.title }}
            </span>
            <span v-if="where || due || steps || todo.notes || todo.master !== 'auto'" class="d-flex flex-wrap align-items-center gap-2 text-xs fg-2 mt-1">
                <span v-if="where" class="todo-where">{{ where }}</span>
                <span v-if="due && !todo.done" class="badge" :class="due.overdue ? 'theme-danger' : due.soon ? 'theme-warning' : 'theme-secondary'">
                    <i class="fa-regular fa-calendar me-1" aria-hidden="true"></i>{{ due.text }}
                </span>
                <span v-if="steps" :title="t('assistant.todo.stepsTitle')"><i class="fa-solid fa-list-ol me-1" aria-hidden="true"></i>{{ steps }}</span>
                <span v-if="todo.notes" :title="t('assistant.todo.notesTitle')"
                    ><i class="fa-regular fa-note-sticky" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.todo.notesTitle') }}</span></span
                >
                <span v-if="todo.master === 'hide'"><i class="fa-solid fa-eye-slash me-1" aria-hidden="true"></i>{{ t('assistant.todo.offMaster') }}</span>
                <span v-else-if="todo.master === 'show'"><i class="fa-solid fa-star me-1" aria-hidden="true"></i>{{ t('assistant.todo.onMaster') }}</span>
            </span>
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
    padding: 0.5rem 0.75rem;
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

/* The pin shows on hover or focus, and always when pinned (and on touch screens, which have no hover). */
.todo-pin {
    opacity: 0;
}

.is-pinned .todo-pin,
.todo-row:hover .todo-pin,
.todo-row:focus-within .todo-pin {
    opacity: 1;
}

@media (hover: none) {
    .todo-pin {
        opacity: 1;
    }
}
</style>
