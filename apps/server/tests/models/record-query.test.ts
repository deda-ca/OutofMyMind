import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkQuery, runQuery, type CheckedQuery, type QueryOptions } from '../../src/models/record-query.ts';
import type { RecordField, RecordQuery, RecordRow } from '../../src/types/index.ts';

// The query (docs/records.md, The query): each operator by kind, each relative date with a fixed clock in a time zone
// with daylight saving (Toronto), a `date` field by day, sort with empties last, paging, each figure, and the refusals' words.

beforeAll(() => vi.stubEnv('TZ', 'America/Toronto'));
afterAll(() => vi.unstubAllEnvs());

/** Saturday 5 December 2026, 17:04 in Toronto. */
const NOW = new Date('2026-12-05T22:04:00.000Z');
const OPTIONS: QueryOptions = { now: NOW, defaultLimit: 20, maxLimit: 200 };

const MEAL: RecordField[] = [
    { name: 'at', kind: 'datetime', required: true, default: 'now' },
    { name: 'meal', kind: 'choice', required: false, options: ['Morning', 'Lunch', 'Afternoon', 'Evening'] },
    { name: 'food', kind: 'text', required: true },
    { name: 'calories', kind: 'number', required: false, unit: 'kcal' },
    { name: 'homemade', kind: 'yesNo', required: false }
];

/** Toronto times: 5 Dec is today, 4 Dec yesterday. */
const MEALS: RecordRow[] = [
    { _id: 1, at: '2026-11-20T13:00:00.000Z', meal: 'Lunch', food: 'Café au lait', calories: 120 },
    { _id: 2, at: '2026-12-04T17:30:00.000Z', meal: 'Lunch', food: 'Turkey sandwich', calories: 385, homemade: true },
    { _id: 3, at: '2026-12-05T04:30:00.000Z', meal: 'Evening', food: 'Apple', calories: 95 }, // 23:30 on 4 Dec, Toronto
    { _id: 4, at: '2026-12-05T05:30:00.000Z', food: 'Water' }, // 00:30 on 5 Dec, Toronto
    { _id: 5, at: '2026-12-05T17:22:00.000Z', meal: 'Lunch', food: 'Coffee', calories: 23, homemade: false },
    { _id: 6, at: '2026-12-05T17:22:00.000Z', meal: 'Lunch', food: 'Turkey sandwich', calories: 385 }
];

const OIL: RecordField[] = [
    { name: 'on', kind: 'date', required: true, default: 'today' },
    { name: 'odometer', kind: 'number', required: false, unit: 'km' },
    { name: 'cost', kind: 'number', required: false, unit: '$' },
    { name: 'place', kind: 'text', required: false }
];
const OIL_CHANGES: RecordRow[] = [
    { _id: 10, on: '2025-11-30', odometer: 72000, cost: 70, place: 'Jiffy Lube' },
    { _id: 11, on: '2026-03-08', odometer: 76100, cost: 75, place: 'Canadian Tire' },
    { _id: 12, on: '2026-07-14', odometer: 80300, cost: 82, place: 'jiffy lube' },
    { _id: 13, on: '2026-12-05', odometer: 84200, cost: 79, place: 'Jiffy' }
];

function checked(query: Omit<RecordQuery, 'collection'>, fields = MEAL, collection = 'user.meal', options = OPTIONS): CheckedQuery {
    const result = checkQuery({ collection, ...query }, fields, options);
    if ('issues' in result) throw new Error(result.issues.join('\n'));
    return result.query;
}

function ids(query: Omit<RecordQuery, 'collection'>, records = MEALS, fields = MEAL, collection = 'user.meal'): number[] {
    const result = runQuery(records, checked(query, fields, collection));
    if (result.kind !== 'rows') throw new Error('not rows');
    return result.rows.map((row) => row._id);
}

function figure(query: Omit<RecordQuery, 'collection'>, records = MEALS, fields = MEAL, collection = 'user.meal') {
    return runQuery(records, checked(query, fields, collection));
}

