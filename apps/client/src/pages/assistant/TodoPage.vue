<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Id, Todo, TodoBoardView, TodoList, TodoListDetail, TodoMasterItem, TodoMasterView, TodoMove, TodoStagesView, TodoUpdate } from '@jarvis/api';
import { TODO_SORTS, localDay, type TodoMasterPart, type TodoSort } from '@jarvis/shared';
import { api } from '../../api/index.ts';
import { onScreenEvent } from '../../alerts.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import SidePanel from '../../components/SidePanel.vue';
import TextSizeButtons from '../../components/TextSizeButtons.vue';
import { useTextSize, zoomKeyStep } from '../../components/text-size.ts';
import { closeNarrowPanel } from '../../components/side-panel.ts';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import TodoBoard from './TodoBoard.vue';
import TodoDialog from './TodoDialog.vue';
import TodoListDialog from './TodoListDialog.vue';
import TodoMoveMenu from './TodoMoveMenu.vue';
import TodoRow from './TodoRow.vue';
import TodoStagesDialog from './TodoStagesDialog.vue';
import { PART_LABEL, SORT_LABEL, boardColumns, boardScreen, listScreen, masterScreen, sections, stageOf, whereOf, type TodoSection as ListSection } from './common/todo.ts';
import { dragged, dropAt, dropClass, dropIndex, endDrag, moved, overItem, overPlace, startDrag, stepIndex, type TodoDragged } from './common/todo-drag.ts';
import { todoViewActions, type TodoSection } from './common/todo-actions.ts';
import { scrollToShown, selectActions, textSizeActions } from '../../page-actions.ts';
import { useScreen, type PageAction, type PageScreen } from '../../screen.ts';

/**
 * Assistant → To-do (docs/todos.md, The To-do screen): the chosen list in the middle, by heading, or the master to-do
 * when none is chosen, or the Now board (`/assistant/todo/now`: Stages and the Now board); the lists in the right-hand
 * panel, the master and the board first. Ticking, pinning and adding (behind a +) are here; the rest of a to-do is in its
 * dialog, and the list's settings in theirs. To-dos, headings, the lists in the panel and the board's cards are dragged
 * (docs/todos.md, Dragging), or moved from their menus or with Alt and the arrows. Anything changed elsewhere (by Jarvis,
 * on another screen) comes on the event stream, and the page reloads.
 */
const route = useRoute();
const router = useRouter();
const rowDialog = useTemplateRef<InstanceType<typeof TodoDialog>>('rowDialog');
const listDialog = useTemplateRef<InstanceType<typeof TodoListDialog>>('listDialog');
const stagesDialog = useTemplateRef<InstanceType<typeof TodoStagesDialog>>('stagesDialog');
const importInput = useTemplateRef<HTMLInputElement>('importInput');

const lists = ref<TodoList[] | null>(null);
const detail = ref<TodoListDetail | null>(null);
const master = ref<TodoMasterView | null>(null);
const board = ref<TodoBoardView | null>(null);
/** The stages, for the badges, the dialog and the Move menus. */
const stages = ref<TodoStagesView['stages']>([]);
const error = ref('');
/** A note about one list ("Brought over 43 to-dos…"), shown while that list is open. */
const notice = ref<{ listId: Id; text: string } | null>(null);
const busy = ref(false);
const today = ref(localDay(new Date()));
const newList = ref('');
const newHeading = ref('');
/** What is typed into each heading's add box, by heading (`top`: no heading). */
const adding = ref<Record<string, string>>({});
/** The add box open, if any: a heading's (its id), `top` (no heading, from the header's +) or `heading` (a new heading). Hidden until a + is clicked. */
const addOpen = ref<string | null>(null);
/** Focuses a box as it is shown. */
const vFocus = { mounted: (el: HTMLElement) => el.focus() };

function openAdd(key: string, headingId?: Id | null): void {
    if (headingId !== undefined && folded.value.has(sectionKey(headingId))) toggleFold(sectionKey(headingId));
    addOpen.value = key;
}

/** Esc, or leaving the box empty, closes it. */
function closeAdd(key: string, text: string | undefined): void {
    if (addOpen.value === key && !text?.trim()) addOpen.value = null;
}

/** The Now board's place in the route: `/assistant/todo/now`. */
const BOARD = 'now';
/** The place in the route: '' (the master), `now` (the board) or a list's id. */
const place = computed(() => (typeof route.params.id === 'string' ? route.params.id : ''));
const isBoard = computed(() => place.value === BOARD);
/** The list in the route; null: the master, or the board. */
const listId = computed<Id | null>(() => (/^\d+$/.test(place.value) ? Number(place.value) : null));
/** The master is shown: no list, and not the board. */
const isMaster = computed(() => listId.value === null && !isBoard.value);
const list = computed(() => (listId.value !== null ? (detail.value?.list ?? lists.value?.find((item) => item._id === listId.value) ?? null) : null));
const title = computed(() =>
    isBoard.value
        ? t('assistant.todo.now')
        : listId.value === null
          ? t('assistant.todo.master')
          : list.value
            ? `${list.value.icon ? `${list.value.icon} ` : ''}${list.value.name}`
            : t('menu.item.todo')
);

/** The lists the board shows (`?list=1,2`, from a list's Board button or the chips); null: every list. */
const boardShown = computed<Set<Id> | null>(() => {
    const value = route.query.list;
    if (typeof value !== 'string' || !value) return null;
    const ids = value
        .split(',')
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0);
    return ids.length ? new Set(ids) : null;
});

