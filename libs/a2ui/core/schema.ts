import z from 'zod';

import { BASIC_FUNCTION_NAMES, HOST_FUNCTION_NAMES, RECORD_FUNCTION_NAMES } from './functions.ts';
import { CATALOG_ID } from './types.ts';

// The zod schemas of what this package accepts (docs/a2ui.md, Validation), per profile: who made the surface decides
// what it may use (Profiles: who may use what). As plain as the catalog (catalog/jarvis.json), narrowed to what is drawn.
// What a schema can't say (one root, references, paths, functions) `validate.ts` checks.

/** Who made a surface: a model's form, a model's view, or the host's own code. The model never chooses. */
export type Profile = 'form' | 'view' | 'code';
export const PROFILES: readonly Profile[] = ['form', 'view', 'code'];

/** The 59 icon names of the basic catalog (the host maps them to its icon font). */
export const ICON_NAMES = [
    'accountCircle',
    'add',
    'arrowBack',
    'arrowForward',
    'attachFile',
    'calendarToday',
    'call',
    'camera',
    'check',
    'close',
    'delete',
    'download',
    'edit',
    'event',
    'error',
    'fastForward',
    'favorite',
    'favoriteOff',
    'folder',
    'help',
    'home',
    'info',
    'locationOn',
    'lock',
    'lockOpen',
    'mail',
    'menu',
    'moreVert',
    'moreHoriz',
    'notificationsOff',
    'notifications',
    'pause',
    'payment',
    'person',
    'phone',
    'photo',
    'play',
    'print',
    'refresh',
    'rewind',
    'search',
    'send',
    'settings',
    'share',
    'shoppingCart',
    'skipNext',
    'skipPrevious',
    'star',
    'starHalf',
    'starOff',
    'stop',
    'upload',
    'visibility',
    'visibilityOff',
    'volumeDown',
    'volumeMute',
    'volumeOff',
    'volumeUp',
    'warning'
] as const;
export type IconName = (typeof ICON_NAMES)[number];

/** Every component type this package draws. */
export const COMPONENT_NAMES = [
    'Text',
    'Row',
    'Column',
    'List',
    'Card',
    'Tabs',
    'Divider',
    'Icon',
    'Button',
    'TextField',
    'CheckBox',
    'ChoicePicker',
    'Slider',
    'DateTimeInput',
    'Table',
    'Stat',
    'Chart',
    'SecretField'
] as const;
export type ComponentName = (typeof COMPONENT_NAMES)[number];

/** What each profile may use. */
export const PROFILE_COMPONENTS: Record<Profile, readonly ComponentName[]> = {
    form: ['Column', 'Row', 'Card', 'Divider', 'Text', 'Icon', 'TextField', 'CheckBox', 'ChoicePicker', 'Slider', 'DateTimeInput', 'Button'],
    view: ['Column', 'Row', 'Card', 'Divider', 'Text', 'Icon', 'TextField', 'CheckBox', 'ChoicePicker', 'Slider', 'DateTimeInput', 'Button', 'List', 'Tabs', 'Table', 'Stat', 'Chart'],
    code: COMPONENT_NAMES
};

/** The functions each profile may call (`@index` too, inside a template). */
export const PROFILE_FUNCTIONS: Record<Profile, readonly string[]> = {
    form: BASIC_FUNCTION_NAMES,
    view: [...BASIC_FUNCTION_NAMES, ...RECORD_FUNCTION_NAMES, ...HOST_FUNCTION_NAMES],
    code: [...BASIC_FUNCTION_NAMES, ...RECORD_FUNCTION_NAMES, ...HOST_FUNCTION_NAMES]
};

/** The inputs: components that take a value the user types or picks. */
export const INPUT_NAMES: readonly ComponentName[] = ['TextField', 'CheckBox', 'ChoicePicker', 'Slider', 'DateTimeInput'];
/** Components that hold others. */
export const CONTAINER_NAMES: readonly ComponentName[] = ['Row', 'Column', 'List', 'Card', 'Tabs', 'Button'];