function issues(query: Omit<RecordQuery, 'collection'>, fields = MEAL): string[] {
    const result = checkQuery({ collection: 'user.meal', ...query }, fields, OPTIONS);
    return 'issues' in result ? result.issues : [];
}

describe('the operators, by kind', () => {
    it('text: equal and not without case or accents, in, contains words, empty', () => {
        expect(ids({ where: { food: 'cafe AU lait' } })).toEqual([1]);
        expect(ids({ where: { food: { eq: 'turkey sandwich' } } })).toEqual([6, 2]);
        expect(ids({ where: { food: { ne: 'turkey sandwich' } } })).toEqual([5, 4, 3, 1]);
        expect(ids({ where: { food: { in: ['apple', 'WATER'] } } })).toEqual([4, 3]);
        expect(ids({ where: { food: { contains: 'sandwich turkey' } } })).toEqual([6, 2]);
        expect(ids({ where: { food: { contains: 'café' } } })).toEqual([1]);
        expect(ids({ where: { food: { empty: false } } })).toHaveLength(6);
    });

    it('number: more and less than, at least and most, equal, in, empty', () => {
        expect(ids({ where: { calories: { gt: 95 } } })).toEqual([6, 2, 1]);
        expect(ids({ where: { calories: { gte: 95, lt: 385 } } })).toEqual([3, 1]);
        expect(ids({ where: { calories: { lte: 95 } } })).toEqual([5, 3]);
        expect(ids({ where: { calories: 385 } })).toEqual([6, 2]);
        expect(ids({ where: { calories: { in: [23, 95] } } })).toEqual([5, 3]);
        expect(ids({ where: { calories: { ne: 385 } } })).toEqual([5, 4, 3, 1]); // not equal: no value counts
        expect(ids({ where: { calories: { empty: true } } })).toEqual([4]);
    });

    it('a choice: exactly one of its options, in, empty', () => {
        expect(ids({ where: { meal: 'Lunch' } })).toEqual([6, 5, 2, 1]);
        expect(ids({ where: { meal: { in: ['Evening', 'Morning'] } } })).toEqual([3]);
        expect(ids({ where: { meal: { empty: true } } })).toEqual([4]);
    });

    it('yes or no', () => {
        expect(ids({ where: { homemade: true } })).toEqual([2]);
        expect(ids({ where: { homemade: { ne: true } } })).toEqual([6, 5, 4, 3, 1]);
        expect(ids({ where: { homemade: { empty: true } } })).toEqual([6, 4, 3, 1]);
    });

    it('a date and time: on a local day, after (at or after) and before (strictly), from now or a day', () => {
        expect(ids({ where: { at: { on: 'today' } } })).toEqual([6, 5, 4]); // 00:30 today is today; 23:30 yesterday isn't
        expect(ids({ where: { at: 'today' } })).toEqual([6, 5, 4]); // a plain value is on that day
        expect(ids({ where: { at: { on: '-1d' } } })).toEqual([3, 2]);
        expect(ids({ where: { at: { on: 'yesterday' } } })).toEqual([3, 2]);
        expect(ids({ where: { at: { on: '2026-12-04' } } })).toEqual([3, 2]);
        expect(ids({ where: { at: { after: 'startOfWeek', before: 'today' } } })).toEqual([3, 2]);
        expect(ids({ where: { at: { after: '-24h' } } })).toEqual([6, 5, 4, 3]); // since 17:04 yesterday
        expect(ids({ where: { at: { after: '2026-12-05T12:22' } } })).toEqual([6, 5]); // 12:22 Toronto, at or after
        expect(ids({ where: { at: { before: '2026-12-05T12:22' } } })).toEqual([4, 3, 2, 1]);
        expect(ids({ where: { at: { ne: 'today' } } })).toEqual([3, 2, 1]);
    });

    it('a date: by day, wherever it is read', () => {
        expect(ids({ where: { on: { after: 'startOfYear' } } }, OIL_CHANGES, OIL, 'user.oilChange')).toEqual([13, 12, 11]);
        expect(ids({ where: { on: { on: 'today' } } }, OIL_CHANGES, OIL, 'user.oilChange')).toEqual([13]);
        // -7d on a date is the day 7 days ago or later; on 15 Jul, 14 Jul is in the last 7 days.
        const checked15 = checkQuery({ collection: 'user.oilChange', where: { on: { after: '-7d' } } }, OIL, { ...OPTIONS, now: new Date('2026-07-15T03:00:00.000Z') });
        expect('query' in checked15 && runQuery(OIL_CHANGES, checked15.query)).toMatchObject({ rows: [{ _id: 13 }, { _id: 12 }] });
        expect(ids({ where: { on: { before: '2026-03-08' } } }, OIL_CHANGES, OIL, 'user.oilChange')).toEqual([10]);
        expect(ids({ where: { on: { after: 'startOfYear' }, place: { contains: 'jiffy' } } }, OIL_CHANGES, OIL, 'user.oilChange')).toEqual([13, 12]);
    });
});

