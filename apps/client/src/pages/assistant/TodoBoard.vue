<script setup lang="ts">
import { computed } from 'vue';
import type { Id, TodoBoardView, TodoMasterItem } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { PRIORITY_ICON, PRIORITY_LABEL, boardColumns, dueText, estimateLabel, overLimit, stageAge, stageLabel, whereOf } from './common/todo.ts';
import { dragged, dropAt, dropClass, dropIndex, endDrag, overItem, overPlace, startDrag, stepIndex } from './common/todo-drag.ts';

/**
 * The Now board (docs/todos.md, The Now board): a column per stage, in the settings' order, a card per to-do in it, from
 * every list; the lists' chips at the top filter it (the board only: the master's own choice of lists is untouched). A
 * card is dragged between columns and within one, or moved from its menu, or with Alt and the arrows. A click selects
 * it (for the bubble), a double click opens it. What it does is the page's: it says what was asked.
 */
const props = defineProps<{ board: TodoBoardView; shown: ReadonlySet<Id> | null; today: string; selectedId: Id | null; busy?: boolean }>();
const emit = defineEmits<{
    select: [todo: TodoMasterItem];
    open: [todo: TodoMasterItem];
    /** Into a stage (or within one, at `index` among the others there), or back to its list (`stage` null). */
    stage: [todo: TodoMasterItem, stage: string | null, index?: number];
    done: [todo: TodoMasterItem];
    /** The lists shown: null for every one. */
    filter: [shown: Set<Id> | null];
}>();

const columns = computed(() => boardColumns(props.board, props.shown));

/** Shows or hides a list's cards. Every list shown again is "every list". */
function toggleList(id: Id): void {
    const all = props.board.lists.map((list) => list._id);
    const next = new Set(props.shown ?? all);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    emit('filter', all.every((one) => next.has(one)) ? null : next);
}

/** The ids of a column as the server counts them: every list's, not only those shown. */
const fullIds = (stage: string) => props.board.columns.find((column) => column.stage.id === stage)?.todos.map((todo) => todo._id) ?? [];

const acceptsCard = (item: NonNullable<typeof dragged.value>) => item.kind === 'todo';

function onCardDrop(event: DragEvent, stage: string, target: TodoMasterItem | null): void {
    const item = dragged.value;
    const at = dropAt.value;
    endDrag();
    if (!item || item.kind !== 'todo') return;
    event.preventDefault();
    const todo = props.board.columns.flatMap((column) => column.todos).find((one) => one._id === item.id);
    if (!todo) return;
    const side = target && at?.key === `card:${target._id}` ? at.side : 'after';
    const index = dropIndex(
        fullIds(stage).map((id) => ({ id })),
        todo._id,
        target ? { id: target._id, side } : null
    );
    emit('stage', todo, stage, index);
}

/** Alt and the arrows: up and down in its column, left and right to the next stage (last there). */
function onCardKey(event: KeyboardEvent, todo: TodoMasterItem, column: number): void {
    if (!event.altKey || props.busy) return;
    const stage = props.board.columns[column]!.stage.id;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const index = stepIndex(fullIds(stage), todo._id, event.key === 'ArrowUp' ? -1 : 1);
        event.preventDefault();
        if (index !== null) emit('stage', todo, stage, index);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const next = props.board.columns[column + (event.key === 'ArrowLeft' ? -1 : 1)];
        event.preventDefault();
        if (next) emit('stage', todo, next.stage.id);
    }
}

/** A card moved one up or down in its column, from its menu. */
function step(todo: TodoMasterItem, stage: string, by: -1 | 1): void {
    const index = stepIndex(fullIds(stage), todo._id, by);
    if (index !== null) emit('stage', todo, stage, index);
}
</script>

