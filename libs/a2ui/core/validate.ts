import type { z } from 'zod';

import { isPointer, isRelative, jsonBytes } from './data.ts';
import { ACTIVATION_FUNCTION_NAMES, RECORD_FUNCTION_NAMES, isBinding, isCall, parseFormatString, regexProblem, type Expression } from './functions.ts';
import { FUNCTION_ARGS, INPUT_NAMES, LIMITS, PROFILE_COMPONENTS, PROFILE_FUNCTIONS, componentSchema, type Profile } from './schema.ts';
import type { A2uiComponent, A2uiError, ChildTemplate, Surface } from './types.ts';

// A surface checked whole (docs/a2ui.md, Validation): each component against its profile's zod, then what a schema
// can't say: one root, ids unique and UAX #31 identifiers, every reference found, no cycles, each component reachable,
// `weight` only under a Row or Column, a template's component used only as one, paths valid JSON Pointers (relative
// ones only inside a template), functions known to the profile with their arguments, record functions only on the
// collections allowed and only from a click, `@index` only in a template, sizes. The answer is A2UI errors, the first five.

/** How a surface is checked. */
export interface ValidateOptions {
    profile: Profile;
    /** The collections a view's record functions may change (a view's own). Absent: none. */
    collections?: readonly string[];
    /** At most this many errors (default 5). */
    maxErrors?: number;
}

/** UAX #31: what an id, a component's or a function's name may be. */
export const IDENTIFIER = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u;

/** Components that load a URL: never drawn (docs/a2ui.md, Safety). */
const URL_COMPONENTS = ['Image', 'Video', 'AudioPlayer'];

/** What the model is told when it asks for a password in a form. */
export const NO_SECRETS_IN_FORMS = 'Never ask for a password in a form: the tools ask for it in a box of their own.';

/** The references a component makes: each child's id and where it is written, and its template. */
export function referencesOf(component: A2uiComponent): { ids: { id: string; path: string }[]; template: ChildTemplate | null } {
    const ids: { id: string; path: string }[] = [];
    let template: ChildTemplate | null = null;
    if (typeof component.child === 'string') ids.push({ id: component.child, path: 'child' });
    const children = component.children;
    if (Array.isArray(children)) children.forEach((id, index) => typeof id === 'string' && ids.push({ id, path: `children/${index}` }));
    else if (children && typeof children === 'object' && typeof (children as ChildTemplate).componentId === 'string') template = children as ChildTemplate;
    if (Array.isArray(component.tabs)) (component.tabs as { child?: unknown }[]).forEach((tab, index) => typeof tab?.child === 'string' && ids.push({ id: tab.child, path: `tabs/${index}/child` }));
    return { ids, template };
}

/** Whether a component may hold `weight`: only as a child of a Row or Column. */
const FLEX = new Set(['Row', 'Column']);

/** A zod issue in words: where in the component, and what. */
function issueText(issue: z.core.$ZodIssue): string {
    const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
    if (issue.code === 'unrecognized_keys') return `${where}${issue.keys.join(', ')} ${issue.keys.length === 1 ? 'isn’t a property' : 'aren’t properties'} of this component`;
    if (issue.code === 'invalid_value') return `${where}must be one of ${issue.values.map((value) => JSON.stringify(value)).join(', ')}`;
    if (issue.code === 'invalid_union') return `${where}isn’t a valid value (a literal, a {"@path"} binding or a {"@call"} function)`;
    if (issue.code === 'too_small' && issue.origin === 'array') return `${where}needs at least ${issue.minimum} item${Number(issue.minimum) === 1 ? '' : 's'}`;
    return `${where}${issue.message}`;
}

