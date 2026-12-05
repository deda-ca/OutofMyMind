import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkFields, fieldWords, fieldsToStored, nameWords, normalizeField, nounFromName, prepareRecord, storedToFields, titleFieldOf } from '../../src/models/record-fields.ts';
import { formatDay, formatMoment, parseSaidDay, parseSaidMoment, resolveRelative } from '../../src/models/record-dates.ts';
import type { RecordField, RecordFieldInput } from '../../src/types/index.ts';

// Records' fields and dates (docs/records.md, Fields): every kind and option to the stored schema and info and back, a
// record's defaults, empty values and the one-item choice, and dates as said, with a fixed clock in a time zone with
// daylight saving (Toronto: -5 in winter, -4 in summer; it fell back on 1 Nov 2026 and springs forward on 8 Mar 2026).

beforeAll(() => vi.stubEnv('TZ', 'America/Toronto'));
afterAll(() => vi.unstubAllEnvs());

/** Saturday 5 December 2026, 17:04 in Toronto. */
const NOW = new Date('2026-12-05T22:04:00.000Z');

const EVERY_KIND: RecordFieldInput[] = [
    { name: 'at', kind: 'datetime', required: true, default: 'now' },
    { name: 'on', kind: 'date', default: 'today', description: 'The day it was done.' },
    { name: 'food', kind: 'text', required: true },
    { name: 'notes', kind: 'text', max: 4000 },
    { name: 'calories', kind: 'number', unit: 'kcal', min: 0, description: 'Estimated when unsure.' },
    { name: 'servings', kind: 'number', integer: true, min: 1, max: 20, default: 1 },
    { name: 'meal', kind: 'choice', options: ['Morning', 'Lunch', 'Evening'], default: 'Lunch' },
    { name: 'homemade', kind: 'yesNo', default: false }
];

