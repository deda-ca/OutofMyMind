// Surfaces good and bad (docs/a2ui.md, Validation): checked by the package's zod and by the official schemas.

export interface Fixture {
    name: string;
    profile: 'form' | 'view' | 'code';
    collections?: string[];
    surface: Record<string, unknown>;
}

export interface BadFixture extends Fixture {
    /** The first error says this. */
    expect: RegExp;
    /** The spec's own schemas refuse it too (else it is a rule of this package's: a profile, a reference, a path). */
    spec?: 'refuses';
}

const surface = (components: unknown[], dataModel: Record<string, unknown> = {}, surfaceId = 'fixture') => ({ surfaceId, catalogId: 'jarvis:catalog/1', components, dataModel });

/** The workout form of docs/a2ui.md, flat, with the buttons Jarvis adds. */
export const WORKOUT = surface(
    [
        { id: 'root', component: 'Column', children: ['exercise', 'numbers', 'form_buttons'] },
        { id: 'exercise', component: 'TextField', label: 'Exercise', value: { '@path': '/exercise' } },
        { id: 'numbers', component: 'Row', children: ['sets', 'weight'] },
        { id: 'sets', component: 'TextField', label: 'Sets', variant: 'number', value: { '@path': '/sets' }, weight: 1 },
        { id: 'weight', component: 'TextField', label: 'Weight (lb)', variant: 'number', value: { '@path': '/weight' }, weight: 1 },
        { id: 'form_buttons', component: 'Row', children: ['form_submit', 'form_cancel'] },
        {
            id: 'form_submit',
            component: 'Button',
            variant: 'primary',
            child: 'form_submit_label',
            action: { event: { name: 'submit', userMessage: 'Log it', context: { exercise: { '@path': '/exercise' }, sets: { '@path': '/sets' }, weight: { '@path': '/weight' } } } }
        },
        { id: 'form_submit_label', component: 'Text', text: 'Log it' },
        { id: 'form_cancel', component: 'Button', child: 'form_cancel_label', action: { event: { name: 'cancel', userMessage: 'Cancel' } } },
        { id: 'form_cancel_label', component: 'Text', text: 'Cancel' }
    ],
    { exercise: 'Bench press', sets: 3 },
    'form_call_7'
);

/** The Meals view of docs/a2ui.md, with a few rows. */
export const MEALS = surface(
    [
        { id: 'root', component: 'Column', children: ['today', 'add_card', 'meal_table'] },
        { id: 'today', component: 'Stat', label: 'Today', value: { '@path': '/today' }, unit: 'kcal' },
        { id: 'add_card', component: 'Card', child: 'add_row' },
        { id: 'add_row', component: 'Row', align: 'end', children: ['food', 'amount', 'calories', 'meal', 'add'] },
        { id: 'food', component: 'TextField', label: 'Food or drink', value: { '@path': '/draft/food' }, weight: 3 },
        { id: 'amount', component: 'TextField', label: 'Amount', value: { '@path': '/draft/amount' }, weight: 2 },
        { id: 'calories', component: 'TextField', label: 'kcal', variant: 'number', value: { '@path': '/draft/calories' }, weight: 1 },
        {
            id: 'meal',
            component: 'ChoicePicker',
            label: 'Meal',
            displayStyle: 'chips',
            options: [
                { label: 'Morning', value: 'Morning' },
                { label: 'Lunch', value: 'Lunch' },
                { label: 'Afternoon', value: 'Afternoon' },
                { label: 'Evening', value: 'Evening' }
            ],
            value: { '@path': '/draft/meal' }
        },
        {
            id: 'add',
            component: 'Button',
            variant: 'primary',
            child: 'add_label',
            '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/draft/food' } } } }],
            action: {
                functionCall: {
                    '@call': 'addRecord',
                    args: {
                        collection: 'user.meal',
                        record: { food: { '@path': '/draft/food' }, amount: { '@path': '/draft/amount' }, calories: { '@path': '/draft/calories' }, meal: { '@path': '/draft/meal' } },
                        clear: '/draft'
                    }
                }
            }
        },
        { id: 'add_label', component: 'Text', text: 'Add' },
        {
            id: 'meal_table',
            component: 'Table',
            rows: { '@path': '/meals' },
            groupBy: { field: 'at', by: 'day' },
            selectable: true,
            columns: [
                { field: 'at', label: 'Time', format: 'time' },
                { field: 'meal', label: 'Meal' },
                { field: 'food', label: 'Food or drink' },
                { field: 'amount', label: 'Amount' },
                { field: 'calories', label: 'kcal', format: 'number', total: 'sum' },
                { field: 'notes', label: 'Notes' }
            ],
            rowActions: [{ icon: 'delete', label: 'Delete', action: { functionCall: { '@call': 'deleteRecord', args: { collection: 'user.meal', id: { '@path': '_id' } } } } }]
        }
    ],
    {
        draft: { food: '', amount: '', calories: null, meal: [] },
        today: 1021,
        meals: [
            { _id: 2201, at: '2026-12-04T12:22:00.000Z', meal: 'Lunch', food: 'Turkey sandwich', amount: '1 sandwich', calories: 385 },
            { _id: 2202, at: '2026-12-04T12:22:00.000Z', meal: 'Lunch', food: 'Coffee', amount: '1 cup', calories: 23, notes: 'no sugar' },
            { _id: 2190, at: '2026-12-03T19:05:00.000Z', meal: 'Evening', food: 'Pasta', amount: '1 plate', calories: 610, notes: 'estimated' }
        ]
    },
    'view_12'
);

