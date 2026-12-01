import { describe, expect, it } from 'vitest';

import { parseV1Todo } from '../../src/utility/todo-import.ts';
import { describeDue, parseDue } from '../../src/utility/when.ts';

// To-do lists (docs/todos.md): what the model says about a due day, and v1's to-do files brought over.

// Wednesday 2 December 2026, 10:00 local.
const NOW = new Date(2026, 11, 2, 10, 0);

describe('parseDue', () => {
    it('reads days, weeks and months as people say them', () => {
        expect(parseDue('today', NOW)).toEqual({ day: '2026-12-02', within: 'day' });
        expect(parseDue('tomorrow', NOW)).toEqual({ day: '2026-12-03', within: 'day' });
        expect(parseDue('by friday', NOW)).toEqual({ day: '2026-12-04', within: 'day' });
        expect(parseDue('this week', NOW)).toEqual({ day: '2026-12-06', within: 'week' });
        expect(parseDue('by the end of the week', NOW)).toEqual({ day: '2026-12-06', within: 'week' });
        expect(parseDue('next week', NOW)).toEqual({ day: '2026-12-13', within: 'week' });
        expect(parseDue('end of month', NOW)).toEqual({ day: '2026-12-31', within: 'month' });
        expect(parseDue('next month', NOW)).toEqual({ day: '2027-01-31', within: 'month' });
        expect(parseDue('in 3 days', NOW)).toEqual({ day: '2026-12-05', within: 'day' });
        expect(parseDue('in 2 weeks', NOW)).toEqual({ day: '2026-12-16', within: 'day' });
        expect(parseDue('Dec 24', NOW)).toEqual({ day: '2026-12-24', within: 'day' });
        expect(parseDue('24th of December', NOW)).toEqual({ day: '2026-12-24', within: 'day' });
        // Already past this year: next year's.
        expect(parseDue('november 3', NOW)).toEqual({ day: '2027-11-03', within: 'day' });
        expect(parseDue('2027-01-15', NOW)).toEqual({ day: '2027-01-15', within: 'day' });
        expect(parseDue('none', NOW)).toBeNull();
        expect(parseDue('someday', NOW)).toBeNull();
        expect(() => parseDue('soonish', NOW)).toThrow(/isn't a due date I understand/);
        expect(() => parseDue('feb 30', NOW)).toThrow(/isn't a valid date/);
    });

    it('says it back', () => {
        expect(describeDue({ day: '2026-12-02', within: 'day' }, NOW)).toBe('today');
        expect(describeDue({ day: '2026-12-04', within: 'day' }, NOW)).toBe('Friday 4 December');
        expect(describeDue({ day: '2026-12-06', within: 'week' }, NOW)).toBe('this week (by Sunday 6 December)');
        expect(describeDue({ day: '2026-12-13', within: 'week' }, NOW)).toBe('the week ending (by Sunday 13 December)');
        expect(describeDue({ day: '2026-12-31', within: 'month' }, NOW)).toBe('this month (by Thursday 31 December)');
        expect(describeDue({ day: '2026-11-30', within: 'day' }, NOW)).toBe('overdue: was due Monday 30 November (2 days ago)');
    });
});

describe('parseV1Todo', () => {
    const FILE = [
        '# To Do - JustWash',
        '',
        '- [ ] Before any heading · added 2026-11-01 09:00',
        '## Home',
        '',
        '- [ ] Call Orkin (877-819-5061) · added 2026-11-09 16:00 · [P1] · due 2026-11-20',
        '  - [ ] Find the contract · added 2026-11-09 16:00',
        '  - [x] Ask about mice',
        '  - a line of notes',
        '- [x] Fix dryer — install belt · added 2026-11-09 16:00 · P1 · done 2026-11-09 20:00 — took 45 minutes',
        '- [ ] DUE:2026-11-30 contract complete · added 2026-11-09 16:00',
        '- [ ] DUE:2027-09-01 — compare rates [P3] · added 2026-11-09 16:00',
        '## Empty',
        'A line that is not a to-do.'
    ].join('\n');

    it('reads the name, headings, stamps, steps and notes', () => {
        const list = parseV1Todo(FILE);
        expect(list.name).toBe('JustWash');
        expect(list.headings).toEqual(['Home', 'Empty']);
        expect(list.todos.map((todo) => [todo.heading, todo.title, todo.priority, todo.due, todo.done])).toEqual([
            [null, 'Before any heading', 'normal', null, false],
            [0, 'Call Orkin (877-819-5061)', 'high', '2026-11-20', false],
            [0, 'Fix dryer — install belt', 'high', null, true],
            [0, 'contract complete', 'normal', '2026-11-30', false],
            [0, 'compare rates', 'low', '2027-09-01', false]
        ]);
        const orkin = list.todos[1]!;
        expect(orkin.steps).toEqual([
            { title: 'Find the contract', done: false },
            { title: 'Ask about mice', done: true }
        ]);
        expect(orkin.notes).toBe('a line of notes');
        expect(orkin.createdAt).toEqual(new Date(2026, 10, 9, 16, 0));
        const dryer = list.todos[2]!;
        expect(dryer.doneAt).toEqual(new Date(2026, 10, 9, 20, 0));
        expect(dryer.notes).toBe('took 45 minutes');
    });

    it('keeps "To-do" as a name, and has none without a title', () => {
        expect(parseV1Todo('# To-do\n- [ ] x').name).toBe('To-do');
        expect(parseV1Todo('- [ ] x').name).toBeNull();
    });
});
