import {
    TODO_PRIORITIES,
    addDays,
    compareTodos,
    dayDate,
    daysBetween,
    endOfMonth,
    endOfWeek,
    estimateText,
    isOverdue,
    localDay,
    type TodoDue,
    type TodoMasterPart,
    type TodoPriority,
    type TodoSort,
    type TodoStage
} from '@jarvis/shared';
import type { Id, ScreenContext, ScreenItem, Todo, TodoBoardView, TodoList, TodoMasterItem, TodoMasterView } from '@jarvis/api';
import { t, type TranslationKey } from '../../../i18n/index.ts';

// What the To-do screen shows (docs/todos.md): a list by heading, due days in words, and the due choices of the add box
// and the to-do dialog. No Vue here, so it can be tested on its own. The order comes from `@jarvis/shared`, the rules
// the server uses too.

export { TODO_PRIORITIES };

/** Each priority's name, and its mark on a row ('' shows none). From `TODO_PRIORITIES`, so adding one is one line here. */
export const PRIORITY_LABEL: Record<TodoPriority, TranslationKey> = {
    high: 'assistant.todo.priorityHigh',
    normal: 'assistant.todo.priorityNormal',
    low: 'assistant.todo.priorityLow'
};
export const PRIORITY_ICON: Record<TodoPriority, string> = {
    high: 'fa-solid fa-angles-up fg-danger',
    normal: '',
    low: 'fa-solid fa-angle-down fg-2'
};

/** Each order's name. */
export const SORT_LABEL: Record<TodoSort, TranslationKey> = {
    due: 'assistant.todo.sortDue',
    priority: 'assistant.todo.sortPriority'
};

/** The master's parts' names. */
export const PART_LABEL: Record<TodoMasterPart, TranslationKey> = {
    pinned: 'assistant.todo.partPinned',
    overdue: 'assistant.todo.partOverdue',
    today: 'assistant.todo.partToday',
    week: 'assistant.todo.partWeek',
    month: 'assistant.todo.partMonth',
    later: 'assistant.todo.partLater'
};

/** "Fri 4 Dec", with the year when it isn't this year's. */
export function shortDay(day: string, today: string): string {
    const date = dayDate(day);
    const text = date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    return day.slice(0, 4) === today.slice(0, 4) ? text : `${text} ${day.slice(0, 4)}`;
}

/** A due day in words, and whether it is overdue: "Today", "Fri 4 Dec", "This week", "By Sun 13 Dec", "Overdue · Mon 30 Nov". */
export function dueText(due: TodoDue, today: string): { text: string; overdue: boolean; soon: boolean } {
    if (isOverdue(due, today)) return { text: t('assistant.todo.dueOverdue', { day: shortDay(due.day, today) }), overdue: true, soon: false };
    let text: string;
    if (due.within === 'week' && due.day === endOfWeek(today)) text = t('assistant.todo.dueThisWeek');
    else if (due.within === 'month' && due.day === endOfMonth(today)) text = t('assistant.todo.dueThisMonth');
    else if (due.within !== 'day') text = t('assistant.todo.dueBy', { day: shortDay(due.day, today) });
    else if (due.day === today) text = t('assistant.todo.dueToday');
    else if (due.day === addDays(today, 1)) text = t('assistant.todo.dueTomorrow');
    else text = shortDay(due.day, today);
    return { text, overdue: false, soon: due.day <= addDays(today, 1) && due.within === 'day' };
}

/** The due choices of the add box and the dialog: none, a quick choice, or a day picked. */
export const DUE_CHOICES = ['none', 'today', 'tomorrow', 'week', 'nextWeek', 'month', 'nextMonth', 'date'] as const;
export type DueChoice = (typeof DUE_CHOICES)[number];

export const DUE_CHOICE_LABEL: Record<DueChoice, TranslationKey> = {
    none: 'assistant.todo.dueChoiceNone',
    today: 'assistant.todo.dueChoiceToday',
    tomorrow: 'assistant.todo.dueChoiceTomorrow',
    week: 'assistant.todo.dueChoiceWeek',
    nextWeek: 'assistant.todo.dueChoiceNextWeek',
    month: 'assistant.todo.dueChoiceMonth',
    nextMonth: 'assistant.todo.dueChoiceNextMonth',
    date: 'assistant.todo.dueChoiceDate'
};

/** A choice → the due day (`date`: the day picked, `YYYY-MM-DD`; empty: none). */
export function dueOf(choice: DueChoice, today: string, date = ''): TodoDue | null {
    switch (choice) {
        case 'today':
            return { day: today, within: 'day' };
        case 'tomorrow':
            return { day: addDays(today, 1), within: 'day' };
        case 'week':
            return { day: endOfWeek(today), within: 'week' };
        case 'nextWeek':
            return { day: endOfWeek(addDays(today, 7)), within: 'week' };
        case 'month':
            return { day: endOfMonth(today), within: 'month' };
        case 'nextMonth':
            return { day: endOfMonth(addDays(endOfMonth(today), 1)), within: 'month' };
        case 'date':
            return /^\d{4}-\d{2}-\d{2}$/.test(date) ? { day: date, within: 'day' } : null;
        default:
            return null;
    }
}