/** Sizes (docs/a2ui.md, Validation): components in a surface, its data model, a text, the depth of the tree. */
export const LIMITS = {
    components: { form: 60, view: 300, code: 120 } as Record<Profile, number>,
    dataBytes: 256 * 1024,
    text: 4000,
    depth: 24,
    options: 50,
    errors: 5
} as const;

const TEXT = z.string().max(LIMITS.text);
const ID = z.string().min(1).max(64);

const Binding = z.strictObject({ '@path': z.string().max(400).describe('A JSON Pointer into the data model: "/food"; inside a template, relative: "food".') });
const Call = z.strictObject({ '@call': z.string().min(1).max(64), args: z.record(z.string(), z.unknown()).optional(), catalogId: z.string().max(200).optional() });
const DynString = z.union([TEXT, Binding, Call]);
const DynNumber = z.union([z.number(), Binding, Call]);
const DynBoolean = z.union([z.boolean(), Binding, Call]);
const DynStringList = z.union([z.array(z.string().max(LIMITS.text)).max(200), Binding, Call]);
const DynValue = z.union([z.string().max(LIMITS.text), z.number(), z.boolean(), Binding, Call, z.array(z.unknown()), z.record(z.string(), z.unknown())]);
const Check = z.strictObject({ condition: z.union([Binding, Call]), message: z.string().max(300).optional() });
const Checks = z.array(Check).max(10).optional();
const Template = z.strictObject({ componentId: ID, path: z.string().max(400) });
const Accessibility = z
    .strictObject({ label: DynString.optional(), description: DynString.optional(), live: z.enum(['off', 'polite', 'assertive']).optional(), hidden: DynBoolean.optional() })
    .optional();
const EventAction = z.strictObject({
    event: z.strictObject({ name: z.string().min(1).max(64), context: z.record(z.string(), DynValue).optional(), userMessage: DynString.optional() })
});
const CallAction = z.strictObject({ functionCall: Call });
const FORMATS = ['text', 'number', 'date', 'time', 'datetime', 'minutes'] as const;

/** How a child is written: an id (the wire's flat list), or, in a nested surface, the component itself. */
interface ChildMode {
    child: z.ZodType;
    children: z.ZodType;
}

/** The properties every component may carry, then its own. `nested`: the id may be left out. */
function component<Name extends ComponentName, Shape extends z.ZodRawShape>(name: Name, shape: Shape, nested: boolean, description: string) {
    return z
        .strictObject({
            id: nested ? ID.optional() : ID,
            component: z.literal(name),
            ...shape,
            weight: z.number().min(0).max(100).optional(),
            // Written nested (a model's tool call), the wire's extras are left out: fewer words to read.
            ...(nested ? {} : { '@accessibility': Accessibility, '@catalogId': z.literal(CATALOG_ID).optional() })
        })
        .describe(description);
}