function setBoardShown(next: Set<Id> | null): void {
    void router.replace({ name: 'assistant-todo', params: { id: BOARD }, query: next ? { list: [...next].join(',') } : {} });
}

/** A list's Board button: the Now board, filtered to that list. */
function openBoard(id: Id): void {
    void router.push({ name: 'assistant-todo', params: { id: BOARD }, query: { list: String(id) } });
}
const masterOpen = computed(() => master.value?.parts.reduce((sum, part) => sum + part.todos.length, 0) ?? 0);

// ------------------------------------------------------------------ ticked here: kept in place until the screen changes

/**
 * The to-dos ticked on this screen, each as it was before the tick (and, in the master, its part and place there). They
 * stay where they were, struck through, so a wrong tick is one click to undo; opening another list (or the master), or
 * leaving To-do, lets them go to Done.
 */
const kept = ref(new Map<Id, { before: Todo; part: TodoMasterPart | null; index: number }>());
const keptBefore = computed(() => new Map([...kept.value].map(([id, item]) => [id, item.before])));

function keep(todo: Todo): void {
    if (isBoard.value) return;
    const part = isMaster.value ? master.value?.parts.find((item) => item.todos.some((one) => one._id === todo._id)) : undefined;
    const index = part ? part.todos.findIndex((one) => one._id === todo._id) : 0;
    kept.value = new Map(kept.value).set(todo._id, { before: { ...todo }, part: part ? (part.part as TodoMasterPart) : null, index });
}

function unkeep(id: Id): void {
    if (!kept.value.has(id)) return;
    const next = new Map(kept.value);
    next.delete(id);
    kept.value = next;
}

/** The master's parts as shown: the server's, with the to-dos ticked here put back where they were (the master has no done ones). */
const masterParts = computed(() => {
    const parts = master.value?.parts ?? [];
    const there = new Set(parts.flatMap((part) => part.todos.map((todo) => todo._id)));
    return parts.map((part) => {
        const todos = [...part.todos];
        const back = [...kept.value.values()].filter((item) => item.part === part.part && !there.has(item.before._id)).sort((a, b) => a.index - b.index);
        for (const item of back) todos.splice(Math.min(item.index, todos.length), 0, { ...(item.before as TodoMasterItem), done: true, pinned: false });
        return { ...part, todos };
    });
});

const openCount = (todos: Todo[]) => todos.filter((todo) => !todo.done).length;

// ------------------------------------------------------------------ folded headings and parts, remembered here

const FOLD_KEY = 'jarvis.todo.folded';
/** Folded until unfolded: the master's Later. */
const FOLDED_FIRST = ['master:later'];
const folded = ref(new Set<string>(readFolded()));

function readFolded(): string[] {
    try {
        const saved = window.localStorage.getItem(FOLD_KEY);
        return saved ? (JSON.parse(saved) as string[]) : FOLDED_FIRST;
    } catch {
        return FOLDED_FIRST;
    }
}

function saveFolded(next: Set<string>): void {
    folded.value = next;
    try {
        window.localStorage.setItem(FOLD_KEY, JSON.stringify([...next]));
    } catch {
        // Storage blocked: remembered until reload.
    }
}

function toggleFold(key: string): void {
    const next = new Set(folded.value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    saveFolded(next);
}

const sectionKey = (headingId: Id | null) => `${listId.value}:${headingId ?? 'top'}`;

/** What can be folded on the screen now: the master's parts with to-dos, or the list's headings. */
const foldKeys = computed<string[]>(() => {
    if (isBoard.value) return [];
    if (listId.value === null) return masterParts.value.filter((part) => part.todos.length).map((part) => `master:${part.part}`);
    if (!detail.value) return [];
    return sections(detail.value.list, detail.value.todos)
        .filter((section) => section.name)
        .map((section) => sectionKey(section.headingId));
});
const allFolded = computed(() => foldKeys.value.length > 0 && foldKeys.value.every((key) => folded.value.has(key)));
const noneFolded = computed(() => foldKeys.value.every((key) => !folded.value.has(key)));

/** Folds or unfolds these; the others stay as they are. */
function setFolded(keys: string[], fold: boolean): void {
    const next = new Set(folded.value);
    for (const key of keys) {
        if (fold) next.add(key);
        else next.delete(key);
    }
    saveFolded(next);
}

/** Folds or unfolds everything on the screen; the other lists' folds stay as they are. */
function foldAll(fold: boolean): void {
    setFolded(foldKeys.value, fold);
}
/** The done to-dos of a heading show only when asked; not remembered. */
const showDone = ref(new Set<string>());

function toggleDone(key: string): void {
    setDoneShown([key], !showDone.value.has(key));
}

function setDoneShown(keys: string[], show: boolean): void {
    const next = new Set(showDone.value);
    for (const key of keys) {
        if (show) next.add(key);
        else next.delete(key);
    }
    showDone.value = next;
}

// ------------------------------------------------------------------ selecting, for the bubble (docs/bubble.md, Selecting)

/** The to-do selected: what "this" means when talking to Jarvis. A click selects, again (or Esc) clears; the pencil edits. */
const selectedId = ref<Id | null>(null);
const shownTodos = computed<Todo[]>(() => {
    if (isBoard.value) return board.value ? boardColumns(board.value, boardShown.value).flatMap((column) => column.todos) : [];
    return listId.value === null ? (master.value?.parts.flatMap((part) => part.todos) ?? []) : (detail.value?.todos ?? []);
});
/** The selected to-do as it is now; null when none is, or it is gone (deleted, or moved to another list). */
const selected = computed(() => shownTodos.value.find((todo) => todo._id === selectedId.value) ?? null);

function select(todo: Todo): void {
    selectedId.value = selectedId.value === todo._id ? null : todo._id;
}

/** The pencil: opens the to-do, which is selected too (talking while it is open is about it). */
function edit(todo: Todo): void {
    selectedId.value = todo._id;
    rowDialog.value?.open(todo);
}

// The text size of the list (A− and A+, + and −), remembered in this browser apart from Read aloud's.
const { zoom, setZoom } = useTextSize('jarvis.todo.zoom');

/** Esc clears the selection, + and − change the text size; not while a dialog or a box has the key. */
function onKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest('dialog, input, textarea, select, [contenteditable]')) return;
    if (event.key === 'Escape' && selectedId.value !== null) {
        selectedId.value = null;
        return;
    }
    const step = zoomKeyStep(event.key);
    if (!step || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    setZoom(step);
}