describe('the fields as stored', () => {
    it('makes every kind and option into JSON Schema and info, and reads them back as they were', () => {
        const fields = EVERY_KIND.map(normalizeField);
        const stored = fieldsToStored(fields, { description: 'What was eaten', noun: ['meal', 'meals'], title: 'food', icon: '🍽️' });
        expect(stored.schema).toEqual({
            type: 'object',
            properties: {
                at: { type: 'string', format: 'date-time' },
                on: { type: 'string', format: 'date' },
                food: { type: 'string', minLength: 1, maxLength: 1000 },
                notes: { type: 'string', minLength: 1, maxLength: 4000 },
                calories: { type: 'number', minimum: 0 },
                servings: { type: 'integer', minimum: 1, maximum: 20 },
                meal: { type: 'string', enum: ['Morning', 'Lunch', 'Evening'] },
                homemade: { type: 'boolean' }
            },
            required: ['at', 'food'],
            additionalProperties: false
        });
        expect(stored.info).toEqual({
            description: 'What was eaten',
            noun: ['meal', 'meals'],
            title: 'food',
            icon: '🍽️',
            fields: {
                at: { default: 'now' },
                on: { default: 'today', description: 'The day it was done.' },
                calories: { unit: 'kcal', description: 'Estimated when unsure.' },
                servings: { default: 1 },
                meal: { default: 'Lunch' },
                homemade: { default: false }
            }
        });
        expect(storedToFields(stored.schema, stored.info)).toEqual(fields);
    });

    it('leaves out what isn’t a kind’s, and reads a schema with no info', () => {
        expect(normalizeField({ name: 'x', kind: 'text', unit: 'kg', options: ['a'], max: 1000 })).toEqual({ name: 'x', kind: 'text', required: false });
        expect(storedToFields({ type: 'object', properties: { a: { type: 'number' } }, required: ['a'] }, undefined)).toEqual([{ name: 'a', kind: 'number', required: true }]);
        expect(storedToFields(null, undefined)).toEqual([]);
    });

    it('refuses fields in words: names, kinds’ options, defaults that aren’t their kind’s', () => {
        expect(checkFields(EVERY_KIND)).toEqual([]);
        expect(checkFields([])).toEqual(['A collection needs at least one field.']);
        const issues = checkFields([
            { name: 'Bad-name', kind: 'text' },
            { name: 'odometer', kind: 'number' },
            { name: 'odoMeter', kind: 'number' },
            { name: 'place', kind: 'text', unit: 'km' },
            { name: 'meal', kind: 'choice' },
            { name: 'size', kind: 'choice', options: ['S', 's'] },
            { name: 'cost', kind: 'number', min: 10, max: 5 },
            { name: 'when', kind: 'datetime', default: 'today' },
            { name: 'day', kind: 'date', default: 'yesterday' },
            { name: 'kind', kind: 'choice', options: ['A'], default: 'B' },
            { name: 'note', kind: 'text', max: 50_000 }
        ]);
        expect(issues).toEqual([
            'Field "Bad-name": a name is a letter, then letters and digits, at most 40, camelCase ("bodyFat").',
            'Field odoMeter: there is another field by that name.',
            'Field place: only a number has a unit.',
            'Field meal: a choice needs its options (1 to 50).',
            'Field size: two options are alike.',
            'Field cost: its min is more than its max.',
            'Field when: its default of a date and time is "now".',
            'Field day: its default of a date is "today" or a day ("2026-12-05").',
            "Field kind: its default must be one of A (got 'B').",
            "Field note: a text's max is 1 to 20000 characters."
        ]);
    });

    it('names a record from the collection, and the field that names one', () => {
        expect(nounFromName('oilChange')).toEqual(['oil change', 'oil changes']);
        expect(nounFromName('user.glass')).toEqual(['glass', 'glasses']);
        expect(nounFromName('entry')).toEqual(['entry', 'entries']);
        expect(nameWords('bodyFat')).toBe('Body fat');
        const fields = EVERY_KIND.map(normalizeField);
        expect(titleFieldOf(fields, 'meal')).toBe('meal');
        expect(titleFieldOf(fields, 'gone')).toBe('food'); // the first required text
        expect(
            titleFieldOf(
                fields.filter((field) => field.name !== 'food'),
                null
            )
        ).toBe('notes'); // the first text
        expect(
            titleFieldOf(
                [
                    { name: 'cost', kind: 'number', required: false },
                    { name: 'on', kind: 'date', required: true }
                ],
                undefined
            )
        ).toBe('on');
        expect(titleFieldOf([{ name: 'cost', kind: 'number', required: false }], undefined)).toBeNull();
    });

    it('says a field in words for the model', () => {
        const [at, on, , , calories, servings, meal] = EVERY_KIND.map(normalizeField);
        expect(fieldWords(at!)).toBe('at: date and time, required, default now');
        expect(fieldWords(on!)).toBe('on: date, default today, The day it was done');
        expect(fieldWords(calories!)).toBe('calories: number (kcal), at least 0, Estimated when unsure');
        expect(fieldWords(servings!)).toBe('servings: whole number, at least 1, at most 20, default 1');
        expect(fieldWords(meal!)).toBe('meal: one of Morning, Lunch, Evening, default Lunch');
    });
});

