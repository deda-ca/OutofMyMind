import { CANCEL_EVENT } from './checks.ts';
import { isBinding } from './functions.ts';
import { flatten } from './nest.ts';
import { INPUT_NAMES, type Profile } from './schema.ts';
import { A2UI_VERSION, CATALOG_ID, type A2uiComponent, type A2uiError, type ActionEvent, type CreateSurfaceMessage, type Surface } from './types.ts';
import { validateSurface } from './validate.ts';

// A form built (docs/a2ui.md, Forms in a conversation): components written nested (a model's, or a tool's code with the
// builders below) flattened, Submit and Cancel added when it has no button of its own, each button's event given every
// input's value, and the whole checked against its profile.

/** What a form is made of. */
export interface FormInput {
    surfaceId: string;
    /** One component, or several (a Column is made round them); children inline or by id. */
    components: readonly unknown[];
    /** Its starting data. */
    data?: Record<string, unknown>;
    /** The two buttons added when it has none: their labels. */
    submit?: string;
    cancel?: string;
}

/** A form, built: the surface, as the wire's `createSurface`, and its errors (none: it can be shown). */
export interface BuiltForm {
    surface: Surface;
    message: CreateSurfaceMessage;
    errors: A2uiError[];
}

/** The ids of the buttons added. */
export const FORM_BUTTON_IDS = { row: 'form_buttons', submit: 'form_submit', cancel: 'form_cancel' } as const;

/** Whether a component is a Button with an event (it ends a form). */
function eventOf(component: A2uiComponent): ActionEvent | null {
    const action = component.action as { event?: ActionEvent } | undefined;
    return component.component === 'Button' && action && typeof action === 'object' && action.event ? action.event : null;
}

/** The first key of each input's path (`/draft/food` → `draft`): what an answer's context holds. */
export function answerKeys(components: readonly A2uiComponent[]): string[] {
    const keys = new Set<string>();
    for (const component of components) {
        if (!(INPUT_NAMES as readonly string[]).includes(component.component) || !isBinding(component.value)) continue;
        const path = component.value['@path'];
        if (!path.startsWith('/')) continue;
        const key = path.slice(1).split('/')[0]!.replace(/~1/g, '/').replace(/~0/g, '~');
        if (key) keys.add(key);
    }
    return [...keys];
}

/** Builds a form and checks it against `profile` (a model's: `form`; the host's code: `code`). */
export function buildForm(input: FormInput, profile: Profile = 'form'): BuiltForm {
    const flattened = flatten(input.components, input.surfaceId);
    const components = flattened.components;
    const surface: Surface = { surfaceId: input.surfaceId, catalogId: CATALOG_ID, components, dataModel: { ...(input.data ?? {}) } };
    const message: CreateSurfaceMessage = { version: A2UI_VERSION, createSurface: surface };
    if (flattened.errors.length) return { surface, message, errors: flattened.errors };

    if (!components.some((component) => eventOf(component))) {
        const ids = new Set(components.map((component) => component.id));
        const free = (id: string) => {
            let candidate = id;
            for (let n = 2; ids.has(candidate); n++) candidate = `${id}_${n}`;
            ids.add(candidate);
            return candidate;
        };
        let root = components.find((component) => component.id === 'root');
        if (root && root.component !== 'Column') {
            // The top isn't a Column: it becomes the first child of one.
            const body = free('form_body');
            root.id = body;
            for (const component of components) {
                if (component.child === 'root') component.child = body;
                if (Array.isArray(component.children)) component.children = (component.children as string[]).map((id) => (id === 'root' ? body : id));
            }
            root = { id: 'root', component: 'Column', children: [body] };
            components.unshift(root);
        }
        if (root && Array.isArray(root.children)) {
            const submitLabel = input.submit?.trim() || 'Submit';
            const cancelLabel = input.cancel?.trim() || 'Cancel';
            const row = free(FORM_BUTTON_IDS.row);
            const submit = free(FORM_BUTTON_IDS.submit);
            const cancel = free(FORM_BUTTON_IDS.cancel);
            const submitText = free(`${submit}_label`);
            const cancelText = free(`${cancel}_label`);
            root.children = [...(root.children as string[]), row];
            components.push(
                { id: row, component: 'Row', justify: 'start', children: [submit, cancel] },
                { id: submit, component: 'Button', variant: 'primary', child: submitText, action: { event: { name: 'submit', userMessage: submitLabel } } },
                { id: submitText, component: 'Text', text: submitLabel },
                { id: cancel, component: 'Button', variant: 'default', child: cancelText, action: { event: { name: CANCEL_EVENT, userMessage: cancelLabel } } },
                { id: cancelText, component: 'Text', text: cancelLabel }
            );
        }
    }

    // Every button but Cancel answers with every input's value.
    const keys = answerKeys(components);
    for (const component of components) {
        const event = eventOf(component);
        if (!event || event.name === CANCEL_EVENT) continue;
        event.context = { ...Object.fromEntries(keys.map((key) => [key, { '@path': `/${key.replace(/~/g, '~0').replace(/\//g, '~1')}` }])), ...(event.context ?? {}) };
    }
    return { surface, message, errors: validateSurface(surface, { profile }) };
}

// Builders for surfaces a host's code makes (a tool's ask: docs/a2ui.md, Secrets). Each returns a component written
// nested, for `buildForm`.

type Extra = Record<string, unknown>;
export const ui = {
    text: (text: string, extra: Extra = {}) => ({ component: 'Text', text, ...extra }),
    heading: (text: string) => ({ component: 'Text', text: `### ${text}` }),
    caption: (text: string) => ({ component: 'Text', text, variant: 'caption' }),
    column: (...children: unknown[]) => ({ component: 'Column', children }),
    row: (...children: unknown[]) => ({ component: 'Row', children }),
    card: (child: unknown) => ({ component: 'Card', child }),
    divider: () => ({ component: 'Divider' }),
    textField: (label: string, path: string, extra: Extra = {}) => ({ component: 'TextField', label, value: { '@path': path }, ...extra }),
    checkBox: (label: string, path: string, extra: Extra = {}) => ({ component: 'CheckBox', label, value: { '@path': path }, ...extra }),
    choicePicker: (label: string, path: string, options: { label: string; value: string }[], extra: Extra = {}) => ({ component: 'ChoicePicker', label, options, value: { '@path': path }, ...extra }),
    secretField: (label: string, slot: string, extra: { hint?: string; link?: { label: string; url: string } } = {}) => ({ component: 'SecretField', label, slot, ...extra }),
    required: (path: string, message?: string) => ({ condition: { '@call': 'required', args: { value: { '@path': path } } }, ...(message ? { message } : {}) })
};
