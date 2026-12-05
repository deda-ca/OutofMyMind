import { describe, expect, it } from 'vitest';
import type { Todo, TodoList } from '@jarvis/api';

import {
    DUE_CHOICES,
    boardColumns,
    boardScreen,
    choiceOf,
    dueOf,
    dueText,
    estimateLabel,
    listScreen,
    masterScreen,
    overLimit,
    sections,
    stageLabel,
    stageOf,
    stepsText
} from '../src/pages/assistant/common/todo.ts';
import { dropIndex, dropSide, moved, stepIndex } from '../src/pages/assistant/common/todo-drag.ts';

// The To-do screen's helpers (docs/todos.md): due days in words, the due choices, and a list by heading.

// Wednesday 2 December 2026.
const TODAY = '2026-12-02';

function todo(change: Partial<Todo> = {}): Todo {
    return {
        _id: 1,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
        listId: 1,
        headingId: null,
        title: 'Tap',
        notes: '',
        steps: [],
        priority: 'normal',
        due: null,
        pinned: false,
        master: 'auto',
        done: false,
        doneAt: null,
        createdBy: { kind: 'screen' },
        stage: null,
        stageAt: null,
        stageNote: '',
        stageOrder: 0,
        estimate: null,
        order: null,
        ...change
    };
}

const LIST: TodoList = {
    _id: 1,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    name: 'Home',
    icon: '',
    inMaster: true,
    sort: 'due',
    headings: [
        { _id: 10, name: 'Repairs' },
        { _id: 11, name: 'Errands' }
    ],
    order: 0,
    open: 0,
    overdue: 0
};

describe('dueText', () => {
    it('says a due day the short way, and whether it is overdue or close', () => {
        expect(dueText({ day: TODAY, within: 'day' }, TODAY)).toEqual({ text: 'Today', overdue: false, soon: true });
        expect(dueText({ day: '2026-12-03', within: 'day' }, TODAY)).toEqual({ text: 'Tomorrow', overdue: false, soon: true });
        expect(dueText({ day: '2026-12-04', within: 'day' }, TODAY).text).toBe('Fri 4 Dec');
        expect(dueText({ day: '2026-12-06', within: 'week' }, TODAY).text).toBe('This week');
        expect(dueText({ day: '2026-12-13', within: 'week' }, TODAY).text).toBe('By Sun 13 Dec');
        expect(dueText({ day: '2026-12-31', within: 'month' }, TODAY).text).toBe('This month');
        expect(dueText({ day: '2027-01-04', within: 'day' }, TODAY).text).toBe('Mon 4 Jan 2027');
        expect(dueText({ day: '2026-11-30', within: 'day' }, TODAY)).toEqual({ text: 'Overdue · Mon 30 Nov', overdue: true, soon: false });
    });
});

describe('due choices', () => {
    it('turns each choice into a due day and back', () => {
        expect(dueOf('week', TODAY)).toEqual({ day: '2026-12-06', within: 'week' });
        expect(dueOf('nextMonth', TODAY)).toEqual({ day: '2027-01-31', within: 'month' });
        expect(dueOf('date', TODAY, '2026-12-24')).toEqual({ day: '2026-12-24', within: 'day' });
        expect(dueOf('date', TODAY, '')).toBeNull();
        expect(dueOf('none', TODAY)).toBeNull();
        for (const choice of DUE_CHOICES.filter((item) => item !== 'none' && item !== 'date')) expect(choiceOf(dueOf(choice, TODAY), TODAY).choice).toBe(choice);
        // A week that is neither this nor next: kept as its day.
        expect(choiceOf({ day: '2026-12-27', within: 'week' }, TODAY)).toEqual({ choice: 'date', date: '2026-12-27' });
    });
});

