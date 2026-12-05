import { describe, expect, it } from 'vitest';
import z from 'zod';

import {
    applyUpdate,
    buildForm,
    callFunction,
    checkAnswer,
    describeSurface,
    flatten,
    formSummary,
    formatDate,
    formatString,
    getAt,
    inputProblem,
    nestedComponentSchema,
    parsePointer,
    regexProblem,
    resolve,
    resolvePath,
    secretSlots,
    setAt,
    simple,
    toPointer,
    ui,
    validateSurface,
    type A2uiAction,
    type Surface
} from '../core/index.ts';
import { ACCOUNT, MEALS, WEIGHT, WORKOUT } from './fixtures/surfaces.ts';

describe('the data model', () => {
    it('reads and writes by JSON Pointer, making the way', () => {
        const data: Record<string, unknown> = { a: { 'b/c': [1, 2] } };
        expect(parsePointer('/a/b~1c/1')).toEqual(['a', 'b/c', '1']);
        expect(toPointer(['a', 'b/c', 1])).toBe('/a/b~1c/1');
        expect(getAt(data, '/a/b~1c/1')).toBe(2);
        expect(getAt(data, '/a/nothing/deeper')).toBeUndefined();
        setAt(data, '/x/0/name', 'Ann');
        expect(data.x).toEqual([{ name: 'Ann' }]);
        expect(() => setAt(data, '/__proto__/polluted', 1)).toThrow();
        expect(() => parsePointer('a/b')).toThrow();
    });

    it('resolves relative paths against a template’s item, and applies updates (null deletes)', () => {
        expect(resolvePath('food', { base: '/meals/2', index: 2 })).toBe('/meals/2/food');
        expect(resolvePath('/today', { base: '/meals/2' })).toBe('/today');
        let data: Record<string, unknown> = { a: 1, b: 2 };
        data = applyUpdate(data, '/a', null);
        expect(data).toEqual({ b: 2 });
        data = applyUpdate(data, '/c/d', 3);
        expect(data).toEqual({ b: 2, c: { d: 3 } });
        expect(applyUpdate(data, undefined, { fresh: true })).toEqual({ fresh: true });
    });
});