/** Each component's schema, with children written as `mode` says, and inputs and buttons as `profile` allows. */
function componentSchemas(profile: Profile, mode: ChildMode, nested: boolean): Record<ComponentName, z.ZodObject> {
    const { child, children } = mode;
    const action = profile === 'form' ? EventAction : profile === 'view' ? CallAction : z.union([EventAction, CallAction]);
    const textVariants = profile === 'code' ? (['shortText', 'longText', 'number', 'obscured'] as const) : (['shortText', 'longText', 'number'] as const);
    const label = DynString;
    return {
        Text: component('Text', { text: DynString, variant: z.enum(['caption', 'body']).optional() }, nested, 'Text(text, variant?: caption|body): simple Markdown, "## Heading" for a heading.'),
        Row: component(
            'Row',
            {
                children,
                justify: z.enum(['start', 'center', 'end', 'spaceBetween', 'spaceAround', 'spaceEvenly', 'stretch']).optional(),
                align: z.enum(['start', 'center', 'end', 'stretch']).optional()
            },
            nested,
            'Row(children, justify?, align?): children side by side.'
        ),
        Column: component(
            'Column',
            {
                children,
                justify: z.enum(['start', 'center', 'end', 'spaceBetween', 'spaceAround', 'spaceEvenly', 'stretch']).optional(),
                align: z.enum(['start', 'center', 'end', 'stretch']).optional()
            },
            nested,
            'Column(children, justify?, align?): children one under the other.'
        ),
        List: component(
            'List',
            { children, direction: z.enum(['vertical', 'horizontal']).optional(), align: z.enum(['start', 'center', 'end', 'stretch']).optional() },
            nested,
            'List(children, direction?).'
        ),
        Card: component('Card', { child }, nested, 'Card(child): one child in a box.'),
        Tabs: component(
            'Tabs',
            {
                tabs: z
                    .array(z.strictObject({ title: DynString, child }))
                    .min(1)
                    .max(12)
            },
            nested,
            'Tabs(tabs: [{title, child}]).'
        ),
        Divider: component('Divider', { axis: z.enum(['horizontal', 'vertical']).optional() }, nested, 'Divider(axis?).'),
        Icon: component('Icon', { name: z.union([z.enum(ICON_NAMES), Binding]) }, nested, 'Icon(name): add, delete, edit, check, calendarToday…'),
        Button: component(
            'Button',
            { child, action, variant: z.enum(['default', 'primary', 'borderless']).optional(), '@checks': Checks },
            nested,
            profile === 'form' ? 'Button(child, action: {event: {name}}): ends the form with its name.' : 'Button(child, action, variant?).'
        ),
        TextField: component(
            'TextField',
            { label, value: DynString, placeholder: DynString.optional(), variant: z.enum(textVariants).optional(), '@checks': Checks },
            nested,
            'TextField(label, value: {"@path"}, placeholder?, variant?: shortText|longText|number).'
        ),
        CheckBox: component('CheckBox', { label, value: DynBoolean, '@checks': Checks }, nested, 'CheckBox(label, value: {"@path"}).'),
        ChoicePicker: component(
            'ChoicePicker',
            {
                options: z
                    .array(z.strictObject({ label: DynString, value: z.string().min(1).max(200) }))
                    .min(1)
                    .max(LIMITS.options),
                value: DynStringList,
                label: label.optional(),
                variant: z.enum(['mutuallyExclusive', 'multipleSelection']).optional(),
                displayStyle: z.enum(['checkbox', 'chips']).optional(),
                filterable: z.boolean().optional(),
                '@checks': Checks
            },
            nested,
            'ChoicePicker(options: [{label, value}], value: {"@path"} (a list), label?, variant?: mutuallyExclusive|multipleSelection, displayStyle?: checkbox|chips).'
        ),
        Slider: component(
            'Slider',
            { value: DynNumber, max: z.number(), min: z.number().optional(), steps: z.int().min(1).max(1000).optional(), label: label.optional(), '@checks': Checks },
            nested,
            'Slider(value: {"@path"}, max, min?, steps?, label?).'
        ),
        DateTimeInput: component(
            'DateTimeInput',
            {
                value: DynString,
                enableDate: z.boolean().optional(),
                enableTime: z.boolean().optional(),
                min: DynString.optional(),
                max: DynString.optional(),
                label: label.optional(),
                '@checks': Checks
            },
            nested,
            'DateTimeInput(value: {"@path"}, enableDate?, enableTime?, min?, max?, label?): set enableDate or enableTime.'
        ),
        Table: component(
            'Table',
            {
                rows: Binding,
                columns: z
                    .array(
                        z.strictObject({
                            field: z.string().min(1).max(64),
                            label: z.string().max(80),
                            format: z.enum(FORMATS).optional(),
                            total: z.enum(['sum', 'avg', 'min', 'max', 'count']).optional()
                        })
                    )
                    .min(1)
                    .max(20),
                groupBy: z.strictObject({ field: z.string().min(1).max(64), by: z.enum(['day', 'week', 'month', 'value']).optional(), order: z.enum(['desc', 'asc']).optional() }).optional(),
                totals: z.boolean().optional(),
                rowActions: z
                    .array(z.strictObject({ icon: z.enum(ICON_NAMES), label: z.string().min(1).max(60), action }))
                    .max(4)
                    .optional(),
                selectable: z.boolean().optional(),
                empty: z.string().max(200).optional()
            },
            nested,
            'Table(rows: {"@path"}, columns: [{field, label, format?, total?}], groupBy?: {field, by?: day|week|month|value}, totals?, rowActions?).'
        ),
        Stat: component(
            'Stat',
            { label: DynString, value: DynValue, unit: DynString.optional(), format: z.enum(FORMATS).optional(), caption: DynString.optional() },
            nested,
            'Stat(label, value, unit?, format?, caption?).'
        ),
        Chart: component(
            'Chart',
            {
                kind: z.enum(['line', 'bar', 'pie']),
                rows: Binding,
                x: z.string().min(1).max(64),
                y: z.union([z.string().min(1).max(64), z.array(z.string().min(1).max(64)).min(1).max(6)]),
                groupBy: z.strictObject({ by: z.enum(['day', 'week', 'month']), value: z.enum(['sum', 'avg', 'last']).optional() }).optional(),
                label: z.string().max(120).optional(),
                unit: z.string().max(20).optional(),
                height: z.number().min(120).max(600).optional()
            },
            nested,
            'Chart(kind: line|bar|pie, rows: {"@path"}, x, y, groupBy?, label?, unit?).'
        ),
        SecretField: component(
            'SecretField',
            {
                label: z.string().min(1).max(120),
                slot: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/),
                hint: z.string().max(300).optional(),
                link: z.strictObject({ label: z.string().min(1).max(120), url: z.url({ protocol: /^https$/ }).max(500) }).optional()
            },
            nested,
            'SecretField(label, slot, hint?, link?).'
        )
    };
}