watch(place, () => (selectedId.value = null));

// ------------------------------------------------------------------ what Jarvis can do on the screen (docs/bubble.md, Step 5)

/** The headings of the list on screen, or the master's parts, as the actions name them. */
const screenSections = computed<TodoSection[]>(() => {
    if (isBoard.value) return [];
    if (listId.value === null)
        return masterParts.value
            .filter((part) => part.todos.length)
            .map((part) => ({ key: `master:${part.part}`, part: part.part, name: t(PART_LABEL[part.part as TodoMasterPart]), folds: true, done: 0 }));
    if (!detail.value) return [];
    return sections(detail.value.list, detail.value.todos, keptBefore.value).map((section) => ({
        key: sectionKey(section.headingId),
        heading: section.headingId,
        name: section.name ?? 'No heading',
        folds: section.name !== null,
        done: section.done.length
    }));
});

/** Selects a to-do and shows it: its heading (or part) unfolded, its done to-dos shown when it is one, scrolled to. */
function showTodo(todo: Todo | null): void {
    selectedId.value = todo?._id ?? null;
    if (!todo) return;
    const part = isMaster.value ? master.value?.parts.find((item) => item.todos.some((one) => one._id === todo._id))?.part : undefined;
    const key = part ? `master:${part}` : sectionKey(todo.headingId);
    if (isBoard.value) {
        scrollToShown('.board-card.is-selected');
        return;
    }
    if (folded.value.has(key)) setFolded([key], false);
    if (todo.done && !kept.value.has(todo._id)) setDoneShown([key], true);
    scrollToShown('.todo-row.is-selected');
}

function screenActions(): PageAction[] {
    const controls = { folded: (key: string) => folded.value.has(key), fold: setFolded, doneShown: (key: string) => showDone.value.has(key), showDone: setDoneShown };
    return [...todoViewActions(screenSections.value, isMaster.value, controls), ...selectActions('todo', shownTodos.value, (todo) => `“${todo.title}”`, showTodo), ...textSizeActions(setZoom)];
}

/** The screen for Jarvis: the list or the master, what is selected, and what can be done on it. */
function describeScreen(): PageScreen | null {
    const actions = screenActions();
    if (isBoard.value) return board.value ? { ...boardScreen(board.value, boardShown.value, today.value, selected.value), actions } : null;
    if (listId.value === null) return master.value ? { ...masterScreen(master.value, today.value, selected.value, (part) => folded.value.has(`master:${part}`), stages.value), actions } : null;
    return detail.value ? { ...listScreen(detail.value.list, detail.value.todos, today.value, selected.value, (headingId) => folded.value.has(sectionKey(headingId)), stages.value), actions } : null;
}

useScreen(describeScreen);

// ------------------------------------------------------------------ the list open last, remembered here

/** The list (or the board) open last ('' or none: the master), opened again when To-do is opened without one (from the menu, or after a reload). */
const LAST_KEY = 'jarvis.todo.list';

function readLast(): string | null {
    try {
        const saved = window.localStorage.getItem(LAST_KEY) ?? '';
        return saved === BOARD || /^\d+$/.test(saved) ? saved : null;
    } catch {
        return null;
    }
}

function saveLast(at: string): void {
    try {
        window.localStorage.setItem(LAST_KEY, at);
    } catch {
        // Storage blocked: To-do opens on the master.
    }
}

/** The list opened from memory, not by a click: if it is gone, the master is shown instead of an error. */
let restored: string | null = null;

// ------------------------------------------------------------------ loading

async function load(): Promise<void> {
    today.value = localDay(new Date());
    try {
        const at = place.value;
        const known = api.todo.stages();
        if (at === BOARD) {
            const view = await api.todo.board();
            if (at !== place.value) return;
            board.value = view;
            lists.value = view.lists;
            detail.value = null;
        } else if (listId.value === null) {
            const view = await api.todo.master();
            if (at !== place.value) return;
            master.value = view;
            lists.value = view.lists;
            detail.value = null;
        } else {
            const [all, one] = await Promise.all([api.todo.lists(), api.todo.list(listId.value)]);
            if (at !== place.value) return;
            lists.value = all.lists;
            detail.value = one;
        }
        stages.value = (await known).stages;
        error.value = '';
    } catch (caught) {
        if (restored !== null && restored === place.value) {
            restored = null;
            void router.replace({ name: 'assistant-todo' });
            return;
        }
        error.value = errorMessage(caught);
    }
}