/** Checks a surface; returns its errors (none: it can be drawn and stored). */
export function validateSurface(surface: Surface, options: ValidateOptions): A2uiError[] {
    const { profile } = options;
    const errors: A2uiError[] = [];
    const max = options.maxErrors ?? LIMITS.errors;
    const surfaceId = surface.surfaceId;
    const add = (path: string, message: string, code: A2uiError['code'] = 'VALIDATION_FAILED') => {
        if (errors.length < max && !errors.some((error) => error.path === path && error.message === message)) errors.push({ code, surfaceId, path, message });
    };
    const components = Array.isArray(surface.components) ? surface.components : [];
    if (components.length === 0) {
        add('/components', 'A surface needs at least one component, with the id "root".');
        return errors;
    }
    if (components.length > LIMITS.components[profile]) add('/components', `Too many components: ${components.length}, at most ${LIMITS.components[profile]} here.`);
    if (surface.dataModel !== undefined && (surface.dataModel === null || typeof surface.dataModel !== 'object' || Array.isArray(surface.dataModel)))
        add('/dataModel', 'The data model must be an object.');
    else if (jsonBytes(surface.dataModel ?? {}) > LIMITS.dataBytes) add('/dataModel', `The data model is too large: at most ${LIMITS.dataBytes / 1024} KB.`);

    // Each component on its own: known to the profile, and its properties.
    const byId = new Map<string, { component: A2uiComponent; index: number }>();
    components.forEach((component, index) => {
        const at = `/components/${index}`;
        if (component === null || typeof component !== 'object' || Array.isArray(component)) return add(at, 'A component must be an object with an id and a component type.');
        const type = String(component.component ?? '');
        const id = typeof component.id === 'string' ? component.id : '';
        const name = `${type || 'component'}${id ? ` '${id}'` : ''}`;
        if (!id) add(`${at}/id`, `${name} has no id.`);
        else if (!IDENTIFIER.test(id)) add(`${at}/id`, `"${id}" isn’t a valid id: use letters, digits and _ (like meal_table), starting with a letter.`);
        else if (byId.has(id)) add(`${at}/id`, `The id "${id}" is used twice.`);
        else byId.set(id, { component, index });
        if (!type) return add(`${at}/component`, `${name} has no component type.`);
        if (URL_COMPONENTS.includes(type)) return add(`${at}/component`, `${type} isn’t drawn: it would load a URL.`);
        if ((type === 'SecretField' || (type === 'TextField' && component.variant === 'obscured')) && profile !== 'code') return add(at, NO_SECRETS_IN_FORMS);
        const schema = componentSchema(profile, type);
        if (!schema) return add(`${at}/component`, `${type} can’t be used here. Use one of: ${PROFILE_COMPONENTS[profile].join(', ')}.`);
        const parsed = schema.safeParse(component);
        if (!parsed.success) for (const issue of parsed.error.issues.slice(0, 3)) add(`${at}${issue.path.length ? `/${issue.path.join('/')}` : ''}`, `${name}: ${issueText(issue)}.`);
        if ((INPUT_NAMES as readonly string[]).includes(type) && !isBinding(component.value))
            add(`${at}/value`, `${name}: bind its value to a path in the data model, like {"@path": "/${id || 'name'}"}.`);
        if (type === 'DateTimeInput' && component.enableDate !== true && component.enableTime !== true) add(at, `${name}: set enableDate or enableTime (or both) to true.`);
        if (type === 'Slider' && typeof component.max === 'number' && typeof component.min === 'number' && component.min >= component.max) add(`${at}/min`, `${name}: min must be less than max.`);
        if (type === 'ChoicePicker' && Array.isArray(component.options)) {
            const values = (component.options as { value?: unknown }[]).map((option) => option?.value);
            if (new Set(values).size !== values.length) add(`${at}/options`, `${name}: each option needs its own value.`);
        }
    });
    if (!byId.has('root')) add('/components', 'One component must have the id "root": the top of the surface.');

    // The tree, from the root: references found, one parent each, no cycles, depth, templates, weight.
    const parents = new Map<string, string>();
    const templates = new Set<string>();
    const referenced = new Set<string>();
    for (const { component, index } of byId.values()) {
        const { ids, template } = referencesOf(component);
        for (const ref of ids) {
            if (!byId.has(ref.id)) add(`/components/${index}/${ref.path}`, `${component.component} '${component.id}' refers to "${ref.id}", which isn’t a component of this surface.`);
            else if (ref.id === 'root') add(`/components/${index}/${ref.path}`, `"root" is the top of the surface: it can’t be a child.`);
            else if (parents.has(ref.id) && parents.get(ref.id) !== component.id) add(`/components/${index}/${ref.path}`, `"${ref.id}" has two parents: a component is shown in one place.`);
            else parents.set(ref.id, component.id);
            referenced.add(ref.id);
        }
        if (template) {
            if (!byId.has(template.componentId)) add(`/components/${index}/children/componentId`, `The template "${template.componentId}" isn’t a component of this surface.`);
            else templates.add(template.componentId);
            if (!isPointer(template.path) && !isRelativePointer(template.path)) add(`/components/${index}/children/path`, `"${template.path}" isn’t a valid path.`);
        }
    }
    for (const id of templates) if (referenced.has(id)) add(`/components/${byId.get(id)!.index}`, `"${id}" is a template: it can’t also be a child by id.`);

    const seen = new Set<string>();
    const walk = (id: string, depth: number, parentType: string | null, inTemplate: boolean, trail: Set<string>) => {
        const found = byId.get(id);
        if (!found) return;
        const { component, index } = found;
        if (trail.has(id)) return add(`/components/${index}`, `"${id}" holds itself: the components make a loop.`);
        if (depth > LIMITS.depth) return add(`/components/${index}`, `The surface is nested too deeply (more than ${LIMITS.depth} levels).`);
        seen.add(id);
        if (component.weight !== undefined && !FLEX.has(parentType ?? '')) add(`/components/${index}/weight`, `${component.component} '${id}': weight only works directly inside a Row or Column.`);
        checkValues(component, index, inTemplate);
        const next = new Set(trail).add(id);
        const { ids, template } = referencesOf(component);
        for (const ref of ids) if (ref.id !== 'root') walk(ref.id, depth + 1, String(component.component), inTemplate, next);
        if (template) walk(template.componentId, depth + 1, String(component.component), true, next);
    };

    /** The bindings and calls in a component's properties: paths valid, functions known, with their arguments. */
    const checkValues = (component: A2uiComponent, index: number, inTemplate: boolean) => {
        const name = `${component.component} '${component.id}'`;
        const visit = (value: unknown, path: string[], action: boolean, rowScope: boolean) => {
            const at = `/components/${index}/${path.join('/')}`;
            if (Array.isArray(value)) return value.forEach((item, i) => visit(item, [...path, String(i)], false, rowScope));
            if (value === null || typeof value !== 'object') return;
            if (isBinding(value)) {
                const pointer = value['@path'];
                if (isRelative(pointer) && pointer !== '' && !inTemplate && !rowScope)
                    add(`${at}/@path`, `${name}: "${pointer}" is relative, which only works inside a template or a table’s row action: start it with "/".`);
                else if (!isRelative(pointer) && !isPointer(pointer)) add(`${at}/@path`, `${name}: "${pointer}" isn’t a valid path.`);
                else if (isRelative(pointer) && !isRelativePointer(pointer)) add(`${at}/@path`, `${name}: "${pointer}" isn’t a valid path.`);
                return;
            }
            if (isCall(value)) {
                const fn = value['@call'];
                const allowed = fn === '@index' ? inTemplate : PROFILE_FUNCTIONS[profile].includes(fn);
                if (!allowed) {
                    if (fn === '@index') add(`${at}/@call`, `${name}: @index only works inside a template.`);
                    else if (fn === 'openUrl') add(`${at}/@call`, `${name}: openUrl isn’t available: nothing outside is opened.`);
                    else add(`${at}/@call`, `${name}: there is no function "${fn}" here. The functions: ${PROFILE_FUNCTIONS[profile].join(', ')}.`);
                    return;
                }
                if (ACTIVATION_FUNCTION_NAMES.includes(fn) && !action) add(`${at}/@call`, `${name}: ${fn} runs only from a click: put it in a button’s action.`);
                const args = FUNCTION_ARGS[fn];
                const parsed = args?.safeParse(value.args ?? {});
                if (parsed && !parsed.success) add(`${at}/args`, `${name}: ${fn}: ${issueText(parsed.error.issues[0]!)}.`);
                if ((RECORD_FUNCTION_NAMES as readonly string[]).includes(fn)) {
                    const collection = (value.args as { collection?: unknown } | undefined)?.collection;
                    if (typeof collection === 'string' && !(options.collections ?? []).includes(collection))
                        add(`${at}/args/collection`, `${name}: ${fn} can only change this view’s own collections (${(options.collections ?? []).join(', ') || 'none'}), not ${collection}.`);
                }
                if (fn === 'regex' && typeof value.args?.pattern === 'string') {
                    const problem = regexProblem(value.args.pattern);
                    if (problem) add(`${at}/args/pattern`, `${name}: the pattern can’t be used: ${problem}.`);
                }
                if (fn === 'formatString' && typeof value.args?.value === 'string') checkFormat(value.args.value, `${at}/args/value`);
                for (const [key, arg] of Object.entries(value.args ?? {})) visit(arg, [...path, 'args', key], false, rowScope);
                return;
            }
            for (const [key, item] of Object.entries(value)) visit(item, [...path, key], false, rowScope);
        };
        /** A formatString's `${…}`: readable, its paths valid, its functions known. */
        const checkFormat = (text: string, at: string) => {
            let parts: (string | Expression)[];
            try {
                parts = parseFormatString(text);
            } catch (error) {
                return add(at, `${name}: formatString: ${(error as Error).message}`);
            }
            for (const part of parts) {
                if (typeof part === 'string') continue;
                if ('path' in part) {
                    if (isRelative(part.path) && !inTemplate) add(at, `${name}: formatString: "\${${part.path}}" is relative, which only works inside a template.`);
                } else if (!PROFILE_FUNCTIONS[profile].includes(part.call) || ACTIVATION_FUNCTION_NAMES.includes(part.call))
                    add(at, `${name}: formatString: there is no function "${part.call}" here.`);
            }
        };
        for (const [key, value] of Object.entries(component)) {
            if (key === 'id' || key === 'component' || key === 'children' || key === 'child') continue;
            if (key === 'action' && value && typeof value === 'object' && 'functionCall' in value) visit((value as { functionCall: unknown }).functionCall, ['action', 'functionCall'], true, false);
            else if (key === 'rowActions' && Array.isArray(value))
                value.forEach((rowAction, i) => {
                    const actionOf = (rowAction as { action?: unknown })?.action;
                    if (actionOf && typeof actionOf === 'object' && 'functionCall' in actionOf)
                        visit((actionOf as { functionCall: unknown }).functionCall, ['rowActions', String(i), 'action', 'functionCall'], true, true);
                    else visit(actionOf, ['rowActions', String(i), 'action'], false, true);
                });
            else visit(value, [key], false, false);
        }
    };

    if (byId.has('root')) walk('root', 0, 'Surface', false, new Set());
    for (const { component, index } of byId.values())
        if (!seen.has(component.id) && component.id !== 'root') add(`/components/${index}`, `${component.component} '${component.id}' isn’t inside root or any of its children: it would never show.`);
    return errors;
}

/** A relative path inside a template: tokens joined by `/`, not starting with one (`food`, `meta/kcal`, `./food`). */
function isRelativePointer(path: string): boolean {
    return path === '' || isPointer(`/${path.startsWith('./') ? path.slice(2) : path}`);
}

/** The errors as text a model can act on: one per line, with where. */
export function errorsText(errors: readonly A2uiError[]): string {
    return errors.map((error) => `- ${error.path}: ${error.message}`).join('\n');
}