const flatMode: ChildMode = { child: ID, children: z.union([z.array(ID).max(LIMITS.components.view), Template]) };

const flat: Record<Profile, Record<ComponentName, z.ZodObject>> = {
    form: componentSchemas('form', flatMode, false),
    view: componentSchemas('view', flatMode, false),
    code: componentSchemas('code', flatMode, false)
};

/** A component's schema in a profile's flat list (ids required, children by id), or null for one the profile can't use. */
export function componentSchema(profile: Profile, name: string): z.ZodObject | null {
    if (!(PROFILE_COMPONENTS[profile] as readonly string[]).includes(name)) return null;
    return flat[profile][name as ComponentName];
}

/** A profile's components as one-line signatures, from their schemas (`TextField(label, value: {"@path"}, …)`): a tool's description lists them. */
export function componentSignatures(profile: Profile): string[] {
    return PROFILE_COMPONENTS[profile].map((name) => flat[profile][name].description ?? name);
}

/**
 * A profile's components written nested (children inline, ids optional; docs/a2ui.md, Local models), for a tool's
 * parameters: one schema whose JSON Schema an engine can enforce. `nest.ts` flattens what is sent.
 */
export function nestedComponentSchema(profile: Profile): z.ZodType {
    const names = PROFILE_COMPONENTS[profile];
    const inline: z.ZodType = z.lazy(() => nestedAny);
    const mode: ChildMode = { child: z.union([ID, inline]), children: z.union([z.array(z.union([ID, inline])).max(LIMITS.components[profile]), Template]) };
    const schemas = componentSchemas(profile, mode, true);
    const nestedAny: z.ZodType = z.discriminatedUnion('component', names.map((name) => schemas[name]) as unknown as [z.ZodObject, ...z.ZodObject[]]);
    return nestedAny;
}