describe('sort and paging', () => {
    it('sorts newest first by the first date field unless told, empties last whatever the direction, ties by _id', () => {
        expect(ids({})).toEqual([6, 5, 4, 3, 2, 1]);
        expect(ids({ sort: ['calories', 'asc'] })).toEqual([5, 3, 1, 2, 6, 4]);
        expect(ids({ sort: ['calories', 'desc'] })).toEqual([6, 2, 1, 3, 5, 4]);
        expect(ids({ sort: ['meal', 'asc'] })).toEqual([1, 2, 5, 6, 3, 4]); // by the options' order: Lunch before Evening
        expect(ids({ sort: ['food', 'asc'] })).toEqual([3, 1, 5, 2, 6, 4]);
        expect(ids({ sort: ['_id', 'asc'] })).toEqual([1, 2, 3, 4, 5, 6]);
        expect(ids({}, MEALS, [{ name: 'food', kind: 'text', required: true }], 'user.meal')).toEqual([6, 5, 4, 3, 2, 1]); // no date: _id, newest first
    });

    it('pages, and says how many matched', () => {
        expect(runQuery(MEALS, checked({ limit: 2, skip: 2 }))).toEqual({ kind: 'rows', rows: [MEALS[3], MEALS[2]], total: 6 });
        expect(checked({}).limit).toBe(20);
        expect(checked({ limit: 1000 }).limit).toBe(200); // the tool's most
        expect(checked({ limit: 1000 }, MEAL, 'user.meal', { now: NOW, defaultLimit: 1000, maxLimit: 5000 }).limit).toBe(1000);
    });
});

