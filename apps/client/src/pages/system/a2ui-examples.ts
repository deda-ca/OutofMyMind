import { A2UI_VERSION, CATALOG_ID, buildForm, ui, type Profile, type Surface, type SurfaceMessage } from '@jarvis/a2ui';

// The surfaces System → A2UI draws (docs/a2ui.md, What to try): fixed examples that use every component of Jarvis's
// catalog, as a model or a tool's code would write them. Their words are a surface's own (data, shown as written), not
// the screen's text: the page's text is in en.ts.

/** One example: its surface, and the profile it is checked against (a model's form, a view, a tool's code). */
export interface A2uiExample {
    key: 'form' | 'ask' | 'meals' | 'weight' | 'calories';
    profile: Profile;
    surface: SurfaceMessage;
    /** The collections a view's record functions may change. */
    collections?: string[];
}

const message = (surface: Surface): SurfaceMessage => ({ version: A2UI_VERSION, createSurface: surface });
const surface = (surfaceId: string, components: Surface['components'], dataModel: Record<string, unknown>): SurfaceMessage => message({ surfaceId, catalogId: CATALOG_ID, components, dataModel });

/** A model's form, as `form__ask` builds it (nested, flattened, Submit and Cancel added): every input. */
const SLEEP = buildForm(
    {
        surfaceId: 'demo_sleep',
        components: [
            ui.text('Last night, in a few taps.', { variant: 'caption' }),
            {
                component: 'Row',
                children: [
                    { component: 'DateTimeInput', label: 'Bedtime', enableDate: true, enableTime: true, value: { '@path': '/bedtime' }, weight: 1 },
                    { component: 'DateTimeInput', label: 'Woke up', enableTime: true, value: { '@path': '/woke' }, weight: 1 }
                ]
            },
            {
                component: 'Slider',
                label: 'Quality',
                min: 1,
                max: 5,
                steps: 4,
                value: { '@path': '/quality' }
            },
            {
                component: 'ChoicePicker',
                label: 'Woken by',
                displayStyle: 'chips',
                variant: 'multipleSelection',
                options: [
                    { label: 'Nothing', value: 'nothing' },
                    { label: 'Noise', value: 'noise' },
                    { label: 'The kids', value: 'kids' },
                    { label: 'A dream', value: 'dream' }
                ],
                value: { '@path': '/woken' }
            },
            {
                component: 'ChoicePicker',
                label: 'Mood',
                variant: 'mutuallyExclusive',
                options: [
                    { label: 'Rested', value: 'rested' },
                    { label: 'Fine', value: 'fine' },
                    { label: 'Tired', value: 'tired' }
                ],
                value: { '@path': '/mood' }
            },
            { component: 'CheckBox', label: 'Took a nap', value: { '@path': '/nap' } },
            { component: 'Divider' },
            {
                component: 'Row',
                align: 'center',
                children: [
                    { component: 'Icon', name: 'info' },
                    { component: 'Text', text: 'Notes are **optional**.', variant: 'caption' }
                ]
            },
            {
                component: 'TextField',
                label: 'Notes',
                variant: 'longText',
                placeholder: 'Anything else?',
                value: { '@path': '/notes' },
                '@checks': [{ condition: { '@call': 'length', args: { value: { '@path': '/notes' }, max: 200 } }, message: 'At most 200 characters.' }]
            },
            {
                component: 'TextField',
                label: 'Hours slept',
                variant: 'number',
                value: { '@path': '/hours' },
                '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/hours' } } }, message: 'How many hours?' }]
            }
        ],
        data: { bedtime: '2026-12-04T23:10', woke: '06:45', quality: 4, woken: ['kids'], mood: ['fine'], nap: false, notes: '', hours: 7.5 },
        submit: 'Log it'
    },
    'form'
).message;

