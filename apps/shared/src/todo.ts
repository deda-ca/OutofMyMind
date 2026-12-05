// To-do lists (docs/todos.md): the rules the server and the client share, so the master to-do and a list are ordered
// the same on the screen and in what Jarvis is told. Days are local calendar days written `YYYY-MM-DD`.

import { parseSpokenDuration } from './when.ts';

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
    /** Its place among those the sort can't tell apart, once dragged; null or none: by when it was made. */
    order?: number | null;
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

/**
 * A to-do's manual order (docs/todos.md, Dragging): the number it was dragged to, or, until it is dragged, when it was
 * made (so "the oldest first" stays the order nobody chose). The last tie-breaker of a list and of the master.
 */
export function orderKey(todo: Pick<TodoOrderable, 'createdAt' | 'order'>): number {
    return todo.order ?? time(todo.createdAt);
}

/** Pinned first, then by `sort`: everything but the manual order. 0: the sort can't tell them apart. */
function compareSorted(a: TodoOrderable, b: TodoOrderable, sort: TodoSort): number {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const byDue = dueKey(a) < dueKey(b) ? -1 : dueKey(a) > dueKey(b) ? 1 : 0;
    const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
    return sort === 'priority' ? byPriority || byDue : byDue || byPriority;
}

/** The order of a list's open to-dos: pinned first, then by `sort`, then the order they were dragged into (else the oldest first). */
export function compareTodos(a: TodoOrderable, b: TodoOrderable, sort: TodoSort = 'due'): number {
    return compareSorted(a, b, sort) || orderKey(a) - orderKey(b) || a._id - b._id;
}

/** The order within one of the master's parts: the most important first, then the soonest due, then the manual order. */
export function compareMaster(a: TodoOrderable, b: TodoOrderable): number {
    return compareTodos({ ...a, pinned: false }, { ...b, pinned: false }, 'priority');
}

// ------------------------------------------------------------------ manual order (docs/todos.md, Dragging)

/** The gap left between two orders when they are numbered: room for many drops between them before they must be again. */
export const ORDER_STEP = 1024;

/**
 * An order between two neighbours' (`undefined`: none on that side): their middle, or a step past the one there is.
 * null when there is no room left between them (they are equal, or too close): the caller numbers them all again.
 */
export function orderBetween(before: number | undefined, after: number | undefined): number | null {
    if (before === undefined && after === undefined) return 0;
    if (before === undefined) return after! - ORDER_STEP;
    if (after === undefined) return before + ORDER_STEP;
    const middle = (before + after) / 2;
    return middle > before && middle < after ? middle : null;
}

/**
 * The orders after putting one thing at `index` among others whose orders are `keys` (in order): its own, and only
 * when there was no room, the others' too (`others`, in the same order), numbered again `ORDER_STEP` apart.
 */
export function orderAt(keys: readonly number[], index: number): { moved: number; others: number[] | null } {
    const at = Math.max(0, Math.min(index, keys.length));
    const between = orderBetween(keys[at - 1], keys[at]);
    if (between !== null) return { moved: between, others: null };
    const start = keys[0] ?? 0;
    return { moved: start + at * ORDER_STEP, others: keys.map((_, i) => start + (i < at ? i : i + 1) * ORDER_STEP) };
}

/** What a drop in a list changes: the to-do's priority (only by priority) and order, and the others' orders when they had to be numbered again. */
export interface TodoDrop {
    priority: TodoPriority;
    /** Its new order; null: as it is (nothing the sort can't tell from it, so the order has nothing to break). */
    order: number | null;
    /** The others numbered again, by id: only when there was no room between two. */
    others: Map<number, number>;
}

/**
 * Where a to-do dropped at `index` among `others` (the heading's open to-dos in the list's order, without it) lands
 * (docs/todos.md, Dragging). The sort still rules; the drop breaks its ties:
 *
 * - **by priority**, a drop among to-dos of another priority gives it theirs (the one above, else the one below);
 * - **by due date**, its due day never changes: it lands at the nearest place its own due day and priority allow, so
 *   the screen never fights the drop;
 * - pinned stays first: an open one never lands among the pinned, nor a pinned one among the rest.
 */
export function placeDrop<T extends TodoOrderable>(moved: T, others: readonly T[], index: number, sort: TodoSort): TodoDrop {
    const at = Math.max(0, Math.min(index, others.length));
    let priority = moved.priority;
    if (sort === 'priority' && !moved.pinned) {
        const above = others[at - 1] && !others[at - 1]!.pinned ? others[at - 1] : undefined;
        const below = others[at] && !others[at]!.pinned ? others[at] : undefined;
        if (above?.priority !== priority && below?.priority !== priority) priority = above?.priority ?? below?.priority ?? priority;
    }
    const placed = { ...moved, priority };
    // The run of others the sort can't tell from it: it lands in that run, as near the drop as it can.
    const first = others.filter((other) => compareSorted(other, placed, sort) < 0).length;
    const run = others.filter((other) => compareSorted(other, placed, sort) === 0);
    if (!run.length) return { priority, order: null, others: new Map() };
    const { moved: order, others: again } = orderAt(run.map(orderKey), Math.max(0, Math.min(at - first, run.length)));
    return { priority, order, others: new Map(again ? run.map((other, i) => [other._id, again[i]!]) : []) };
}