<template>
    <div>
        <div v-if="board.lists.length" class="d-flex flex-wrap align-items-center gap-2 mb-3" role="group" :aria-label="t('assistant.todo.boardLists')">
            <button
                v-for="item in board.lists"
                :key="item._id"
                type="button"
                class="btn-sm"
                :class="shown === null || shown.has(item._id) ? 'btn-solid theme-primary' : 'btn-outline theme-secondary'"
                :aria-pressed="shown === null || shown.has(item._id)"
                :title="shown === null || shown.has(item._id) ? t('assistant.todo.boardListOn', { name: item.name }) : t('assistant.todo.boardListOff', { name: item.name })"
                @click="toggleList(item._id)"
            >
                <i :class="shown === null || shown.has(item._id) ? 'fa-solid fa-eye' : 'fa-solid fa-eye-slash'" class="me-1" aria-hidden="true"></i>{{ item.icon ? `${item.icon} ` : ''
                }}{{ item.name }}
            </button>
        </div>
        <p v-if="!board.columns.length" class="fg-2">{{ t('assistant.todo.noStages') }}</p>
        <p v-else-if="columns.every((column) => !column.todos.length)" class="fg-2 text-sm">{{ t('assistant.todo.boardEmpty') }}</p>

        <div class="board">
            <section
                v-for="(column, at) in columns"
                :key="column.stage.id"
                class="board-column"
                :class="dropClass(`column:${column.stage.id}`) ? 'is-drop' : undefined"
                :aria-label="stageLabel(column.stage)"
                @dragover="overPlace($event, `column:${column.stage.id}`, acceptsCard)"
                @drop="onCardDrop($event, column.stage.id, null)"
            >
                <header class="board-head" :class="{ 'is-over': overLimit(column) }">
                    <span class="fw-semibold text-truncate">{{ stageLabel(column.stage) }}</span>
                    <span
                        class="badge"
                        :class="overLimit(column) ? 'theme-warning' : 'theme-secondary'"
                        :title="column.stage.limit ? t('assistant.todo.limitTitle', { limit: column.stage.limit }) : undefined"
                        >{{ column.stage.limit ? `${column.todos.length} / ${column.stage.limit}` : column.todos.length }}</span
                    >
                    <span v-if="column.minutes" class="text-xs fg-2 ms-auto" :title="t('assistant.todo.minutesTitle')">{{ estimateLabel(column.minutes) }}</span>
                </header>
                <ol class="list-unstyled board-cards">
                    <li
                        v-for="todo in column.todos"
                        :key="todo._id"
                        class="board-card"
                        :class="[{ 'is-selected': todo._id === selectedId }, dropClass(`card:${todo._id}`)]"
                        :draggable="!busy"
                        @dragstart="startDrag($event, { kind: 'todo', id: todo._id, listId: todo.listId, headingId: todo.headingId })"
                        @dragend="endDrag"
                        @dragover="overItem($event, `card:${todo._id}`, acceptsCard)"
                        @drop.stop="onCardDrop($event, column.stage.id, todo)"
                    >
                        <button
                            type="button"
                            class="card-open text-start w-100"
                            :aria-pressed="todo._id === selectedId"
                            :aria-keyshortcuts="'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight'"
                            @click="emit('select', todo)"
                            @dblclick="emit('open', todo)"
                            @keydown="onCardKey($event, todo, at)"
                        >
                            <span class="card-title">
                                <i v-if="PRIORITY_ICON[todo.priority]" :class="PRIORITY_ICON[todo.priority]" class="me-1" :title="t(PRIORITY_LABEL[todo.priority])" aria-hidden="true"></i
                                ><span class="visually-hidden">{{ t(PRIORITY_LABEL[todo.priority]) }}: </span>{{ todo.title }}
                            </span>
                            <span class="d-flex flex-wrap align-items-center gap-2 text-xs fg-2 mt-1">
                                <span class="fw-semibold">{{ whereOf(todo) }}</span>
                                <span v-if="todo.estimate">{{ estimateLabel(todo.estimate) }}</span>
                                <span v-if="todo.stageAt" :title="t('assistant.todo.stageAgeTitle')"
                                    ><i class="fa-regular fa-clock me-1" aria-hidden="true"></i>{{ stageAge(todo.stageAt, today) }}</span
                                >
                                <span v-if="todo.due" class="badge" :class="dueText(todo.due, today).overdue ? 'theme-danger' : dueText(todo.due, today).soon ? 'theme-warning' : 'theme-secondary'">
                                    <i class="fa-regular fa-calendar me-1" aria-hidden="true"></i>{{ dueText(todo.due, today).text }}
                                </span>
                            </span>
                            <span v-if="todo.stageNote" class="d-block text-sm fg-2 mt-1 card-note">{{ todo.stageNote }}</span>
                        </button>
                        <div class="card-menu">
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
                            <div class="menu">
                                <h6 class="menu-header">{{ t('assistant.todo.moveTo') }}</h6>
                                <button
                                    v-for="other in board.columns.filter((item) => item.stage.id !== column.stage.id)"
                                    :key="other.stage.id"
                                    type="button"
                                    class="menu-item"
                                    @click="emit('stage', todo, other.stage.id)"
                                >
                                    <i class="fa-solid fa-table-columns" aria-hidden="true"></i>{{ stageLabel(other.stage) }}
                                </button>
                                <button type="button" class="menu-item" @click="emit('stage', todo, null)">
                                    <i class="fa-solid fa-list" aria-hidden="true"></i>{{ t('assistant.todo.backToList') }}
                                </button>
                                <hr class="menu-divider" />
                                <button type="button" class="menu-item" :disabled="stepIndex(fullIds(column.stage.id), todo._id, -1) === null" @click="step(todo, column.stage.id, -1)">
                                    <i class="fa-solid fa-arrow-up" aria-hidden="true"></i>{{ t('assistant.todo.moveUp') }}
                                </button>
                                <button type="button" class="menu-item" :disabled="stepIndex(fullIds(column.stage.id), todo._id, 1) === null" @click="step(todo, column.stage.id, 1)">
                                    <i class="fa-solid fa-arrow-down" aria-hidden="true"></i>{{ t('assistant.todo.moveDown') }}
                                </button>
                                <hr class="menu-divider" />
                                <button type="button" class="menu-item" @click="emit('done', todo)"><i class="fa-solid fa-check" aria-hidden="true"></i>{{ t('assistant.todo.markDoneShort') }}</button>
                                <button type="button" class="menu-item" @click="emit('open', todo)"><i class="fa-solid fa-pen" aria-hidden="true"></i>{{ t('assistant.todo.edit') }}</button>
                            </div>
                        </div>
                    </li>
                </ol>
                <p v-if="!column.todos.length" class="text-xs fg-2 m-0 board-empty">{{ t('assistant.todo.columnEmpty') }}</p>
            </section>
        </div>
    </div>
