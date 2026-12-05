import { describe, expect, it } from 'vitest';
import {
    ORDER_STEP,
    compareCards,
    compareMaster,
    compareTodos,
    endOfMonth,
    endOfWeek,
    estimateText,
    isOverdue,
    masterPart,
    orderAt,
    orderKey,
    parseEstimate,
    placeDrop,
    type TodoOrderable
} from '../index.ts';

// To-do lists (docs/todos.md): the order of a list and the master's parts, shared by the server and the screen.

// Wednesday 2 December 2026.
const TODAY = '2026-12-02';
let nextId = 1;
const todo = (fields: Partial<TodoOrderable> = {}): TodoOrderable => ({ _id: nextId++, createdAt: '2026-11-01T10:00:00Z', priority: 'normal', due: null, pinned: false, ...fields });

describe('due days', () => {
    it('ends a week on Sunday and a month on its last day', () => {
        expect(endOfWeek(TODAY)).toBe('2026-12-06');
        expect(endOfWeek('2026-12-06')).toBe('2026-12-06');
        expect(endOfWeek('2026-12-07')).toBe('2026-12-13');
        expect(endOfMonth(TODAY)).toBe('2026-12-31');
        expect(endOfMonth('2027-02-10')).toBe('2027-02-28');
    });

    it('is overdue only once its day, week or month is over', () => {
        expect(isOverdue({ day: '2026-12-01', within: 'day' }, TODAY)).toBe(true);
        expect(isOverdue({ day: TODAY, within: 'day' }, TODAY)).toBe(false);
        expect(isOverdue({ day: '2026-12-06', within: 'week' }, TODAY)).toBe(false);
        expect(isOverdue(null, TODAY)).toBe(false);
    });
});

describe('masterPart', () => {
    it('puts each to-do in its part', () => {
        expect(masterPart(todo({ pinned: true, due: { day: '2026-11-01', within: 'day' } }), TODAY)).toBe('pinned');
        expect(masterPart(todo({ due: { day: '2026-11-30', within: 'week' } }), TODAY)).toBe('overdue');
        expect(masterPart(todo({ due: { day: TODAY, within: 'day' } }), TODAY)).toBe('today');
        expect(masterPart(todo({ due: { day: '2026-12-04', within: 'day' } }), TODAY)).toBe('week');
        expect(masterPart(todo({ due: { day: '2026-12-06', within: 'week' } }), TODAY)).toBe('week');
        expect(masterPart(todo({ due: { day: '2026-12-31', within: 'month' } }), TODAY)).toBe('month');
        expect(masterPart(todo({ due: { day: '2027-01-15', within: 'day' } }), TODAY)).toBe('later');
        expect(masterPart(todo(), TODAY)).toBe('later');
    });

    it('treats the most important priority with no date as this week', () => {
        expect(masterPart(todo({ priority: 'high' }), TODAY)).toBe('week');
        expect(masterPart(todo({ priority: 'low' }), TODAY)).toBe('later');
    });

    it('keeps "this week" out of Today on its last day', () => {
        expect(masterPart(todo({ due: { day: '2026-12-06', within: 'week' } }), '2026-12-06')).toBe('week');
    });
});

describe('compareTodos', () => {
    const soonLow = todo({ priority: 'low', due: { day: '2026-12-03', within: 'day' } });
    const laterHigh = todo({ priority: 'high', due: { day: '2026-12-20', within: 'day' } });
    const none = todo();
    const pinned = todo({ pinned: true, priority: 'low' });

    it('orders by due day, then priority, pinned first', () => {
        expect([none, laterHigh, pinned, soonLow].sort((a, b) => compareTodos(a, b, 'due'))).toEqual([pinned, soonLow, laterHigh, none]);
    });

    it('orders by priority, then due day, pinned first', () => {
        expect([none, soonLow, pinned, laterHigh].sort((a, b) => compareTodos(a, b, 'priority'))).toEqual([pinned, laterHigh, none, soonLow]);
    });

    it('orders a master part by priority whatever the pin', () => {
        expect([soonLow, laterHigh].sort(compareMaster)).toEqual([laterHigh, soonLow]);
    });

    it('puts the oldest first when all else is equal', () => {
        const older = todo({ createdAt: '2026-10-01T00:00:00Z' });
        const newer = todo({ createdAt: '2026-11-15T00:00:00Z' });
        expect([newer, older].sort((a, b) => compareTodos(a, b))).toEqual([older, newer]);
    });
});

