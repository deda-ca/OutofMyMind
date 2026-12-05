<script setup lang="ts">
import type { Id, Todo, TodoHeading, TodoList } from '@jarvis/api';
import type { TodoStage } from '@jarvis/shared';
import { t } from '../../i18n/index.ts';
import { stageLabel, stageOf } from './common/todo.ts';

/**
 * A to-do's Move menu (docs/todos.md, Dragging): everything a drag does, without the mouse. Up and down in its heading,
 * to another heading or list (in a list only: the master's shape is read-only), and into a stage or back out of one.
 */
const props = defineProps<{
    todo: Todo;
    stages: readonly TodoStage[];
    /** Its list's headings, to move it to; none in the master. */
    headings?: readonly TodoHeading[] | undefined;
    /** The lists, to move it to; none in the master. */
    lists?: readonly TodoList[] | undefined;
    canUp?: boolean;
    canDown?: boolean;
    busy?: boolean;
}>();
const emit = defineEmits<{ up: []; down: []; heading: [id: Id | null]; list: [id: Id]; stage: [id: string | null] }>();

const current = () => stageOf(props.todo, props.stages);
</script>

<template>
    <div class="todo-menu">
        <button
            type="button"
            class="btn-text btn-icon btn-sm"
            data-bs-toggle="menu"
            data-bs-placement="bottom-end"
            aria-expanded="false"
            :disabled="busy"
            :title="t('assistant.todo.moveMenu')"
            :aria-label="t('assistant.todo.moveMenuFor', { name: todo.title })"
        >
            <i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i>
        </button>
        <div class="menu move-menu">
            <template v-if="headings">
                <button type="button" class="menu-item" :disabled="!canUp" @click="emit('up')"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i>{{ t('assistant.todo.moveUp') }}</button>
                <button type="button" class="menu-item" :disabled="!canDown" @click="emit('down')"><i class="fa-solid fa-arrow-down" aria-hidden="true"></i>{{ t('assistant.todo.moveDown') }}</button>
                <hr class="menu-divider" />
            </template>
            <h6 class="menu-header">{{ t('assistant.todo.stageMenu') }}</h6>
            <button v-for="stage in stages.filter((item) => item.id !== current()?.id)" :key="stage.id" type="button" class="menu-item" @click="emit('stage', stage.id)">
                <i class="fa-solid fa-table-columns" aria-hidden="true"></i>{{ stageLabel(stage) }}
            </button>
            <button v-if="current()" type="button" class="menu-item" @click="emit('stage', null)"><i class="fa-solid fa-list" aria-hidden="true"></i>{{ t('assistant.todo.backToList') }}</button>
            <template v-if="headings && (headings.length || todo.headingId !== null)">
                <hr class="menu-divider" />
                <h6 class="menu-header">{{ t('assistant.todo.toHeading') }}</h6>
                <button v-if="todo.headingId !== null" type="button" class="menu-item" @click="emit('heading', null)">
                    <i class="fa-solid fa-turn-up" aria-hidden="true"></i>{{ t('assistant.todo.noHeading') }}
                </button>
                <button v-for="heading in headings.filter((item) => item._id !== todo.headingId)" :key="heading._id" type="button" class="menu-item" @click="emit('heading', heading._id)">
                    <i class="fa-solid fa-heading" aria-hidden="true"></i>{{ heading.name }}
                </button>
            </template>
            <template v-if="lists && lists.length > 1">
                <hr class="menu-divider" />
                <h6 class="menu-header">{{ t('assistant.todo.toList') }}</h6>
                <button v-for="list in lists.filter((item) => item._id !== todo.listId)" :key="list._id" type="button" class="menu-item" @click="emit('list', list._id)">
                    <span v-if="list.icon" aria-hidden="true">{{ list.icon }}</span><i v-else class="fa-solid fa-list-check" aria-hidden="true"></i>{{ list.name }}
                </button>
            </template>
        </div>
    </div>
</template>

<style scoped>
/* Above the sticky table headers on the pages (Bootstrap's sticky is 1010, a menu 1000); a long one scrolls. */
.move-menu {
    --bs-menu-zindex: var(--bs-z-popover);
    max-height: 60vh;
    overflow-y: auto;
}
</style>