watch(place, (at) => {
    saveLast(at);
    addOpen.value = null;
    kept.value = new Map();
    detail.value = null;
    void load();
});

const offs: (() => void)[] = [];
onMounted(() => {
    const last = place.value === '' ? readLast() : null;
    if (last !== null) {
        restored = last;
        void router.replace({ name: 'assistant-todo', params: { id: last } });
    } else {
        saveLast(place.value);
        void load();
    }
    // A to-do added, ticked or moved by Jarvis or on another screen shows at once.
    offs.push(onScreenEvent('todo', () => void load()));
    window.addEventListener('keydown', onKeydown);
});
onUnmounted(() => {
    for (const off of offs) off();
    window.removeEventListener('keydown', onKeydown);
});

/** Runs an action, then reloads; its error is shown. */
async function act(run: () => Promise<unknown>): Promise<void> {
    busy.value = true;
    try {
        await run();
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = false;
        await load();
    }
}

// ------------------------------------------------------------------ to-dos

/** Ticks or pins at once on the screen, then saves. */
function change(todo: Todo, input: TodoUpdate): void {
    if (input.done === true) keep(todo);
    else if (input.done === false) unkeep(todo._id);
    Object.assign(todo, input, input.done !== undefined ? { doneAt: input.done ? new Date().toISOString() : null } : {});
    void act(() => api.todo.update(todo._id, input));
}

function add(headingId: Id | null): void {
    const key = String(headingId ?? 'top');
    const text = adding.value[key]?.trim();
    if (!text || listId.value === null) return;
    const id = listId.value;
    adding.value = { ...adding.value, [key]: '' };
    addOpen.value = null;
    void act(() => api.todo.create({ listId: id, headingId, title: text }));
}

function addHeading(): void {
    const name = newHeading.value.trim();
    const current = list.value;
    if (!name || !current) return;
    newHeading.value = '';
    addOpen.value = null;
    void act(() => api.todo.updateList(current._id, { headings: [...current.headings.map((heading) => ({ _id: heading._id, name: heading.name })), { name }] }));
}

function setSort(sort: TodoSort): void {
    if (!list.value) return;
    const id = list.value._id;
    void act(() => api.todo.updateList(id, { sort }));
}

// ------------------------------------------------------------------ lists

/** Opens a list, the master (null) or the board (`now`). */
function openList(id: Id | null | typeof BOARD): void {
    closeNarrowPanel();
    const at = id === null ? '' : String(id);
    if (at !== place.value) void router.push({ name: 'assistant-todo', params: id === null ? {} : { id: at } });
}

// ------------------------------------------------------------------ stages, moving and dragging (docs/todos.md)

/** Into a stage (at `index` in its column), within one, or back to its list (null). */
function moveStage(todo: Todo, stage: string | null, index?: number): void {
    void act(() => api.todo.moveStage(todo._id, { stage, ...(index !== undefined ? { index } : {}) }));
}

/** Moved in a list: to a heading, another list, or a place among a heading's open to-dos. */
function moveTodo(id: Id, input: TodoMove): void {
    void act(() => api.todo.move(id, input));
}

/** A heading's open to-dos as the server counts them: those ticked here just now don't count. */
const openIds = (section: ListSection) => section.open.filter((todo) => !todo.done).map((todo) => todo._id);

/** One step up or down in its heading (the Move menu, Alt and the arrows). */
function stepTodo(section: ListSection, todo: Todo, by: -1 | 1): void {
    const index = stepIndex(openIds(section), todo._id, by);
    if (index !== null) moveTodo(todo._id, { index });
}

function onRowKey(event: KeyboardEvent, section: ListSection, todo: Todo): void {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || todo.done || busy.value) return;
    event.preventDefault();
    stepTodo(section, todo, event.key === 'ArrowUp' ? -1 : 1);
}

const acceptsTodo = (item: TodoDragged) => item.kind === 'todo';
const acceptsHeadingOrTodo = (item: TodoDragged) => item.kind === 'heading' || item.kind === 'todo';
const acceptsListOrTodo = (item: TodoDragged) => item.kind === 'list' || item.kind === 'todo';

/** A to-do dropped in a heading: on a row (before or after it), or on the heading's empty space (last). */
function onRowDrop(event: DragEvent, section: ListSection, target: Todo | null): void {
    const item = dragged.value;
    const at = dropAt.value;
    endDrag();
    const current = list.value;
    if (!item || item.kind !== 'todo' || !current) return;
    event.preventDefault();
    const side = target && at?.key === `row:${target._id}` ? at.side : 'after';
    const index = dropIndex(
        section.open.map((todo) => ({ id: todo._id, counts: !todo.done })),
        item.id,
        target ? { id: target._id, side } : null
    );
    moveTodo(item.id, { ...(item.listId !== current._id ? { listId: current._id } : {}), ...(item.headingId !== section.headingId ? { headingId: section.headingId } : {}), index });
}