// ------------------------------------------------------------------ stages (docs/todos.md, Stages and the Now board)

/** A stage, as the settings keep it (`todo.stages`): its id never changes, so renaming it doesn't touch a to-do. */
export interface TodoStage {
    id: string;
    name: string;
    /** One emoji, or empty. */
    icon: string;
    /** More than this in it turns its column's header amber: a warning, never refused. */
    limit?: number | undefined;
}

/** The stages Jarvis starts with. */
export const TODO_DEFAULT_STAGES: readonly TodoStage[] = [
    { id: 'doing', name: 'Doing', icon: '' },
    { id: 'next', name: 'Next', icon: '' },
    { id: 'waiting', name: 'Waiting', icon: '' }
];

/** What a card on the board is ordered by: its place in its column, then when it came in. */
export interface TodoCardOrderable {
    _id: number;
    stageOrder: number;
    stageAt: Date | string | null;
}

/** The order of a column on the board. */
export function compareCards(a: TodoCardOrderable, b: TodoCardOrderable): number {
    const at = (card: TodoCardOrderable) => (card.stageAt === null ? 0 : time(card.stageAt));
    return a.stageOrder - b.stageOrder || at(a) - at(b) || a._id - b._id;
}

// ------------------------------------------------------------------ estimates

const NUMBER_WORDS: [string, number][] = [
    ['forty-five', 45],
    ['one', 1],
    ['two', 2],
    ['three', 3],
    ['four', 4],
    ['five', 5],
    ['six', 6],
    ['seven', 7],
    ['eight', 8],
    ['nine', 9],
    ['ten', 10],
    ['eleven', 11],
    ['twelve', 12],
    ['fifteen', 15],
    ['twenty', 20],
    ['thirty', 30],
    ['forty', 40],
    ['fifty', 50],
    ['sixty', 60],
    ['ninety', 90]
];

/** The most an estimate may be, in minutes: a week, around the clock. */
export const TODO_ESTIMATE_MAX = 7 * 24 * 60;

/** A day of work, in minutes: "a day" as an estimate is 8 hours, not 24. */
const WORK_DAY = 8 * 60;

/**
 * An estimate as it was said → minutes: "2 hours", "about 30 min", "1h30", "an hour and a half", "two hours", "half a
 * day" (4 hours), "a day" (8 hours of work), "90" (minutes). "none", "no" or nothing → null (no estimate). Throws a
 * `RangeError` in words the model can act on when it can't read it.
 */
export function parseEstimate(text: string): number | null {
    let said = text
        .trim()
        .toLowerCase()
        .replace(/[~≈]/g, ' ')
        // As `estimateText` writes it: "3½ h".
        .replace(/(\d*)½/g, (_, n: string) => String(Number(n || 0) + 0.5))
        .replace(/\b(about|around|roughly|maybe|approximately|approx|probably|or so|tops|at most|max)\b\.?/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!said || /^(none|no|nothing|no estimate|clear|unknown)$/.test(said)) return null;
    said = said.replace(/\ba couple of\b/g, '2').replace(/\ba few\b/g, '3');
    for (const [word, value] of NUMBER_WORDS) said = said.replace(new RegExp(`\\b${word}\\b`, 'g'), String(value));
    said = said
        .replace(/\bhalf an? day\b/g, `${WORK_DAY / 2}m`)
        .replace(/\b(?:an?|1) day\b/g, `${WORK_DAY}m`)
        .replace(/(\d+(?:\.\d+)?) ?(?:d|days?)\b/g, (_, n: string) => `${Number(n) * WORK_DAY}m`)
        .replace(/\ban hour and a half\b/g, '90m')
        .replace(/\b(\d+)h(\d+)\b/g, '$1h $2m');
    let minutes: number;
    try {
        minutes = parseSpokenDuration(said) / 60_000;
    } catch {
        throw new RangeError(`"${text}" isn't an estimate I understand (e.g. "30 min", "2 hours", "1h30", "half a day").`);
    }
    if (!(minutes > 0) || minutes > TODO_ESTIMATE_MAX) throw new RangeError(`"${text}" isn't an estimate I can keep: between a minute and a week.`);
    return Math.max(1, Math.round(minutes));
}

/** An estimate in short words: "30 min", "2 h", "3½ h", "1 h 10 min". */
export function estimateText(minutes: number): string {
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (rest === 0) return `${hours} h`;
    if (rest === 30) return `${hours}½ h`;
    return `${hours} h ${rest} min`;
}