describe('sections', () => {
    it('puts a list’s to-dos under its headings, in its order, done ones apart', () => {
        const later = todo({ _id: 2, headingId: 10, title: 'Later', due: { day: '2026-12-20', within: 'day' } });
        const soon = todo({ _id: 3, headingId: 10, title: 'Soon', due: { day: '2026-12-03', within: 'day' } });
        const done = todo({ _id: 4, headingId: 10, title: 'Done', done: true, doneAt: '2026-12-01T12:00:00.000Z' });
        const out = sections(LIST, [later, soon, done]);
        expect(out.map((section) => [section.name, section.open.map((item) => item.title), section.done.map((item) => item.title)])).toEqual([
            ['Repairs', ['Soon', 'Later'], ['Done']],
            ['Errands', [], []]
        ]);
        expect(sections({ ...LIST, sort: 'priority' }, [later, todo({ _id: 5, headingId: 10, title: 'High', priority: 'high' })])[0]!.open.map((item) => item.title)).toEqual(['High', 'Later']);
    });

    it('keeps a to-do ticked just now with the open ones, in the place it had before the tick', () => {
        const pinned = todo({ _id: 2, headingId: 10, title: 'Pinned', pinned: true });
        const other = todo({ _id: 3, headingId: 10, title: 'Other', due: { day: '2026-12-03', within: 'day' } });
        const ticked = { ...pinned, done: true, pinned: false, doneAt: '2026-12-03T12:00:00.000Z' };
        const [section] = sections(LIST, [ticked, other], new Map([[pinned._id, pinned]]));
        expect(section!.open.map((item) => [item.title, item.done])).toEqual([
            ['Pinned', true],
            ['Other', false]
        ]);
        expect(section!.done).toEqual([]);
    });

    it('shows what is under no heading first, and that part alone for a list with no headings', () => {
        expect(sections(LIST, [todo()]).map((section) => section.name)).toEqual([null, 'Repairs', 'Errands']);
        expect(sections({ ...LIST, headings: [] }, []).map((section) => section.name)).toEqual([null]);
    });

    it('counts steps done', () => {
        expect(
            stepsText(
                todo({
                    steps: [
                        { title: 'a', done: true },
                        { title: 'b', done: false }
                    ]
                })
            )
        ).toBe('1/2');
        expect(stepsText(todo())).toBe('');
    });
});

describe('the screen, for the bubble', () => {
    it('gives a list by heading, with ids, what each to-do carries, the selection and the folded headings', () => {
        const milk = todo({ _id: 5, title: 'Buy milk', headingId: 11, priority: 'high', pinned: true, due: { day: TODAY, within: 'day' }, notes: 'oat' });
        const done = todo({ _id: 6, title: 'Old', headingId: 11, done: true, doneAt: '2026-12-01T12:00:00.000Z' });
        const screen = listScreen(LIST, [milk, done], TODAY, milk, (headingId) => headingId === 10);
        expect(screen).toMatchObject({ app: 'todo', title: 'To-do › Home', selected: [{ kind: 'todo', _id: 5, label: 'Buy milk' }] });
        expect(screen.view).toBe(
            [
                'List: Home (list 1), ordered by due date.',
                '',
                '## Repairs (heading 10) [folded on screen]',
                'Nothing open.',
                '',
                '## Errands (heading 11)',
                '- [ ] Buy milk (todo 5) · Today · high · pinned · notes',
                'Done: 1 (hidden)'
            ].join('\n')
        );
        expect(listScreen(LIST, [], TODAY, null, () => false).selected).toEqual([]);
    });

    it('gives the master by part, with where each to-do is', () => {
        const item = { ...todo({ _id: 7, title: 'Call Orkin' }), listName: 'Home', listIcon: '🏠', headingName: 'Repairs' };
        const screen = masterScreen(
            {
                parts: [
                    { part: 'today', todos: [item] },
                    { part: 'later', todos: [] }
                ],
                lists: [LIST, { ...LIST, _id: 2, name: 'Work', inMaster: false }]
            },
            TODAY,
            null,
            () => false
        );
        expect(screen.title).toBe('To-do › Master to-do');
        expect(screen.view).toBe(['The master to-do: built from the lists Home (list 1); left out: Work (list 2).', '', '## Today', '- [ ] Call Orkin (todo 7) · 🏠 Home › Repairs'].join('\n'));
    });
});