/** On a heading's name: a heading dropped moves before or after it; a to-do dropped goes under it. */
function onHeadingDrop(event: DragEvent, section: ListSection): void {
    const item = dragged.value;
    const at = dropAt.value;
    endDrag();
    const current = list.value;
    if (!item || !current || section.headingId === null) return;
    event.preventDefault();
    if (item.kind === 'todo') {
        if (item.headingId !== section.headingId) moveTodo(item.id, { headingId: section.headingId });
        return;
    }
    if (item.kind !== 'heading' || item.id === section.headingId) return;
    const heading = current.headings.find((one) => one._id === item.id);
    if (!heading) return;
    const side = at?.key === `heading:${section.headingId}` ? at.side : 'after';
    const index = dropIndex(
        current.headings.map((one) => ({ id: one._id })),
        item.id,
        { id: section.headingId, side }
    );
    const headings = moved(current.headings, heading, index).map((one) => ({ _id: one._id, name: one.name }));
    void act(() => api.todo.updateList(current._id, { headings }));
}

/** On a list in the panel: a list dropped moves before or after it; a to-do dropped goes into it (under no heading). */
function onPanelDrop(event: DragEvent, target: TodoList): void {
    const item = dragged.value;
    const at = dropAt.value;
    endDrag();
    if (!item) return;
    event.preventDefault();
    if (item.kind === 'todo') {
        if (item.listId !== target._id) moveTodo(item.id, { listId: target._id });
        return;
    }
    if (item.kind !== 'list' || item.id === target._id) return;
    const side = at?.key === `list:${target._id}` ? at.side : 'after';
    const index = dropIndex(
        (lists.value ?? []).map((one) => ({ id: one._id })),
        item.id,
        { id: target._id, side }
    );
    void act(() => api.todo.moveList(item.id, index));
}

/** Alt and the arrows on a list in the panel: up or down a place. */
function onPanelKey(event: KeyboardEvent, target: TodoList): void {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || busy.value) return;
    event.preventDefault();
    const index = stepIndex(
        (lists.value ?? []).map((one) => one._id),
        target._id,
        event.key === 'ArrowUp' ? -1 : 1
    );
    if (index !== null) void act(() => api.todo.moveList(target._id, index));
}

function createList(): void {
    const name = newList.value.trim();
    if (!name) return;
    newList.value = '';
    void act(async () => {
        const { _id } = await api.todo.createList({ name });
        openList(_id);
    });
}

async function importFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const markdown = await file.text();
    await act(async () => {
        const made = await api.todo.importList({ markdown });
        notice.value = { listId: made.list._id, text: t('assistant.todo.imported', { count: made.todos.length, name: made.list.name }) };
        openList(made.list._id);
    });
}

function onDeleted(): void {
    void router.replace({ name: 'assistant-todo' });
    void load();
}
</script>