describe('a record made ready to store', () => {
    const fields: RecordField[] = EVERY_KIND.map(normalizeField);

    it('fills the defaults (now, today, a value), takes empty values out and a one-item list as the choice', () => {
        const { record, issues } = prepareRecord(fields, { food: 'Apple', notes: '', calories: null, meal: ['Evening'] }, { now: NOW });
        expect(issues).toEqual([]);
        expect(record).toEqual({ at: '2026-12-05T22:04:00.000Z', on: '2026-12-05', food: 'Apple', servings: 1, meal: 'Evening', homemade: false });
    });

    it('takes plain words for numbers, yes or no and a choice, and dates as said', () => {
        const { record, issues } = prepareRecord(fields, { at: 'yesterday 7pm', on: 'friday', food: 'Soup', calories: '1,250', homemade: 'yes', meal: 'lunch', servings: '2' }, { now: NOW });
        expect(issues).toEqual([]);
        expect(record).toMatchObject({ at: '2026-12-05T00:00:00.000Z', on: '2026-12-04', calories: 1250, homemade: true, meal: 'Lunch', servings: 2 });
    });

    it('refuses in words: a field it hasn’t, a value of the wrong kind, a missing required one, a list for one value', () => {
        const { issues } = prepareRecord(fields, { calroies: 95, calories: 'about 95', servings: 2.5, meal: ['Lunch', 'Evening'], at: 'whenever', food: '  ' }, { now: NOW });
        expect(issues).toEqual([
            "has no field 'calroies' (fields: at, on, food, notes, calories, servings, meal, homemade)",
            'meal takes one value (got a list of 2)',
            expect.stringMatching(/^at: "whenever" isn't a time I understand/),
            'food is required',
            "calories must be a number (got 'about 95')",
            'servings must be a whole number (got 2.5)'
        ]);
    });

    it('changes a record: merged over it, null or "" takes a field off, no default filled in, required still checked', () => {
        const current = { _id: 7, at: '2026-12-05T17:00:00.000Z', food: 'Apple', calories: 95, meal: 'Evening' };
        expect(prepareRecord(fields, { calories: null, meal: '' }, { now: NOW, current })).toEqual({ record: { at: '2026-12-05T17:00:00.000Z', food: 'Apple' }, issues: [] });
        expect(prepareRecord(fields, { food: null }, { now: NOW, current }).issues).toEqual(['food is required']);
    });
});

describe('dates as said, in the owner’s time zone', () => {
    it('is in Toronto', () => {
        expect(NOW.getHours()).toBe(17);
        expect(new Date('2026-07-01T12:00:00Z').getTimezoneOffset()).toBe(240);
    });

    it('works out a moment', () => {
        const local = (text: string) => {
            const date = parseSaidMoment(text, NOW);
            return `${date.toDateString()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
        };
        expect(local('now')).toBe('Sat Dec 05 2026 17:04');
        expect(local('this morning at 8')).toBe('Sat Dec 05 2026 08:00');
        expect(local('this evening at 7')).toBe('Sat Dec 05 2026 19:00');
        expect(local('yesterday 7pm')).toBe('Fri Dec 04 2026 19:00');
        expect(local('7pm yesterday')).toBe('Fri Dec 04 2026 19:00');
        expect(local('last night at 11')).toBe('Fri Dec 04 2026 23:00');
        expect(local('last night at 1')).toBe('Sat Dec 05 2026 01:00'); // after midnight
        expect(local('last night')).toBe('Fri Dec 04 2026 19:00');
        expect(local('this afternoon')).toBe('Sat Dec 05 2026 15:00');
        expect(local('yesterday afternoon at 3')).toBe('Fri Dec 04 2026 15:00');
        expect(local('this morning')).toBe('Sat Dec 05 2026 08:00');
        expect(local('friday 08:30')).toBe('Fri Dec 04 2026 08:30');
        expect(local('saturday')).toBe('Sat Dec 05 2026 17:04'); // today, with no time: now
        expect(local('monday')).toBe('Mon Nov 30 2026 12:00'); // another day with no time: its noon
        expect(local('last saturday')).toBe('Sat Nov 28 2026 12:00');
        expect(local('next monday 9am')).toBe('Mon Dec 07 2026 09:00');
        expect(local('dec 1 at 6:15 pm')).toBe('Tue Dec 01 2026 18:15');
        expect(local('2026-12-04 19:30')).toBe('Fri Dec 04 2026 19:30');
        expect(local('2026-12-04T19:30')).toBe('Fri Dec 04 2026 19:30');
        expect(parseSaidMoment('2026-12-04T19:30:00Z', NOW).toISOString()).toBe('2026-12-04T19:30:00.000Z');
        expect(local('-2h')).toBe('Sat Dec 05 2026 15:04');
        expect(local('2 hours ago')).toBe('Sat Dec 05 2026 15:04');
        expect(local('30 minutes ago')).toBe('Sat Dec 05 2026 16:34');
        expect(local('8')).toBe('Sat Dec 05 2026 08:00');
        expect(() => parseSaidMoment('whenever', NOW)).toThrow(/isn't a time I understand/);
        expect(() => parseSaidMoment('2026-02-30 10:00', NOW)).toThrow();
    });

    it('works out a moment across a daylight-saving change', () => {
        const after = new Date('2026-11-02T15:00:00.000Z'); // Monday 2 Nov, 10:00 EST, the day after it fell back
        expect(parseSaidMoment('yesterday 9am', after).toISOString()).toBe('2026-11-01T14:00:00.000Z'); // 09:00 EST
        expect(parseSaidMoment('saturday 9am', after).toISOString()).toBe('2026-10-31T13:00:00.000Z'); // 09:00 EDT
        expect(parseSaidMoment('-24h', after).toISOString()).toBe('2026-11-01T15:00:00.000Z'); // 24 hours: 10:00 EST the day before
    });

    it('works out a day', () => {
        expect(parseSaidDay('today', NOW)).toBe('2026-12-05');
        expect(parseSaidDay('yesterday', NOW)).toBe('2026-12-04');
        expect(parseSaidDay('friday', NOW)).toBe('2026-12-04');
        expect(parseSaidDay('on March 1', NOW)).toBe('2026-03-01');
        expect(parseSaidDay('Dec 4', NOW)).toBe('2026-12-04');
        expect(parseSaidDay('dec 28', NOW)).toBe('2025-12-28'); // a log is of what happened: last year's
        expect(parseSaidDay('4 december 2025', NOW)).toBe('2025-12-04');
        expect(parseSaidDay('-2d', NOW)).toBe('2026-12-03');
        expect(parseSaidDay('3 days ago', NOW)).toBe('2026-12-02');
        expect(parseSaidDay('2026-12-01', NOW)).toBe('2026-12-01');
        expect(parseSaidDay('yesterday 7pm', NOW)).toBe('2026-12-04');
        expect(parseSaidDay('2026-12-05T03:00:00Z', NOW)).toBe('2026-12-04'); // 22:00 the day before, in Toronto
        expect(() => parseSaidDay('soon', NOW)).toThrow(/isn't a day I understand/);
    });

    it('says them back with the weekday', () => {
        expect(formatDay('2026-12-05', NOW)).toBe('Sat 5 Dec');
        expect(formatDay('2025-12-28', NOW)).toBe('Sun 28 Dec 2025');
        expect(formatMoment('2026-12-06T00:04:00.000Z', NOW)).toBe('19:04 today');
        expect(formatMoment('2026-12-04T13:00:00.000Z', NOW)).toBe('Fri 4 Dec 08:00');
    });
});

describe('dates relative to now, for a query', () => {
    const local = (text: string, now = NOW) => {
        const date = resolveRelative(text, now);
        return `${date.toDateString()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    };

    it('resolves each one', () => {
        expect(local('now')).toBe('Sat Dec 05 2026 17:04');
        expect(local('today')).toBe('Sat Dec 05 2026 00:00');
        expect(local('yesterday')).toBe('Fri Dec 04 2026 00:00');
        expect(local('tomorrow')).toBe('Sun Dec 06 2026 00:00');
        expect(local('startOfWeek')).toBe('Mon Nov 30 2026 00:00');
        expect(local('startOfMonth')).toBe('Tue Dec 01 2026 00:00');
        expect(local('startOfYear')).toBe('Thu Jan 01 2026 00:00');
        expect(local('-30d')).toBe('Thu Nov 05 2026 17:04');
        expect(local('-12h')).toBe('Sat Dec 05 2026 05:04');
        expect(local('-2w')).toBe('Sat Nov 21 2026 17:04');
        expect(local('+3d')).toBe('Tue Dec 08 2026 17:04');
        expect(local('2026-12-04')).toBe('Fri Dec 04 2026 00:00');
        expect(local('2026-12-04T19:30')).toBe('Fri Dec 04 2026 19:30');
        expect(resolveRelative('2026-12-04T19:30:00Z', NOW).toISOString()).toBe('2026-12-04T19:30:00.000Z');
        expect(() => resolveRelative('-3mo', NOW)).toThrow(/isn't a date a query takes/);
    });

    it('starts a week on Monday, and a day at its local midnight, across a daylight-saving change', () => {
        const sunday = new Date('2026-11-01T17:00:00.000Z'); // Sunday 1 Nov, 12:00 EST, the day it fell back (a 25-hour day)
        expect(resolveRelative('today', sunday).toISOString()).toBe('2026-11-01T04:00:00.000Z'); // midnight EDT
        expect(resolveRelative('tomorrow', sunday).toISOString()).toBe('2026-11-02T05:00:00.000Z'); // midnight EST
        expect(local('startOfWeek', sunday)).toBe('Mon Oct 26 2026 00:00');
        // -7d is 7 × 24 hours: across the change, an hour off the wall clock.
        expect(local('-7d', new Date('2026-11-05T17:00:00.000Z'))).toBe('Thu Oct 29 2026 13:00');
        const spring = new Date('2026-03-09T16:00:00.000Z'); // Monday 9 Mar, 12:00 EDT, the day after it sprang forward
        expect(resolveRelative('yesterday', spring).toISOString()).toBe('2026-03-08T05:00:00.000Z'); // midnight EST
    });
});