/** A weight view: a chart, figures, tabs and a list drawn from a template. */
export const WEIGHT = surface(
    [
        {
            id: 'root',
            component: 'Tabs',
            tabs: [
                { title: 'Chart', child: 'chart_tab' },
                { title: 'Log', child: 'log_tab' }
            ]
        },
        { id: 'chart_tab', component: 'Column', children: ['figures', 'chart'] },
        { id: 'figures', component: 'Row', children: ['last', 'change'] },
        { id: 'last', component: 'Stat', label: 'Last', value: { '@path': '/last' }, unit: 'lb', weight: 1 },
        { id: 'change', component: 'Stat', label: 'Change', value: { '@call': 'formatNumber', args: { value: { '@path': '/change' }, decimals: 1 } }, unit: 'lb', weight: 1 },
        { id: 'chart', component: 'Chart', kind: 'line', rows: { '@path': '/weighings' }, x: 'at', y: 'weight', unit: 'lb', label: 'Weight' },
        { id: 'log_tab', component: 'List', children: { componentId: 'weighing', path: '/weighings' } },
        { id: 'weighing', component: 'Text', text: { '@call': 'formatString', args: { value: "${formatDate(value:${at}, format:'d MMM')}: ${weight} lb" } } }
    ],
    {
        last: 181.4,
        change: -0.6,
        weighings: [
            { _id: 1, at: '2026-12-01T07:00:00.000Z', weight: 182.0 },
            { _id: 2, at: '2026-12-03T07:00:00.000Z', weight: 181.4 }
        ]
    },
    'view_14'
);

/** A tool's own ask: the address, the uses, and a password box. */
export const ACCOUNT = surface(
    [
        { id: 'root', component: 'Column', children: ['email', 'uses', 'password', 'form_buttons'] },
        { id: 'email', component: 'TextField', label: 'Email address', value: { '@path': '/email' }, '@checks': [{ condition: { '@call': 'email', args: { value: { '@path': '/email' } } } }] },
        {
            id: 'uses',
            component: 'ChoicePicker',
            label: 'Use it for',
            variant: 'multipleSelection',
            options: [
                { label: 'Mail', value: 'mail' },
                { label: 'Calendar', value: 'calendar' }
            ],
            value: { '@path': '/uses' }
        },
        { id: 'password', component: 'SecretField', label: 'App password', slot: 'vault.account.password', link: { label: 'Make one', url: 'https://myaccount.google.com/apppasswords' } },
        { id: 'form_buttons', component: 'Row', children: ['form_submit', 'form_cancel'] },
        { id: 'form_submit', component: 'Button', variant: 'primary', child: 'save', action: { event: { name: 'submit', context: { email: { '@path': '/email' }, uses: { '@path': '/uses' } } } } },
        { id: 'save', component: 'Text', text: 'Save' },
        { id: 'form_cancel', component: 'Button', child: 'cancel_label', action: { event: { name: 'cancel' } } },
        { id: 'cancel_label', component: 'Text', text: 'Cancel' }
    ],
    { email: 'alex@example.com', uses: ['mail'] },
    'ask_c9'
);

