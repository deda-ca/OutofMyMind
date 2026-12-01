import { describe, expect, it } from 'vitest';
import { compareMaster, compareTodos, endOfMonth, endOfWeek, isOverdue, masterPart, type TodoOrderable } from '../index.ts';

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