/** A tool's own ask (setup by talking's password box): its code built it, so it may hold a SecretField. */
const ACCOUNT = buildForm(
    {
        surfaceId: 'demo_account',
        components: [
            ui.textField('Email address', '/address', { '@checks': [{ condition: { '@call': 'email', args: { value: { '@path': '/address' } } }, message: 'An email address, please.' }] }),
            ui.choicePicker(
                'Use it for',
                '/uses',
                [
                    { label: 'Mail', value: 'mail' },
                    { label: 'Calendar', value: 'calendar' },
                    { label: 'Contacts', value: 'contacts' }
                ],
                { variant: 'multipleSelection' }
            ),
            ui.secretField('App password', 'vault.account.password', {
                hint: 'Google asks for an app password, not your own.',
                link: { label: 'Make one', url: 'https://myaccount.google.com/apppasswords' }
            })
        ],
        data: { address: 'alex@example.com', uses: ['mail', 'calendar'] },
        submit: 'Save'
    },
    'code'
).message;

/** The Meals view (docs/a2ui.md, Saved views): a figure, a box to add a meal, and the meals by day, each day's total in its heading. */
const MEALS = surface(
    'demo_meals',
    [
        { id: 'root', component: 'Column', children: ['figures', 'add_card', 'meal_table'] },
        { id: 'figures', component: 'Row', children: ['today', 'average'] },
        { id: 'today', component: 'Stat', label: 'Today', value: { '@path': '/today' }, unit: 'kcal', format: 'number', weight: 1 },
        { id: 'average', component: 'Stat', label: 'A day, this week', value: { '@path': '/average' }, unit: 'kcal', format: 'number', caption: 'Up 4% on last week', weight: 1 },
        { id: 'add_card', component: 'Card', child: 'add_row' },
        { id: 'add_row', component: 'Row', align: 'end', children: ['food', 'amount', 'calories', 'add'] },
        { id: 'food', component: 'TextField', label: 'Food or drink', value: { '@path': '/draft/food' }, weight: 3 },
        { id: 'amount', component: 'TextField', label: 'Amount', value: { '@path': '/draft/amount' }, weight: 2 },
        { id: 'calories', component: 'TextField', label: 'kcal', variant: 'number', value: { '@path': '/draft/calories' }, weight: 1 },
        {
            id: 'add',
            component: 'Button',
            variant: 'primary',
            child: 'add_label',
            '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/draft/food' } } }, message: 'What did you have?' }],
            action: {
                functionCall: {
                    '@call': 'addRecord',
                    args: {
                        collection: 'user.meal',
                        record: { food: { '@path': '/draft/food' }, amount: { '@path': '/draft/amount' }, calories: { '@path': '/draft/calories' } },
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
            totals: true,
            selectable: true,
            columns: [
                { field: 'at', label: 'Time', format: 'time' },
                { field: 'meal', label: 'Meal' },
                { field: 'food', label: 'Food or drink' },
                { field: 'amount', label: 'Amount' },
                { field: 'calories', label: 'kcal', format: 'number', total: 'sum' }
            ],
            rowActions: [
                { icon: 'edit', label: 'Change', action: { functionCall: { '@call': 'changeRecord', args: { collection: 'user.meal', id: { '@path': '_id' }, fields: { amount: '2 cups' } } } } },
                { icon: 'delete', label: 'Delete', action: { functionCall: { '@call': 'deleteRecord', args: { collection: 'user.meal', id: { '@path': '_id' } } } } }
            ]
        }
    ],
    {
        draft: { food: '', amount: '', calories: null },
        today: 1018,
        average: 1934,
        meals: [
            { _id: 2203, at: '2026-12-05T08:10:00', meal: 'Morning', food: 'Oatmeal', amount: '1 bowl', calories: 310 },
            { _id: 2204, at: '2026-12-05T08:10:00', meal: 'Morning', food: 'Coffee', amount: '1 cup', calories: 23 },
            { _id: 2205, at: '2026-12-05T12:40:00', meal: 'Lunch', food: 'Turkey sandwich', amount: '1 sandwich', calories: 385 },
            { _id: 2206, at: '2026-12-05T15:30:00', meal: 'Afternoon', food: 'Apple', amount: '1', calories: 95 },
            { _id: 2201, at: '2026-12-04T12:22:00', meal: 'Lunch', food: 'Soup', amount: '1 bowl', calories: 240 },
            { _id: 2202, at: '2026-12-04T19:05:00', meal: 'Evening', food: 'Pasta', amount: '1 plate', calories: 610 },
            { _id: 2190, at: '2026-12-03T19:30:00', meal: 'Evening', food: 'Salmon and rice', amount: '1 plate', calories: 720 }
        ]
    }
);