/** The basic catalog's Example 1 (a dynamic text form), on Jarvis's catalog. */
export const BASIC_EXAMPLE = surface(
    [
        { id: 'root', component: 'Column', children: ['repField', 'valueField'] },
        { id: 'repField', component: 'TextField', label: 'Representative', value: { '@path': '/form/rep' }, placeholder: 'Enter name' },
        {
            id: 'valueField',
            component: 'TextField',
            label: 'Deal Value',
            value: { '@path': '/form/value' },
            placeholder: '0.00',
            variant: 'number',
            '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/form/value' } } }, message: 'Deal value is required.' }]
        }
    ],
    { form: { rep: 'John Doe', value: 1500.0 } },
    'main'
);

/** Every input: a date, a time, a slider, a check box, chips. */
export const SLEEP = surface(
    [
        { id: 'root', component: 'Card', child: 'body' },
        { id: 'body', component: 'Column', children: ['title', 'bed', 'wake', 'quality', 'rested', 'divider', 'note', 'go'] },
        { id: 'title', component: 'Text', text: '## How did you sleep?' },
        { id: 'bed', component: 'DateTimeInput', label: 'Bedtime', enableDate: true, enableTime: true, value: { '@path': '/bedtime' } },
        { id: 'wake', component: 'DateTimeInput', label: 'Woke up', enableTime: true, value: { '@path': '/wake' } },
        { id: 'quality', component: 'Slider', label: 'Quality', min: 1, max: 5, steps: 4, value: { '@path': '/quality' } },
        { id: 'rested', component: 'CheckBox', label: 'Rested', value: { '@path': '/rested' } },
        { id: 'divider', component: 'Divider' },
        { id: 'note', component: 'Text', text: { '@call': 'pluralize', args: { value: { '@path': '/quality' }, one: 'One star', other: 'Several stars' } }, variant: 'caption' },
        { id: 'go', component: 'Button', child: 'go_icon', action: { event: { name: 'submit', context: { quality: { '@path': '/quality' } } } } },
        { id: 'go_icon', component: 'Icon', name: 'check' }
    ],
    { bedtime: '', wake: '', quality: 3, rested: false },
    'form_sleep'
);

export const GOOD: Fixture[] = [
    { name: 'the workout form', profile: 'form', surface: WORKOUT },
    { name: 'a sleep form with every input', profile: 'form', surface: SLEEP },
    { name: 'the basic catalog’s example 1', profile: 'form', surface: BASIC_EXAMPLE },
    { name: 'the Meals view', profile: 'view', collections: ['user.meal'], surface: MEALS },
    { name: 'a weight view: tabs, figures, a chart and a template', profile: 'view', collections: ['user.weight'], surface: WEIGHT },
    { name: 'a tool’s ask with a password box', profile: 'code', surface: ACCOUNT }
];

const replace = (base: Record<string, unknown>, index: number, component: unknown) => {
    const components = [...(base.components as unknown[])];
    components[index] = component;
    return { ...base, components };
};