describe('the basic functions', () => {
    const data = { user: { name: 'Ann' }, n: 1234.5, items: ['a'], when: '2026-01-16T14:30:00', empty: '' };
    const run = (call: string, args: Record<string, unknown>) => callFunction({ '@call': call, args }, { data, timeZone: 'UTC' });

    it('checks: required, regex, length, numeric, email; empty passes all but required', () => {
        expect(run('required', { value: { '@path': '/empty' } })).toMatchObject({ valid: false });
        expect(run('required', { value: { '@path': '/items' } })).toEqual({ valid: true });
        expect(run('regex', { value: 'AB12', pattern: '^[A-Z]{2}\\d{2}$' })).toEqual({ valid: true });
        expect(run('regex', { value: 'ab', pattern: '^[A-Z]+$' })).toMatchObject({ valid: false });
        expect(run('length', { value: 'abc', max: 2 })).toMatchObject({ valid: false, code: 'TOO_LONG' });
        expect(run('numeric', { value: 5, min: 1, max: 10 })).toEqual({ valid: true });
        expect(run('numeric', { value: 50, max: 10 })).toMatchObject({ valid: false });
        expect(run('email', { value: 'a@b.co' })).toEqual({ valid: true });
        expect(run('email', { value: 'nope' })).toMatchObject({ valid: false });
        expect(run('email', { value: '' })).toEqual({ valid: true });
    });

    it('refuses patterns outside the dialect or that could backtrack for ever', () => {
        expect(regexProblem('(a+)+$')).toMatch(/too long/);
        expect(regexProblem('(a*)*b')).toMatch(/too long/);
        expect(regexProblem('(\\w)\\1')).toMatch(/backreferences/);
        expect(regexProblem('(?<=a)b')).toMatch(/lookbehind/);
        expect(regexProblem('(?<year>\\d+)')).toMatch(/named groups/);
        expect(regexProblem('\\p{L}+')).toMatch(/p\{/);
        expect(regexProblem('x'.repeat(257))).toMatch(/longer/);
        expect(regexProblem('^(ab|cd)+[0-9]{2,4}$')).toBeNull();
    });

    it('formats: formatString, formatNumber, formatCurrency, formatDate, pluralize', () => {
        expect(run('formatString', { value: 'Hello ${/user/name}, \\${not} ${formatNumber(value:${/n}, decimals:1)}' })).toBe('Hello Ann, ${not} 1,234.5');
        expect(run('formatNumber', { value: 1234.567, decimals: 2, grouping: false })).toBe('1234.57');
        expect(run('formatCurrency', { value: 3.5, currency: 'USD' })).toBe('$3.50');
        expect(formatDate('2026-01-16T14:30:00Z', 'MMM dd, yyyy', { timeZone: 'UTC' })).toBe('Jan 16, 2026');
        expect(formatDate('2026-01-16T14:30:00Z', "h:mm a 'at' EEEE", { timeZone: 'UTC' })).toBe('2:30 PM at Friday');
        expect(formatDate('2026-01-16T14:30:00Z', 'HH:mm', { timeZone: 'UTC' })).toBe('14:30');
        expect(run('pluralize', { value: 1, one: 'one item', other: 'items' })).toBe('one item');
        expect(run('pluralize', { value: 0, zero: 'none', other: 'items' })).toBe('none');
        expect(run('and', { values: [true, { '@call': 'not', args: { value: false } }] })).toBe(true);
        expect(run('or', { values: [false, false] })).toBe(false);
    });

    it('resolves dynamic values: literals, bindings, calls, @index in a template, @@ keys', () => {
        expect(resolve({ '@path': 'name' }, { data: { list: [{ name: 'x' }] }, scope: { base: '/list/0', index: 0 } })).toBe('x');
        expect(resolve({ '@call': '@index', args: { offset: 1 } }, { data: {}, scope: { base: '/list/4', index: 4 } })).toBe(5);
        expect(resolve({ '@@path': 'literal' }, { data: {} })).toEqual({ '@path': 'literal' });
        expect(formatString('${missing}', { data: {} })).toBe('');
    });
});

describe('nesting', () => {
    it('flattens inline children with ids from their type, and wraps several at the top in a Column', () => {
        const { components, errors } = flatten([
            { component: 'TextField', label: 'Exercise', value: { '@path': '/exercise' } },
            {
                component: 'Row',
                children: [
                    { component: 'TextField', label: 'Sets', value: { '@path': '/sets' } },
                    { component: 'TextField', id: 'weight', label: 'Weight', value: { '@path': '/weight' } }
                ]
            }
        ]);
        expect(errors).toEqual([]);
        expect(components.map((component) => [component.id, component.component])).toEqual([
            ['root', 'Column'],
            ['textField_1', 'TextField'],
            ['row_1', 'Row'],
            ['textField_2', 'TextField'],
            ['weight', 'TextField']
        ]);
        expect(components[0]!.children).toEqual(['textField_1', 'row_1']);
        expect(components[2]!.children).toEqual(['textField_2', 'weight']);
    });

    it('makes one component at the top the root, and keeps a flat list with a root as it is', () => {
        expect(flatten([{ component: 'Card', child: { component: 'Text', text: 'Hi' } }]).components.map((component) => component.id)).toEqual(['root', 'text_1']);
        const flat = (WORKOUT.components as unknown[]).slice();
        expect(flatten(flat).components.map((component) => component.id)).toEqual((WORKOUT.components as { id: string }[]).map((component) => component.id));
    });

    it('says what isn’t a component', () => {
        expect(flatten(['oops', { text: 'no type' }]).errors.map((error) => error.message)).toEqual([expect.stringContaining('needs its type')]);
    });
});

describe('a form', () => {
    const built = buildForm({
        surfaceId: 'form_call_7',
        components: [
            { component: 'TextField', label: 'Exercise', value: { '@path': '/exercise' } },
            { component: 'Row', children: [{ component: 'TextField', label: 'Sets', variant: 'number', value: { '@path': '/sets' } }] }
        ],
        data: { exercise: 'Bench press', sets: 3 },
        submit: 'Log it'
    });

    it('gets Submit and Cancel, each input in Submit’s context, and passes its profile', () => {
        expect(built.errors).toEqual([]);
        const submit = built.surface.components.find((component) => component.id === 'form_submit')!;
        expect(submit.action).toEqual({ event: { name: 'submit', userMessage: 'Log it', context: { exercise: { '@path': '/exercise' }, sets: { '@path': '/sets' } } } });
        expect(built.surface.components.find((component) => component.id === 'form_cancel')!.action).toEqual({ event: { name: 'cancel', userMessage: 'Cancel' } });
        expect(built.message).toEqual({ version: '1.0', createSurface: built.surface });
        expect(formSummary('Log a workout', built.surface)).toBe('Log a workout: Exercise, Sets');
    });

    it('keeps a model’s own event buttons, giving them the inputs', () => {
        const own = buildForm({
            surfaceId: 'form_x',
            components: [
                { component: 'TextField', label: 'Food', value: { '@path': '/food' } },
                { component: 'Row', children: [{ component: 'Button', child: { component: 'Text', text: 'Lunch' }, action: { event: { name: 'lunch' } } }] }
            ]
        });
        expect(own.errors).toEqual([]);
        expect(own.surface.components.some((component) => component.id === 'form_submit')).toBe(false);
        expect(own.surface.components.find((component) => component.component === 'Button')!.action).toEqual({ event: { name: 'lunch', context: { food: { '@path': '/food' } } } });
    });

    it('wraps a top that isn’t a Column, and is checked: a model’s form can’t hold a password', () => {
        const card = buildForm({ surfaceId: 'f', components: [{ component: 'Card', child: { component: 'TextField', label: 'A', value: { '@path': '/a' } } }] });
        expect(card.errors).toEqual([]);
        expect(card.surface.components[0]).toMatchObject({ id: 'root', component: 'Column', children: ['form_body', 'form_buttons'] });
        const secret = buildForm({ surfaceId: 'f', components: [ui.secretField('Password', 'vault.password')] });
        expect(secret.errors[0]!.message).toMatch(/Never ask for a password/);
        expect(buildForm({ surfaceId: 'f', components: [ui.secretField('Password', 'vault.password')] }, 'code').errors).toEqual([]);
        expect(secretSlots(buildForm({ surfaceId: 'f', components: [ui.secretField('Password', 'vault.password')] }, 'code').surface)).toEqual(['vault.password']);
    });
});

describe('checking an answer', () => {
    const form = WORKOUT as unknown as Surface;
    const action = (context: Record<string, unknown>, extra: Partial<A2uiAction> = {}): A2uiAction => ({
        name: 'submit',
        surfaceId: 'form_call_7',
        sourceComponentId: 'form_submit',
        timestamp: new Date().toISOString(),
        context,
        ...extra
    });

    it('takes a fitting answer and gives the data as answered', () => {
        const check = checkAnswer(form, action({ exercise: 'Squat', sets: 5, weight: 225 }));
        expect(check).toEqual({ ok: true, cancelled: false, data: { exercise: 'Squat', sets: 5, weight: 225 } });
        expect(checkAnswer(form, action({}, { name: 'cancel', sourceComponentId: 'form_cancel' }))).toMatchObject({ ok: true, cancelled: true });
    });

    it('refuses another form, a button that isn’t there, a key not asked, a number that isn’t one', () => {
        expect(checkAnswer(form, action({}, { surfaceId: 'other' }))).toMatchObject({ ok: false });
        expect(checkAnswer(form, action({}, { sourceComponentId: 'exercise' }))).toMatchObject({ ok: false, problem: expect.stringContaining('no such button') });
        expect(checkAnswer(form, action({}, { name: 'cancel' }))).toMatchObject({ ok: false });
        expect(checkAnswer(form, action({ admin: true }))).toMatchObject({ ok: false, problem: expect.stringContaining('admin') });
        expect(checkAnswer(form, action({ sets: 'three' }))).toMatchObject({ ok: false, problem: expect.stringContaining('number') });
    });

    it('fits values to their inputs and runs the declared checks', () => {
        const picker = { id: 'p', component: 'ChoicePicker', options: [{ label: 'A', value: 'a' }], value: { '@path': '/p' } };
        expect(inputProblem(picker, ['a'])).toBeNull();
        expect(inputProblem(picker, ['z'])).toMatch(/isn’t one of its options/);
        expect(inputProblem({ ...picker, options: [...picker.options, { label: 'B', value: 'b' }] }, ['a', 'b'])).toMatch(/one choice/);
        const date = { id: 'd', component: 'DateTimeInput', enableDate: true, value: { '@path': '/d' }, min: '2026-01-01' };
        expect(inputProblem(date, '2026-03-01')).toBeNull();
        expect(inputProblem(date, '2025-03-01')).toMatch(/before/);
        expect(inputProblem(date, 'March')).toMatch(/ISO 8601/);
        expect(inputProblem({ id: 's', component: 'Slider', max: 5, min: 1, value: { '@path': '/s' } }, 9)).toMatch(/between/);
        const account = ACCOUNT as unknown as Surface;
        const bad = checkAnswer(account, { name: 'submit', surfaceId: 'ask_c9', sourceComponentId: 'form_submit', timestamp: '', context: { email: 'nope', uses: ['mail'] } });
        expect(bad).toMatchObject({ ok: false, problem: expect.stringContaining('email') });
    });
});

describe('describing', () => {
    it('writes a view as lines: figures, a table’s rows with their ids', () => {
        const text = describeSurface(MEALS as unknown as Surface);
        expect(text).toContain('Today: 1,021 kcal');
        expect(text).toContain('Turkey sandwich | 1 sandwich | 385 |  (2201)');
        expect(describeSurface(WEIGHT as unknown as Surface)).toContain('Tab: Log');
    });

    it('says which surfaces could be a messenger’s buttons', () => {
        expect(simple(WORKOUT as unknown as Surface)).toBeNull();
        const yesNo = buildForm({ surfaceId: 'q', components: [{ component: 'Text', text: 'Go on?' }] }).surface;
        expect(simple(yesNo)?.choices.map((choice) => choice.label)).toEqual(['Submit', 'Cancel']);
    });
});

describe('the nested schema for a tool’s parameters', () => {
    it('is a JSON Schema an engine can enforce: the form profile’s components only, children inline', () => {
        const schema = nestedComponentSchema('form');
        const json = JSON.stringify(z.toJSONSchema(z.array(schema), { io: 'input' }));
        expect(json).toContain('"TextField"');
        expect(json).not.toContain('"SecretField"');
        expect(json).not.toContain('"obscured"');
        expect(json).not.toContain('"Table"');
        expect(schema.safeParse({ component: 'Row', children: [{ component: 'Text', text: 'x' }, 'by_id'] }).success).toBe(true);
        expect(schema.safeParse({ component: 'Table', rows: { '@path': '/a' }, columns: [] }).success).toBe(false);
        const surface = buildForm({ surfaceId: 's', components: [{ component: 'Row', children: [{ component: 'Text', text: 'x' }] }] }).surface;
        expect(validateSurface(surface, { profile: 'form' })).toEqual([]);
    });
});