describe('the manual order (docs/todos.md, Dragging)', () => {
    it('breaks the sort’s ties, in place of the oldest first, and in the master too', () => {
        const older = todo({ createdAt: '2026-10-01T00:00:00Z', order: 5_000_000_000_000 });
        const newer = todo({ createdAt: '2026-11-15T00:00:00Z' });
        expect([older, newer].sort((a, b) => compareTodos(a, b))).toEqual([newer, older]);
        expect([older, newer].sort(compareMaster)).toEqual([newer, older]);
        expect(orderKey(newer)).toBe(Date.parse('2026-11-15T00:00:00Z'));
    });

    it('puts one between its neighbours, and numbers them all again only when there is no room', () => {
        expect(orderAt([], 0)).toEqual({ moved: 0, others: null });
        expect(orderAt([10, 20], 1)).toEqual({ moved: 15, others: null });
        expect(orderAt([10, 20], 0)).toEqual({ moved: 10 - ORDER_STEP, others: null });
        expect(orderAt([10, 20], 9)).toEqual({ moved: 20 + ORDER_STEP, others: null });
        expect(orderAt([7, 7, 7], 1)).toEqual({ moved: 7 + ORDER_STEP, others: [7, 7 + 2 * ORDER_STEP, 7 + 3 * ORDER_STEP] });
    });

    const at = (order: number, fields: Partial<TodoOrderable> = {}) => todo({ order, ...fields });

    it('by priority: a drop among another priority takes theirs, and lands where it was dropped', () => {
        const high1 = at(1, { priority: 'high' });
        const high2 = at(2, { priority: 'high' });
        const normal = at(3);
        const low = at(4, { priority: 'low' });
        const moved = at(5, { priority: 'low' });
        const drop = placeDrop(moved, [high1, high2, normal, low], 1, 'priority');
        expect(drop.priority).toBe('high');
        expect(drop.order).toBe(1.5);
        // Between normal and low: it is low already, so it stays low, first of the lows.
        expect(placeDrop(moved, [high1, high2, normal, low], 3, 'priority')).toMatchObject({ priority: 'low', order: 4 - ORDER_STEP });
    });

    it('by due date: never changes the due day, and lands at the nearest place its day allows', () => {
        const friday = { day: '2026-12-04', within: 'day' } as const;
        const monday = { day: '2026-12-07', within: 'day' } as const;
        const a = at(1, { due: friday });
        const b = at(2, { due: friday });
        const c = at(3, { due: monday });
        const moved = at(9, { due: friday });
        // Dropped among Monday's: it stays Friday's, last of them (just before Monday's first).
        expect(placeDrop(moved, [a, b, c], 3, 'due')).toMatchObject({ priority: 'normal', order: 2 + ORDER_STEP });
        // Dropped between Friday's two: there.
        expect(placeDrop(moved, [a, b, c], 1, 'due').order).toBe(1.5);
        // Alone with its due day: nothing to break, its order stays.
        expect(placeDrop(at(9, { due: monday }), [a, b], 0, 'due').order).toBeNull();
    });

    it('keeps pinned first: an open one dropped among the pinned lands after them', () => {
        const pinned = at(1, { pinned: true });
        const open = at(2);
        expect(placeDrop(at(9), [pinned, open], 0, 'due').order).toBe(2 - ORDER_STEP);
    });

    it('numbers the run again when the drop has no room', () => {
        const a = at(4);
        const b = at(4);
        const drop = placeDrop(at(9), [a, b], 1, 'due');
        expect(drop.order).toBe(4 + ORDER_STEP);
        expect([...drop.others]).toEqual([
            [a._id, 4],
            [b._id, 4 + 2 * ORDER_STEP]
        ]);
    });

    it('orders a column by its place, then when each came in', () => {
        const first = { _id: 1, stageOrder: 1, stageAt: '2026-12-02T10:00:00Z' };
        const second = { _id: 2, stageOrder: 2, stageAt: '2026-12-01T10:00:00Z' };
        expect([second, first].sort(compareCards)).toEqual([first, second]);
    });
});

describe('estimates', () => {
    it('reads one as it was said', () => {
        expect(parseEstimate('2 hours')).toBe(120);
        expect(parseEstimate('about 30 min')).toBe(30);
        expect(parseEstimate('~1h30')).toBe(90);
        expect(parseEstimate('an hour and a half')).toBe(90);
        expect(parseEstimate('two hours')).toBe(120);
        expect(parseEstimate('half an hour')).toBe(30);
        expect(parseEstimate('half a day')).toBe(240);
        expect(parseEstimate('a day')).toBe(480);
        expect(parseEstimate('45')).toBe(45);
        expect(parseEstimate('none')).toBeNull();
        expect(() => parseEstimate('a while')).toThrow(/isn't an estimate I understand/);
        expect(() => parseEstimate('0 min')).toThrow();
    });

    it('says one shortly', () => {
        expect(estimateText(30)).toBe('30 min');
        expect(estimateText(120)).toBe('2 h');
        expect(estimateText(210)).toBe('3½ h');
        expect(estimateText(70)).toBe('1 h 10 min');
        // And reads back what it wrote.
        for (const minutes of [30, 120, 210, 70]) expect(parseEstimate(estimateText(minutes))).toBe(minutes);
    });
});