export const BAD: BadFixture[] = [
    { name: 'a surface without root', profile: 'form', surface: surface([{ id: 'top', component: 'Text', text: 'Hi' }]), expect: /id "root"/ },
    { name: 'an Image (a URL)', profile: 'form', surface: surface([{ id: 'root', component: 'Image', url: 'https://example.com/a.png' }]), expect: /would load a URL/, spec: 'refuses' },
    {
        name: 'a password field in a model’s form',
        profile: 'form',
        surface: replace(WORKOUT, 1, { id: 'exercise', component: 'TextField', label: 'Password', variant: 'obscured', value: { '@path': '/exercise' } }),
        expect: /Never ask for a password in a form/
    },
    { name: 'a SecretField in a model’s form', profile: 'form', surface: ACCOUNT, expect: /Never ask for a password/ },
    { name: 'a reference to nothing', profile: 'form', surface: surface([{ id: 'root', component: 'Column', children: ['missing'] }]), expect: /refers to "missing"/ },
    {
        name: 'a loop',
        profile: 'form',
        surface: surface([
            { id: 'root', component: 'Column', children: ['a'] },
            { id: 'a', component: 'Card', child: 'b' },
            { id: 'b', component: 'Card', child: 'a' }
        ]),
        expect: /loop|two parents/
    },
    {
        name: 'an id that isn’t an identifier',
        profile: 'form',
        surface: surface([
            { id: 'root', component: 'Column', children: ['meal-table'] },
            { id: 'meal-table', component: 'Divider' }
        ]),
        expect: /valid id/
    },
    {
        name: 'a relative path outside a template',
        profile: 'form',
        surface: surface([{ id: 'root', component: 'TextField', label: 'Food', value: { '@path': 'food' } }]),
        expect: /relative/
    },
    {
        name: 'a record function on another collection',
        profile: 'view',
        collections: ['user.weight'],
        surface: MEALS,
        expect: /own collections/
    },
    {
        name: 'openUrl',
        profile: 'view',
        surface: surface([
            { id: 'root', component: 'Button', child: 'label', action: { functionCall: { '@call': 'openUrl', args: { url: 'https://example.com' } } } },
            { id: 'label', component: 'Text', text: 'Go' }
        ]),
        expect: /openUrl isn’t available/,
        spec: 'refuses'
    },
    { name: 'an event button in a view', profile: 'view', surface: WORKOUT, expect: /action/ },
    { name: 'a Table in a form', profile: 'form', surface: MEALS, expect: /Stat can’t be used here/ },
    { name: 'a TextField without its value', profile: 'form', surface: surface([{ id: 'root', component: 'TextField', label: 'Name' }]), expect: /value/, spec: 'refuses' },
    {
        name: 'a property the catalog doesn’t have',
        profile: 'form',
        surface: surface([{ id: 'root', component: 'Text', text: 'Hi', style: 'color: red' }]),
        expect: /style isn’t a property/,
        spec: 'refuses'
    },
    {
        name: 'a DateTimeInput with neither date nor time',
        profile: 'form',
        surface: surface([{ id: 'root', component: 'DateTimeInput', label: 'When', value: { '@path': '/when' } }]),
        expect: /enableDate or enableTime/
    },
    {
        name: 'weight outside a Row or Column',
        profile: 'form',
        surface: surface([
            { id: 'root', component: 'Card', child: 't' },
            { id: 't', component: 'Text', text: 'Hi', weight: 2 }
        ]),
        expect: /weight only works/
    },
    {
        name: 'a click-only function in a binding',
        profile: 'view',
        collections: ['user.meal'],
        surface: surface([{ id: 'root', component: 'Text', text: { '@call': 'deleteRecord', args: { collection: 'user.meal', id: 1 } } }]),
        expect: /only from a click/
    },
    {
        name: '@index outside a template',
        profile: 'form',
        surface: surface([{ id: 'root', component: 'Text', text: { '@call': '@index' } }]),
        expect: /@index only works inside a template/
    },
    {
        name: 'a pattern that could take for ever',
        profile: 'form',
        surface: surface([
            {
                id: 'root',
                component: 'TextField',
                label: 'Code',
                value: { '@path': '/code' },
                '@checks': [{ condition: { '@call': 'regex', args: { value: { '@path': '/code' }, pattern: '(a+)+$' } } }]
            }
        ]),
        expect: /too long to match/
    }
];
