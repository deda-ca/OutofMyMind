import { describe, expect, it } from 'vitest';
import type { Todo, TodoList } from '@jarvis/api';

import { DUE_CHOICES, choiceOf, dueOf, dueText, listScreen, masterScreen, sections, stepsText } from '../src/pages/assistant/common/todo.ts';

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