<template>
    <!-- The header stays put; only what is under it scrolls. -->
    <div class="d-flex flex-column flex-grow-1 min-h-0 overflow-hidden">
        <PageHeader :title="title" :icon="ICONS.todo" truncate>
            <TextSizeButtons :zoom="zoom" @step="setZoom" />
            <template v-if="foldKeys.length">
                <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.todo.foldAll')" :aria-label="t('assistant.todo.foldAll')" :disabled="allFolded" @click="foldAll(true)">
                    <i class="fa-solid fa-angles-up" aria-hidden="true"></i>
                </button>
                <button
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :title="t('assistant.todo.unfoldAll')"
                    :aria-label="t('assistant.todo.unfoldAll')"
                    :disabled="noneFolded"
                    @click="foldAll(false)"
                >
                    <i class="fa-solid fa-angles-down" aria-hidden="true"></i>
                </button>
            </template>
            <button
                v-if="isBoard"
                type="button"
                class="btn-text btn-icon btn-sm"
                :title="t('assistant.todo.stagesSettings')"
                :aria-label="t('assistant.todo.stagesSettings')"
                @click="stagesDialog?.open()"
            >
                <i class="fa-solid fa-gear" aria-hidden="true"></i>
            </button>
            <template v-if="list">
                <button type="button" class="btn-text btn-sm" :title="t('assistant.todo.boardButtonTitle', { name: list.name })" @click="openBoard(list._id)">
                    <i class="fa-solid fa-table-columns me-1" aria-hidden="true"></i>{{ t('assistant.todo.boardButton') }}
                </button>
                <button
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :title="t('assistant.todo.add')"
                    :aria-label="t('assistant.todo.add')"
                    :aria-expanded="addOpen === 'top'"
                    @click="openAdd('top')"
                >
                    <i class="fa-solid fa-plus" aria-hidden="true"></i>
                </button>
                <label class="visually-hidden" for="todo-sort">{{ t('assistant.todo.sortLabel') }}</label>
                <select id="todo-sort" class="form-control form-control-sm sort-select" :value="list.sort" :disabled="busy" @change="setSort(($event.target as HTMLSelectElement).value as TodoSort)">
                    <option v-for="sort in TODO_SORTS" :key="sort" :value="sort">{{ t(SORT_LABEL[sort]) }}</option>
                </select>
                <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.todo.settings')" :aria-label="t('assistant.todo.settings')" @click="listDialog?.open(list)">
                    <i class="fa-solid fa-gear" aria-hidden="true"></i>
                </button>
            </template>
        </PageHeader>

        <div class="flex-grow-1 min-h-0 overflow-auto">
            <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
            <div v-if="notice && notice.listId === listId" class="alert theme-info" role="status">{{ notice.text }}</div>
            <p v-if="!lists && !error" class="fg-2">{{ t('assistant.todo.loading') }}</p>

            <!-- The Now board: a column per stage, the to-dos in a stage from every list (or those the chips show). -->
            <div v-else-if="isBoard && board" :style="{ zoom: String(zoom) }">
                <TodoBoard
                    :board="board"
                    :shown="boardShown"
                    :today="today"
                    :selected-id="selectedId"
                    :busy="busy"
                    @select="select"
                    @open="edit"
                    @stage="moveStage"
                    @done="(todo) => change(todo, { done: true })"
                    @filter="setBoardShown"
                />
            </div>

            <!-- The master: built from the lists, in parts. The list (not the header) is zoomed to its text size. -->
            <div v-else-if="isMaster && master" :style="{ zoom: String(zoom) }">
                <p class="fg-2 text-sm mb-2">{{ t('assistant.todo.masterIntro') }}</p>
                <div v-if="master.lists.length" class="d-flex flex-wrap align-items-center gap-2 mb-3" role="group" :aria-label="t('assistant.todo.masterLists')">
                    <button
                        v-for="item in master.lists"
                        :key="item._id"
                        type="button"
                        class="btn-sm"
                        :class="item.inMaster ? 'btn-solid theme-primary' : 'btn-outline theme-secondary'"
                        :aria-pressed="item.inMaster"
                        :title="item.inMaster ? t('assistant.todo.masterListOn', { name: item.name }) : t('assistant.todo.masterListOff', { name: item.name })"
                        :disabled="busy"
                        @click="act(() => api.todo.updateList(item._id, { inMaster: !item.inMaster }))"
                    >
                        <i :class="item.inMaster ? 'fa-solid fa-eye' : 'fa-solid fa-eye-slash'" class="me-1" aria-hidden="true"></i>{{ item.icon ? `${item.icon} ` : '' }}{{ item.name }}
                    </button>
                </div>
                <p v-if="!master.lists.length" class="fg-2">{{ t('assistant.todo.noLists') }}</p>
                <p v-else-if="masterOpen === 0 && !kept.size" class="fg-2">{{ t('assistant.todo.masterEmpty') }}</p>
                <template v-for="part in masterParts" :key="part.part">
                    <section v-if="part.todos.length" class="mb-3">
                        <button
                            type="button"
                            class="section-toggle"
                            :aria-expanded="!folded.has(`master:${part.part}`)"
                            :class="{ 'fg-danger': part.part === 'overdue' }"
                            @click="toggleFold(`master:${part.part}`)"
                        >
                            <i class="fa-solid fa-chevron-down fold-icon" :class="{ 'is-folded': folded.has(`master:${part.part}`) }" aria-hidden="true"></i>
                            {{ t(PART_LABEL[part.part as TodoMasterPart]) }} <span class="fg-2 fw-normal">{{ openCount(part.todos) }}</span>
                        </button>
                        <ul v-if="!folded.has(`master:${part.part}`)" class="list-group list-group-flush">
                            <TodoRow
                                v-for="todo in part.todos"
                                :key="todo._id"
                                :todo="todo"
                                :today="today"
                                :where="whereOf(todo)"
                                :busy="busy"
                                :stage="stageOf(todo, stages)"
                                @done="(done) => change(todo, { done })"
                                @pin="(pinned) => change(todo, { pinned })"
                                :selected="todo._id === selectedId"
                                @select="select(todo)"
                                @open="edit(todo)"
                            >
                                <template v-if="!todo.done && stages.length" #menu>
                                    <TodoMoveMenu :todo="todo" :stages="stages" :busy="busy" @stage="(stage) => moveStage(todo, stage)" />
                                </template>
                            </TodoRow>
                        </ul>
                    </section>
                </template>
            </div>

            <!-- A list: by heading. -->
            <div v-else-if="detail" :style="{ zoom: String(zoom) }">
                <p v-if="!detail.todos.length" class="fg-2 text-sm">{{ t('assistant.todo.emptyList', { name: detail.list.name }) }}</p>
                <input
                    v-if="addOpen === 'top'"
                    v-model="adding.top"
                    v-focus
                    class="form-control form-control-sm add-input mb-3"
                    maxlength="200"
                    :placeholder="t('assistant.todo.addPlaceholder')"
                    :aria-label="t('assistant.todo.addPlaceholder')"
                    :disabled="busy"
                    @keydown.enter.prevent="add(null)"
                    @keydown.esc.stop="addOpen = null"
                    @blur="closeAdd('top', adding.top)"
                />
                <section
                    v-for="section in sections(detail.list, detail.todos, keptBefore)"
                    :key="section.headingId ?? 'top'"
                    class="mb-3 todo-section"
                    :class="{ 'is-drop': dropClass(`section:${section.headingId}`) }"
                    @dragover="overPlace($event, `section:${section.headingId}`, acceptsTodo)"
                    @drop="onRowDrop($event, section, null)"
                >
                    <div
                        v-if="section.name"
                        class="section-head"
                        :class="dropClass(`heading:${section.headingId}`)"
                        :draggable="!busy"
                        @dragstart="startDrag($event, { kind: 'heading', id: section.headingId!, listId: detail.list._id })"
                        @dragend="endDrag"
                        @dragover="overItem($event, `heading:${section.headingId}`, acceptsHeadingOrTodo)"
                        @drop.stop="onHeadingDrop($event, section)"
                    >
                        <button
                            type="button"
                            class="section-toggle"
                            :aria-expanded="!folded.has(sectionKey(section.headingId))"
                            :title="folded.has(sectionKey(section.headingId)) ? t('assistant.todo.unfold', { name: section.name }) : t('assistant.todo.fold', { name: section.name })"
                            @click="toggleFold(sectionKey(section.headingId))"
                        >
                            <i class="fa-solid fa-chevron-down fold-icon" :class="{ 'is-folded': folded.has(sectionKey(section.headingId)) }" aria-hidden="true"></i>
                            {{ section.name }} <span class="fg-2 fw-normal">{{ openCount(section.open) }}</span>
                        </button>
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm section-add"
                            :title="t('assistant.todo.addToButton', { name: section.name })"
                            :aria-label="t('assistant.todo.addToButton', { name: section.name })"
                            :aria-expanded="addOpen === String(section.headingId)"
                            @click="openAdd(String(section.headingId), section.headingId)"
                        >
                            <i class="fa-solid fa-plus" aria-hidden="true"></i>
                        </button>
                    </div>
                    <template v-if="!folded.has(sectionKey(section.headingId))">
                        <ul v-if="section.open.length" class="list-group list-group-flush mb-1">
                            <TodoRow
                                v-for="todo in section.open"
                                :key="todo._id"
                                :todo="todo"
                                :today="today"
                                :busy="busy"
                                :stage="stageOf(todo, stages)"
                                :class="dropClass(`row:${todo._id}`)"
                                :draggable="!todo.done && !busy"
                                :aria-keyshortcuts="todo.done ? undefined : 'Alt+ArrowUp Alt+ArrowDown'"
                                @dragstart="startDrag($event, { kind: 'todo', id: todo._id, listId: todo.listId, headingId: todo.headingId })"
                                @dragend="endDrag"
                                @dragover="overItem($event, `row:${todo._id}`, acceptsTodo)"
                                @drop.stop="onRowDrop($event, section, todo)"
                                @keydown="onRowKey($event, section, todo)"
                                @done="(done) => change(todo, { done })"
                                @pin="(pinned) => change(todo, { pinned })"
                                :selected="todo._id === selectedId"
                                @select="select(todo)"
                                @open="edit(todo)"
                            >
                                <template v-if="!todo.done" #menu>
                                    <TodoMoveMenu
                                        :todo="todo"
                                        :stages="stages"
                                        :headings="detail.list.headings"
                                        :lists="lists ?? []"
                                        :can-up="stepIndex(openIds(section), todo._id, -1) !== null"
                                        :can-down="stepIndex(openIds(section), todo._id, 1) !== null"
                                        :busy="busy"
                                        @up="stepTodo(section, todo, -1)"
                                        @down="stepTodo(section, todo, 1)"
                                        @heading="(headingId) => moveTodo(todo._id, { headingId })"
                                        @list="(id) => moveTodo(todo._id, { listId: id })"
                                        @stage="(stage) => moveStage(todo, stage)"
                                    />
                                </template>
                            </TodoRow>
                        </ul>
                        <input
                            v-if="section.name && addOpen === String(section.headingId)"
                            v-model="adding[String(section.headingId)]"
                            v-focus
                            class="form-control form-control-sm add-input"
                            maxlength="200"
                            :placeholder="t('assistant.todo.addTo', { name: section.name })"
                            :aria-label="t('assistant.todo.addTo', { name: section.name })"
                            :disabled="busy"
                            @keydown.enter.prevent="add(section.headingId)"
                            @keydown.esc.stop="addOpen = null"
                            @blur="closeAdd(String(section.headingId), adding[String(section.headingId)])"
                        />
                        <template v-if="section.done.length">
                            <button type="button" class="btn-text btn-sm mt-1 fg-2" :aria-expanded="showDone.has(sectionKey(section.headingId))" @click="toggleDone(sectionKey(section.headingId))">
                                <i class="fa-solid fa-chevron-down fold-icon me-1" :class="{ 'is-folded': !showDone.has(sectionKey(section.headingId)) }" aria-hidden="true"></i
                                >{{ t('assistant.todo.doneCount', { count: section.done.length }) }}
                            </button>
                            <ul v-if="showDone.has(sectionKey(section.headingId))" class="list-group list-group-flush mt-1">
                                <TodoRow
                                    v-for="todo in section.done"
                                    :key="todo._id"
                                    :todo="todo"
                                    :today="today"
                                    :busy="busy"
                                    :selected="todo._id === selectedId"
                                    @done="(done) => change(todo, { done })"
                                    @select="select(todo)"
                                    @open="edit(todo)"
                                />
                            </ul>
                        </template>
                    </template>
                </section>
                <input
                    v-if="addOpen === 'heading'"
                    v-model="newHeading"
                    v-focus
                    class="form-control form-control-sm add-input heading-input"
                    maxlength="80"
                    :placeholder="t('assistant.todo.addHeading')"
                    :aria-label="t('assistant.todo.addHeadingLabel')"
                    :disabled="busy"
                    @keydown.enter.prevent="addHeading"
                    @keydown.esc.stop="addOpen = null"
                    @blur="closeAdd('heading', newHeading)"
                />
                <button v-else type="button" class="btn-text btn-sm fg-2 heading-input" @click="openAdd('heading')">
                    <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('assistant.todo.newHeading') }}
                </button>
            </div>
        </div>

        <SidePanel :title="t('assistant.todo.listsTitle')">
            <template #actions>
                <button type="button" class="btn-outline theme-secondary btn-sm" :title="t('assistant.todo.importTitle')" :disabled="busy" @click="importInput?.click()">
                    <i class="fa-solid fa-file-import me-1" aria-hidden="true"></i>{{ t('assistant.todo.import') }}
                </button>
                <input ref="importInput" type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" class="d-none" @change="importFile" />
            </template>
            <ul class="list-group list-group-flush">
                <li class="list-group-item list-item" :class="{ 'is-active': isMaster }">
                    <button type="button" class="list-open" :aria-current="isMaster ? 'true' : undefined" @click="openList(null)">
                        <span class="text-truncate fw-semibold"><i class="fa-solid fa-star me-2 fg-warning" aria-hidden="true"></i>{{ t('assistant.todo.master') }}</span>
                    </button>
                </li>
                <li class="list-group-item list-item" :class="{ 'is-active': isBoard }">
                    <button type="button" class="list-open" :aria-current="isBoard ? 'true' : undefined" @click="openList(BOARD)">
                        <span class="text-truncate fw-semibold"><i class="fa-solid fa-table-columns me-2 fg-primary" aria-hidden="true"></i>{{ t('assistant.todo.now') }}</span>
                    </button>
                </li>
                <li
                    v-for="item in lists ?? []"
                    :key="item._id"
                    class="list-group-item list-item"
                    :class="[{ 'is-active': item._id === listId }, dropClass(`list:${item._id}`)]"
                    :draggable="!busy"
                    @dragstart="startDrag($event, { kind: 'list', id: item._id })"
                    @dragend="endDrag"
                    @dragover="overItem($event, `list:${item._id}`, acceptsListOrTodo)"
                    @drop="onPanelDrop($event, item)"
                >
                    <button
                        type="button"
                        class="list-open"
                        :aria-current="item._id === listId ? 'true' : undefined"
                        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                        @click="openList(item._id)"
                        @keydown="onPanelKey($event, item)"
                    >
                        <span class="text-truncate">
                            <span v-if="item.icon" class="me-2" aria-hidden="true">{{ item.icon }}</span>{{ item.name }}
                            <i v-if="!item.inMaster" class="fa-solid fa-eye-slash text-xs fg-2 ms-1" :title="t('assistant.todo.masterListOff', { name: item.name })" aria-hidden="true"></i>
                        </span>
                        <span class="d-flex gap-1 flex-shrink-0">
                            <span v-if="item.overdue" class="badge theme-danger">{{ item.overdue }}</span>
                            <span class="text-xs fg-2">{{ item.open }}</span>
                        </span>
                    </button>
                </li>
            </ul>
            <p v-if="lists && !lists.length" class="text-sm fg-2 m-3">{{ t('assistant.todo.noLists') }}</p>
            <div class="p-2">
                <input
                    v-model="newList"
                    class="form-control form-control-sm"
                    maxlength="60"
                    :placeholder="t('assistant.todo.newList')"
                    :aria-label="t('assistant.todo.newListLabel')"
                    :disabled="busy"
                    @keydown.enter.prevent="createList"
                />
            </div>
        </SidePanel>

        <TodoDialog ref="rowDialog" :lists="lists ?? []" :today="today" :stages="stages" @changed="load" />
        <TodoListDialog ref="listDialog" @changed="load" @deleted="onDeleted" />
        <TodoStagesDialog ref="stagesDialog" @changed="load" />
    </div>