/** A due day → the choice that gives it back, and the day for the date field. A week or month that isn't this or next: `date`. */
export function choiceOf(due: TodoDue | null, today: string): { choice: DueChoice; date: string } {
    if (!due) return { choice: 'none', date: '' };
    for (const choice of DUE_CHOICES) {
        if (choice === 'none' || choice === 'date') continue;
        const made = dueOf(choice, today);
        if (made && made.day === due.day && made.within === due.within) return { choice, date: due.day };
    }
    return { choice: 'date', date: due.day };
}

/** One heading of a list on the screen: its open to-dos in the list's order, and its done ones, the most recent first. */
export interface TodoSection {
    headingId: Id | null;
    name: string | null;
    open: Todo[];
    done: Todo[];
}

/**
 * A list by heading: what is under no heading first (shown when there is any, or when the list has no headings), then each
 * heading in order. `kept`: to-dos ticked on the screen just now, each as it was before the tick; they stay with the open
 * ones, struck through, in the place they had (ticking unpins), so a wrong tick is easy to undo.
 */
export function sections(list: TodoList, todos: Todo[], kept: ReadonlyMap<Id, Todo> = new Map()): TodoSection[] {
    const order = (todo: Todo): Todo => kept.get(todo._id) ?? todo;
    const of = (headingId: Id | null, name: string | null): TodoSection => {
        const under = todos.filter((todo) => todo.listId === list._id && todo.headingId === headingId);
        const shown = (todo: Todo) => !todo.done || kept.has(todo._id);
        return {
            headingId,
            name,
            open: under.filter(shown).sort((a, b) => compareTodos(order(a), order(b), list.sort)),
            done: under.filter((todo) => !shown(todo)).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '') || b._id - a._id)
        };
    };
    const top = of(null, null);
    const rest = list.headings.map((heading) => of(heading._id, heading.name));
    return top.open.length || top.done.length || !rest.length ? [top, ...rest] : rest;
}

/** Steps done of all: "1/3"; '' with none. */
export function stepsText(todo: Todo): string {
    return todo.steps.length ? `${todo.steps.filter((step) => step.done).length}/${todo.steps.length}` : '';
}

// ------------------------------------------------------------------ the screen, for the bubble (docs/bubble.md)

/** A to-do as the bubble's screen gives it to Jarvis: `- [ ] Buy milk (todo 123) · Today · high · pinned · Doing · steps 1/3 · notes`. */
function screenTodo(todo: Todo, today: string, where?: string, stages: readonly TodoStage[] = []): string {
    const parts = [`- [${todo.done ? 'x' : ' '}] ${todo.title} (todo ${todo._id})`];
    if (where) parts.push(where);
    if (todo.due && !todo.done) parts.push(dueText(todo.due, today).text);
    if (todo.priority !== 'normal') parts.push(todo.priority);
    if (todo.pinned) parts.push('pinned');
    const stage = todo.done ? null : stageOf(todo, stages);
    if (stage) parts.push(stage.name);
    if (todo.estimate) parts.push(`~${estimateText(todo.estimate)}`);
    const steps = stepsText(todo);
    if (steps) parts.push(`steps ${steps}`);
    if (todo.notes) parts.push('notes');
    return parts.join(' · ');
}

/** The selected to-do, for the screen. */
function selectedItems(selected: Todo | null): ScreenItem[] {
    return selected ? [{ kind: 'todo', _id: selected._id, label: selected.title }] : [];
}

/** "Home › Repairs", for a to-do in the master. */
export function whereOf(item: Pick<TodoMasterItem, 'listName' | 'listIcon' | 'headingName'>): string {
    return `${item.listIcon ? `${item.listIcon} ` : ''}${item.listName}${item.headingName ? ` › ${item.headingName}` : ''}`;
}

/**
 * A list on screen, for Jarvis: the list and its id, then each heading with its open to-dos (and how many are done, not
 * shown). `folded`: the headings folded on screen, which are still listed (Jarvis may be asked about them), marked.
 */
export function listScreen(list: TodoList, todos: Todo[], today: string, selected: Todo | null, folded: (headingId: Id | null) => boolean, stages: readonly TodoStage[] = []): ScreenContext {
    const lines = [`List: ${list.icon ? `${list.icon} ` : ''}${list.name} (list ${list._id}), ordered ${list.sort === 'due' ? 'by due date' : 'by priority'}.`];
    for (const section of sections(list, todos)) {
        const name = section.name === null ? 'No heading' : `${section.name} (heading ${section.headingId})`;
        lines.push('', `## ${name}${folded(section.headingId) ? ' [folded on screen]' : ''}`);
        if (!section.open.length) lines.push('Nothing open.');
        for (const todo of section.open) lines.push(screenTodo(todo, today, undefined, stages));
        if (section.done.length) lines.push(`Done: ${section.done.length} (hidden)`);
    }
    return { app: 'todo', title: `${t('menu.item.todo')} › ${list.name}`, selected: selectedItems(selected), view: lines.join('\n') };
}