/** A weight view: tabs, figures, a line chart, and a list drawn from a template, with a place to open. */
const WEIGHT = surface(
    'demo_weight',
    [
        {
            id: 'root',
            component: 'Tabs',
            tabs: [
                { title: 'Chart', child: 'chart_tab' },
                { title: 'Log', child: 'log_tab' }
            ]
        },
        { id: 'chart_tab', component: 'Column', children: ['figures', 'chart', 'to_todo'] },
        { id: 'figures', component: 'Row', children: ['last', 'change'] },
        { id: 'last', component: 'Stat', label: 'Last', value: { '@path': '/last' }, unit: 'lb', weight: 1 },
        { id: 'change', component: 'Stat', label: 'This week', value: { '@call': 'formatNumber', args: { value: { '@path': '/change' }, decimals: 1 } }, unit: 'lb', weight: 1 },
        { id: 'chart', component: 'Chart', kind: 'line', rows: { '@path': '/weighings' }, x: 'at', y: 'weight', unit: 'lb', label: 'Weight' },
        { id: 'to_todo', component: 'Button', variant: 'borderless', child: 'to_todo_label', action: { functionCall: { '@call': 'openPlace', args: { place: { place: 'todo' } } } } },
        { id: 'to_todo_label', component: 'Text', text: 'Open the to-do' },
        { id: 'log_tab', component: 'List', children: { componentId: 'weighing', path: '/weighings' } },
        { id: 'weighing', component: 'Text', text: { '@call': 'formatString', args: { value: "${formatDate(value:${at}, format:'EEE d MMM')}: ${weight} lb" } } }
    ],
    {
        last: 181.2,
        change: -0.8,
        weighings: [
            { _id: 1, at: '2026-11-29T07:00:00', weight: 182.4 },
            { _id: 2, at: '2026-11-30T07:00:00', weight: 182.0 },
            { _id: 3, at: '2026-12-01T07:00:00', weight: 182.1 },
            { _id: 4, at: '2026-12-02T07:00:00', weight: 181.7 },
            { _id: 5, at: '2026-12-03T07:00:00', weight: 181.5 },
            { _id: 6, at: '2026-12-04T07:00:00', weight: 181.6 },
            { _id: 7, at: '2026-12-05T07:00:00', weight: 181.2 }
        ]
    }
);

/** The meals' calories by day as bars, and by meal as a pie. */
const CALORIES = surface(
    'demo_calories',
    [
        { id: 'root', component: 'Row', children: ['by_day', 'by_meal'] },
        { id: 'by_day', component: 'Chart', kind: 'bar', rows: { '@path': '/meals' }, x: 'at', y: 'calories', groupBy: { by: 'day', value: 'sum' }, unit: 'kcal', label: 'Calories a day', weight: 1 },
        { id: 'by_meal', component: 'Chart', kind: 'pie', rows: { '@path': '/byMeal' }, x: 'meal', y: 'calories', label: 'By meal', weight: 1 }
    ],
    {
        meals: MEALS.createSurface.dataModel.meals,
        byMeal: [
            { meal: 'Morning', calories: 333 },
            { meal: 'Lunch', calories: 625 },
            { meal: 'Afternoon', calories: 95 },
            { meal: 'Evening', calories: 1330 }
        ]
    }
);

export const A2UI_EXAMPLES: readonly A2uiExample[] = [
    { key: 'form', profile: 'form', surface: SLEEP },
    { key: 'ask', profile: 'code', surface: ACCOUNT },
    { key: 'meals', profile: 'view', surface: MEALS, collections: ['user.meal'] },
    { key: 'weight', profile: 'view', surface: WEIGHT },
    { key: 'calories', profile: 'view', surface: CALORIES }
];