</template>

<style scoped>
.sort-select {
    width: auto;
}

.section-toggle {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    background: none;
    border: 0;
    padding: 0.25rem 0;
    margin-bottom: 0.25rem;
    color: inherit;
    font-weight: 600;
}

.fold-icon {
    font-size: 0.75em;
    transition: transform 0.15s;
}

.fold-icon.is-folded {
    transform: rotate(-90deg);
}

.section-head {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    margin-bottom: 0.25rem;
}

.section-head .section-toggle {
    margin-bottom: 0;
}

/* A heading's + shows on hover or focus (always on touch screens, which have no hover). */
.section-add {
    opacity: 0;
}

.section-head:hover .section-add,
.section-head:focus-within .section-add,
.section-add[aria-expanded='true'] {
    opacity: 1;
}

@media (hover: none) {
    .section-add {
        opacity: 1;
    }
}

.add-input {
    max-width: 32rem;
    border-style: dashed;
}

.heading-input {
    margin-top: 1.5rem;
}

.list-item {
    padding: 0;
}

.list-item.is-active {
    background: var(--bs-bg-3);
    box-shadow: inset 3px 0 0 var(--bs-primary-bg);
}

/* Dragged (docs/todos.md, Dragging): where it would land is a line, or the heading's space outlined. */
.section-head[draggable='true'],
.list-item[draggable='true'] {
    cursor: grab;
}

.section-head.drop-before,
.list-item.drop-before {
    box-shadow: inset 0 2px 0 var(--bs-primary-bg);
}

.section-head.drop-after,
.list-item.drop-after {
    box-shadow: inset 0 -2px 0 var(--bs-primary-bg);
}

.todo-section.is-drop {
    outline: 1px dashed var(--bs-primary-bg);
    outline-offset: 2px;
    border-radius: 0.25rem;
}

.list-open {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    width: 100%;
    padding: 0.5rem 0.75rem;
    background: none;
    border: 0;
    color: inherit;
    text-align: start;
    cursor: pointer;
}
</style>