describe('stages and the Now board', () => {
    const DOING = { id: 'doing', name: 'Doing', icon: '🔧', limit: 1 };
    const WAITING = { id: 'waiting', name: 'Waiting', icon: '⏳' };
    const where = { listName: 'Home', listIcon: '', headingName: null };

    it('finds a to-do’s stage, and none when its stage was removed', () => {
        expect(stageOf(todo({ stage: 'doing' }), [DOING])).toBe(DOING);
        expect(stageOf(todo({ stage: 'gone' }), [DOING])).toBeNull();
        expect(stageOf(todo(), [DOING])).toBeNull();
        expect(stageLabel(DOING)).toBe('🔧 Doing');
        expect(estimateLabel(90)).toBe('~1½ h');
        expect(estimateLabel(null)).toBe('');
    });

    it('filters the columns by list, adds the estimates up again, and says when a column is past its limit', () => {
        const home = { ...todo({ _id: 1, stage: 'doing', estimate: 30 }), ...where };
        const work = { ...todo({ _id: 2, listId: 2, stage: 'doing', estimate: 60 }), ...where, listName: 'Work' };
        const view = {
            columns: [
                { stage: DOING, todos: [home, work], minutes: 90 },
                { stage: WAITING, todos: [], minutes: 0 }
            ],
            lists: [LIST, { ...LIST, _id: 2, name: 'Work' }]
        };
        expect(overLimit(view.columns[0]!)).toBe(true);
        expect(overLimit(view.columns[1]!)).toBe(false);
        const [doing] = boardColumns(view, new Set([2]));
        expect(doing!.todos.map((item) => item._id)).toEqual([2]);
        expect(doing!.minutes).toBe(60);
        expect(boardColumns(view, null)[0]!.minutes).toBe(90);
        const screen = boardScreen(view, new Set([1]), TODAY, null);
        expect(screen.view).toBe(
            [
                'The Now board: the to-dos in a stage, a column per stage, only Home (list 1).',
                '',
                '## Doing (1 of 1, ~30 min)',
                '1. Tap (todo 1) · Home · ~30 min',
                '',
                '## Waiting (0)',
                'Nothing in it.'
            ].join('\n')
        );
    });
});

describe('dragging', () => {
    it('tells the half the pointer is in', () => {
        const rect = { top: 100, height: 20, left: 0, width: 200 };
        expect(dropSide({ clientX: 0, clientY: 105 }, rect)).toBe('before');
        expect(dropSide({ clientX: 0, clientY: 115 }, rect)).toBe('after');
        expect(dropSide({ clientX: 150, clientY: 105 }, rect, true)).toBe('after');
    });

    it('counts the place of a drop as the server does: without the dragged one, nor one ticked just now', () => {
        const items = [{ id: 1 }, { id: 2 }, { id: 3, counts: false }, { id: 4 }];
        expect(dropIndex(items, 1, { id: 4, side: 'before' })).toBe(1);
        expect(dropIndex(items, 1, { id: 4, side: 'after' })).toBe(2);
        expect(dropIndex(items, 4, { id: 1, side: 'before' })).toBe(0);
        expect(dropIndex(items, 9, null)).toBe(3);
    });

    it('steps one place up or down, and moves an item in a list', () => {
        expect(stepIndex([1, 2, 3], 2, -1)).toBe(0);
        expect(stepIndex([1, 2, 3], 2, 1)).toBe(2);
        expect(stepIndex([1, 2, 3], 1, -1)).toBeNull();
        expect(stepIndex([1, 2, 3], 3, 1)).toBeNull();
        expect(moved(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a']);
        expect(moved(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b']);
    });
});