/** The master on screen, for Jarvis: the lists it is built from, then each part with its to-dos and where they are. */
export function masterScreen(view: TodoMasterView, today: string, selected: Todo | null, folded: (part: string) => boolean, stages: readonly TodoStage[] = []): ScreenContext {
    const shown = view.lists.filter((list) => list.inMaster).map((list) => `${list.name} (list ${list._id})`);
    const left = view.lists.filter((list) => !list.inMaster).map((list) => `${list.name} (list ${list._id})`);
    const lines = [`The master to-do: built from the lists ${shown.join(', ') || 'none'}${left.length ? `; left out: ${left.join(', ')}` : ''}.`];
    for (const part of view.parts) {
        if (!part.todos.length) continue;
        lines.push('', `## ${t(PART_LABEL[part.part])}${folded(part.part) ? ' [folded on screen]' : ''}`);
        for (const todo of part.todos) lines.push(screenTodo(todo, today, whereOf(todo), stages));
    }
    return { app: 'todo', title: `${t('menu.item.todo')} › ${t('assistant.todo.master')}`, selected: selectedItems(selected), view: lines.join('\n') };
}

// ------------------------------------------------------------------ stages and the Now board (docs/todos.md)

/** The stage a to-do is in, among these; null when none, or when its stage was removed (it is then off the board). */
export function stageOf(todo: Pick<Todo, 'stage'>, stages: readonly TodoStage[]): TodoStage | null {
    return todo.stage === null ? null : (stages.find((stage) => stage.id === todo.stage) ?? null);
}

/** A stage's name with its icon: "🔧 Doing". */
export function stageLabel(stage: TodoStage): string {
    return `${stage.icon ? `${stage.icon} ` : ''}${stage.name}`;
}

/** How long a to-do has been in its stage, shortly: "today", "1 d", "12 d". */
export function stageAge(stageAt: string | null, today: string): string {
    if (!stageAt) return '';
    const days = Math.max(0, daysBetween(localDay(new Date(stageAt)), today));
    return days === 0 ? t('assistant.todo.stageToday') : t('assistant.todo.stageDays', { days });
}

/** An estimate in short words, with its "about": "~30 min", "~3½ h"; '' with none. */
export function estimateLabel(minutes: number | null): string {
    return minutes ? `~${estimateText(minutes)}` : '';
}

/** The board's columns as shown: only the lists shown (`shown` null: every list), the estimates added up again. */
export function boardColumns(view: TodoBoardView, shown: ReadonlySet<Id> | null): TodoBoardView['columns'] {
    return view.columns.map((column) => {
        const todos = shown === null ? column.todos : column.todos.filter((todo) => shown.has(todo.listId));
        return { ...column, todos, minutes: todos.reduce((sum, todo) => sum + (todo.estimate ?? 0), 0) };
    });
}

/** Whether a column is past its limit: its header turns amber (a warning only). */
export function overLimit(column: { stage: TodoStage; todos: unknown[] }): boolean {
    return column.stage.limit !== undefined && column.todos.length > column.stage.limit;
}

/** The board on screen, for Jarvis: the lists shown, then each column with its to-dos, where they are, and how long. */
export function boardScreen(view: TodoBoardView, shown: ReadonlySet<Id> | null, today: string, selected: Todo | null): ScreenContext {
    const names = view.lists.filter((list) => shown === null || shown.has(list._id)).map((list) => `${list.name} (list ${list._id})`);
    const lines = [`The Now board: the to-dos in a stage, a column per stage, ${shown === null ? 'every list' : `only ${names.join(', ') || 'no list'}`}.`];
    for (const column of boardColumns(view, shown)) {
        const count = column.stage.limit ? `${column.todos.length} of ${column.stage.limit}` : String(column.todos.length);
        lines.push('', `## ${column.stage.name} (${count}${column.minutes ? `, ~${estimateText(column.minutes)}` : ''})`);
        if (!column.todos.length) lines.push('Nothing in it.');
        column.todos.forEach((todo, at) => {
            const parts = [`${at + 1}. ${todo.title} (todo ${todo._id})`, whereOf(todo)];
            const age = stageAge(todo.stageAt, today);
            if (age) parts.push(age);
            if (todo.stageNote) parts.push(todo.stageNote);
            if (todo.estimate) parts.push(`~${estimateText(todo.estimate)}`);
            if (todo.due) parts.push(dueText(todo.due, today).text);
            if (todo.priority !== 'normal') parts.push(todo.priority);
            lines.push(parts.join(' · '));
        });
    }
    return { app: 'todo', title: `${t('menu.item.todo')} › ${t('assistant.todo.now')}`, selected: selectedItems(selected), view: lines.join('\n') };
}
