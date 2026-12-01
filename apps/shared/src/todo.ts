// To-do lists (docs/todos.md): the rules the server and the client share, so the master to-do and a list are ordered
// the same on the screen and in what Jarvis is told. Days are local calendar days written `YYYY-MM-DD`.

/**
 * The priorities, most important first. To add one or rename one, change this list and give each its text in the
 * client's `en.ts` (`assistant.todo.priority.<id>`, `assistant.todo.priorityMark.<id>`): the server's checks, the order
 * and the screen follow from it. The first counts as urgent: with no due day it goes into the master's This week.
 */
export const TODO_PRIORITIES = ['high', 'normal', 'low'] as const;
export type TodoPriority = (typeof TODO_PRIORITIES)[number];
/** What a to-do gets when no priority is said. */
export const TODO_DEFAULT_PRIORITY: TodoPriority = 'normal';

/** How exact a due day is: that day, or by the end of its week or month ("this week"). */
export const TODO_DUE_WITHIN = ['day', 'week', 'month'] as const;
export type TodoDueWithin = (typeof TODO_DUE_WITHIN)[number];

/** When a to-do is due: a day (for a week or a month, its last day) and how exact it is. */
export interface TodoDue {
    day: string;
    within: TodoDueWithin;
}

/** How a list orders its to-dos: by due day (then priority), or by priority (then due day). Pinned are always first. */
export const TODO_SORTS = ['due', 'priority'] as const;
export type TodoSort = (typeof TODO_SORTS)[number];

/** The master's parts, in the order shown. */
export const TODO_MASTER_PARTS = ['pinned', 'overdue', 'today', 'week', 'month', 'later'] as const;
export type TodoMasterPart = (typeof TODO_MASTER_PARTS)[number];

/** What ordering and the master read from a to-do. */
export interface TodoOrderable {
    _id: number;
    createdAt: Date | string;
    priority: TodoPriority;
    due: TodoDue | null;
    pinned: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The local calendar day of a date: `2026-12-01`. */
export function localDay(date: Date): string {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A `YYYY-MM-DD` day as a local midnight. */
export function dayDate(day: string): Date {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(y!, m! - 1, d!);
}

/** The day `n` days after `day`. */
export function addDays(day: string, n: number): string {
    const date = dayDate(day);
    date.setDate(date.getDate() + n);
    return localDay(date);
}

/** The last day of the week `day` is in. Weeks run Monday to Sunday. */
export function endOfWeek(day: string): string {
    return addDays(day, (7 - dayDate(day).getDay()) % 7);
}

/** The last day of the month `day` is in. */
export function endOfMonth(day: string): string {
    const date = dayDate(day);
    return localDay(new Date(date.getFullYear(), date.getMonth() + 1, 0));
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
    return Math.round((dayDate(to).getTime() - dayDate(from).getTime()) / 86_400_000);
}

/** Past its day, week or month. */
export function isOverdue(due: TodoDue | null, today: string): boolean {
    return due !== null && due.day < today;
}

/** A priority's place: 0 is the most important. */
export function priorityRank(priority: TodoPriority): number {
    const at = TODO_PRIORITIES.indexOf(priority);
    return at < 0 ? TODO_PRIORITIES.indexOf(TODO_DEFAULT_PRIORITY) : at;
}

/** Where a to-do goes in the master (docs/todos.md, The master to-do). */
export function masterPart(todo: TodoOrderable, today: string): TodoMasterPart {
    if (todo.pinned) return 'pinned';
    const due = todo.due;
    if (due && due.day < today) return 'overdue';
    if (due && due.within === 'day' && due.day === today) return 'today';
    if (due ? due.day <= endOfWeek(today) : priorityRank(todo.priority) === 0) return 'week';
    if (due && due.day <= endOfMonth(today)) return 'month';
    return 'later';
}

const time = (value: Date | string) => (typeof value === 'string' ? Date.parse(value) : value.getTime());
const dueKey = (todo: TodoOrderable) => todo.due?.day ?? '9999-12-31';

/** The order of a list's open to-dos: pinned first, then by `sort`, then the oldest first. */
export function compareTodos(a: TodoOrderable, b: TodoOrderable, sort: TodoSort = 'due'): number {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const byDue = dueKey(a) < dueKey(b) ? -1 : dueKey(a) > dueKey(b) ? 1 : 0;
    const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
    const first = sort === 'priority' ? byPriority || byDue : byDue || byPriority;
    return first || time(a.createdAt) - time(b.createdAt) || a._id - b._id;
}

/** The order within one of the master's parts: the most important first, then the soonest due, then the oldest. */
export function compareMaster(a: TodoOrderable, b: TodoOrderable): number {
    return compareTodos({ ...a, pinned: false }, { ...b, pinned: false }, 'priority');
}