</template>

<style scoped>
/* The columns side by side, as wide as they can be, scrolling across when there are many. */
.board {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(15rem, 1fr);
    gap: 0.75rem;
    overflow-x: auto;
    align-items: start;
    padding-bottom: 0.5rem;
}

.board-column {
    background: var(--bs-bg-2);
    border-radius: 0.5rem;
    padding: 0.5rem;
    min-height: 6rem;
}

.board-column.is-drop {
    outline: 2px dashed var(--bs-primary-bg);
    outline-offset: -2px;
}

.board-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.25rem 0.25rem 0.5rem;
}

/* Past its limit: a warning, never refused (docs/todos.md, Decided 5). */
.board-head.is-over {
    color: var(--bs-warning-fg);
}

.board-cards {
    display: grid;
    gap: 0.5rem;
    margin: 0;
}

.board-card {
    display: flex;
    align-items: flex-start;
    gap: 0.25rem;
    background: var(--bs-bg-body);
    border: 1px solid var(--bs-border-color);
    border-radius: 0.375rem;
    padding: 0.5rem;
    cursor: grab;
}

.board-card.is-selected {
    outline: 2px solid var(--bs-primary-bg);
    outline-offset: -2px;
}

.board-card.drop-before {
    box-shadow: 0 -3px 0 var(--bs-primary-bg);
}

.board-card.drop-after {
    box-shadow: 0 3px 0 var(--bs-primary-bg);
}

.card-open {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    cursor: inherit;
    min-width: 0;
}

.card-title,
.card-note {
    overflow-wrap: anywhere;
}

.board-empty {
    padding: 0.5rem 0.25rem;
}

/* Above the sticky table headers on the pages (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}
</style>