/** A function call's arguments, as each function takes them (the catalog's `args`). */
export const FUNCTION_ARGS: Record<string, z.ZodType> = {
    required: z.strictObject({ value: z.unknown() }),
    regex: z.strictObject({ value: DynString, pattern: z.string().max(1024) }),
    length: z.strictObject({ value: DynString, min: z.int().min(0).optional(), max: z.int().min(0).optional() }).refine((args) => args.min !== undefined || args.max !== undefined, 'give min or max'),
    numeric: z.strictObject({ value: DynNumber, min: z.number().optional(), max: z.number().optional() }).refine((args) => args.min !== undefined || args.max !== undefined, 'give min or max'),
    email: z.strictObject({ value: DynString }),
    formatString: z.strictObject({ value: DynString }),
    formatNumber: z.strictObject({ value: DynNumber, decimals: DynNumber.optional(), grouping: DynBoolean.optional() }),
    formatCurrency: z.strictObject({ value: DynNumber, currency: DynString, decimals: DynNumber.optional(), grouping: DynBoolean.optional() }),
    formatDate: z.strictObject({ value: DynValue, format: DynString }),
    pluralize: z.strictObject({
        value: DynNumber,
        zero: DynString.optional(),
        one: DynString.optional(),
        two: DynString.optional(),
        few: DynString.optional(),
        many: DynString.optional(),
        other: DynString
    }),
    and: z.strictObject({ values: z.array(DynBoolean).min(2) }),
    or: z.strictObject({ values: z.array(DynBoolean).min(2) }),
    not: z.strictObject({ value: DynBoolean }),
    '@index': z.strictObject({ offset: DynNumber.optional() }),
    addRecord: z.strictObject({ collection: z.string().min(1).max(80), record: z.record(z.string(), DynValue), clear: z.string().max(400).optional() }),
    changeRecord: z.strictObject({ collection: z.string().min(1).max(80), id: DynValue, fields: z.record(z.string(), DynValue) }),
    deleteRecord: z.strictObject({ collection: z.string().min(1).max(80), id: DynValue }),
    openPlace: z.strictObject({ place: z.looseObject({ place: z.string().min(1).max(40) }) })
};

/** A `createSurface` message's envelope, its components checked one by one afterwards (`validate.ts`). */
export const CreateSurfaceMessageSchema = z.strictObject({
    version: z.literal('1.0'),
    createSurface: z.strictObject({
        surfaceId: z.string().min(1).max(200),
        catalogId: z.literal(CATALOG_ID).optional(),
        sendDataModel: z.boolean().optional(),
        components: z.array(z.looseObject({ id: z.string(), component: z.string() })).min(1),
        dataModel: z.record(z.string(), z.unknown()).optional(),
        metadata: z.strictObject({ extensions: z.record(z.string(), z.unknown()).optional() }).optional()
    })
});

/** An `action` as the renderer sends it (`renderer_to_agent.json`). */
export const ActionSchema = z.strictObject({
    name: z.string().min(1).max(64),
    surfaceId: z.string().min(1).max(200),
    sourceComponentId: z.string().min(1).max(64),
    timestamp: z.string().max(40),
    context: z.record(z.string(), z.unknown()),
    userMessage: z.string().max(500).optional(),
    metadata: z.strictObject({ extensions: z.record(z.string(), z.unknown()).optional() }).optional()
});

/** A `callAgentFunction` as the renderer sends it (`renderer_to_agent.json`): a view's button, its arguments resolved. */
export const CallAgentFunctionMessageSchema = z.strictObject({
    version: z.literal('1.0'),
    callAgentFunction: z.strictObject({
        surfaceId: z.string().min(1).max(200),
        functionCallId: z.string().min(1).max(200),
        callFunction: z.strictObject({ '@call': z.string().min(1).max(64), catalogId: z.string().max(200).optional(), args: z.record(z.string(), z.unknown()).optional() })
    })
});