describe('one figure', () => {
    it('sums, averages, counts, over every record that matches, records with no value left out', () => {
        expect(figure({ where: { at: { on: 'today' } }, sum: 'calories' })).toEqual({ kind: 'figure', value: 408, count: 2 });
        expect(figure({ where: { at: { on: 'today' } }, avg: 'calories' })).toEqual({ kind: 'figure', value: 204, count: 2 });
        expect(figure({ where: { at: { on: 'today' } }, count: true })).toEqual({ kind: 'figure', value: 3, count: 3 });
        expect(figure({ where: { at: { on: 'today' } }, count: 'calories' })).toEqual({ kind: 'figure', value: 2, count: 2 });
        expect(figure({ sum: 'calories', limit: 1, skip: 3, sort: ['_id', 'asc'] })).toEqual({ kind: 'figure', value: 1008, count: 5 }); // paging doesn't apply
        expect(figure({ where: { at: { on: 'tomorrow' } }, sum: 'calories' })).toEqual({ kind: 'figure', value: null, count: 0 });
    });

    it('takes the least and the most of a number or a date', () => {
        expect(figure({ min: 'calories' })).toEqual({ kind: 'figure', value: 23, count: 5 });
        expect(figure({ max: 'calories' })).toEqual({ kind: 'figure', value: 385, count: 5 });
        expect(figure({ max: 'at' })).toEqual({ kind: 'figure', value: '2026-12-05T17:22:00.000Z', count: 6 });
        expect(figure({ min: 'on' }, OIL_CHANGES, OIL, 'user.oilChange')).toEqual({ kind: 'figure', value: '2025-11-30', count: 4 });
        expect(figure({ where: { on: { after: 'startOfYear' } }, sum: 'cost' }, OIL_CHANGES, OIL, 'user.oilChange')).toEqual({ kind: 'figure', value: 236, count: 3 });
    });

    it('adds decimals without the float’s tail', () => {
        const rows: RecordRow[] = [
            { _id: 1, at: '2026-12-05T17:00:00.000Z', food: 'a', calories: 0.1 },
            { _id: 2, at: '2026-12-05T17:00:00.000Z', food: 'b', calories: 0.2 }
        ];
        expect(figure({ sum: 'calories' }, rows)).toMatchObject({ value: 0.3 });
    });
});

describe('the refusals, in words the model can act on', () => {
    it('names a field the collection hasn’t, with its fields', () => {
        expect(issues({ where: { protien: 5 } })).toEqual(["where.protien: user.meal has no field 'protien' (fields: at, meal, food, calories, homemade)"]);
        expect(issues({ sort: ['when', 'desc'] })).toEqual(["sort: user.meal has no field 'when' (fields: at, meal, food, calories, homemade)"]);
        expect(issues({ sum: 'kcal' })).toEqual(["sum: user.meal has no field 'kcal' (fields: at, meal, food, calories, homemade)"]);
    });

    it('says which operators fit a field', () => {
        expect(issues({ where: { calories: { contains: '9' } } })).toEqual(['where.calories: contains is for text; calories is a number (use gt, gte, lt, lte, eq, ne, in, empty)']);
        expect(issues({ where: { food: { gt: 3 } } })).toEqual(['where.food: gt is for numbers; food is text (use eq, ne, in, contains, empty)']);
        expect(issues({ where: { at: { gt: 3 } } })).toEqual(['where.at: gt is for numbers; at is a date and time (use on, after, before, eq, ne, empty)']);
        expect(issues({ where: { food: { on: 'today' } } })).toEqual(['where.food: on is for dates; food is text (use eq, ne, in, contains, empty)']);
    });

    it('refuses a value that isn’t the field’s', () => {
        expect(issues({ where: { meal: 'Snack' } })).toEqual(['where.meal.eq: "Snack" isn\'t one of meal\'s options (Morning, Lunch, Afternoon, Evening)']);
        expect(issues({ where: { calories: 'lots' } })).toEqual(['where.calories.eq: calories is a number (got "lots")']);
        expect(issues({ where: { homemade: 'yes' } })).toEqual(['where.homemade.eq: homemade is yes or no (got "yes")']);
        expect(issues({ where: { at: { after: 'last month' } } })[0]).toMatch(/^where\.at\.after: "last month" isn't a date a query takes: now, today/);
        expect(issues({ where: { at: { on: 5 as unknown as string } } })[0]).toMatch(/^where\.at\.on: takes a date/);
    });

    it('refuses figures that don’t fit, or more than one', () => {
        expect(issues({ sum: 'food' })).toEqual(['sum: sum is of a number; food is text']);
        expect(issues({ avg: 'at' })).toEqual(['avg: avg is of a number; at is a date and time (min and max take dates)']);
        expect(issues({ max: 'meal' })).toEqual(['max: max is of a number or a date; meal is a choice']);
        expect(issues({ sum: 'calories', count: true })).toEqual(['Ask for one figure at a time: sum and count were given (one of sum, avg, min, max, count).']);
    });
});
