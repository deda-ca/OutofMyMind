import { copy, getAt, isRelative, setAt } from './data.ts';
import { isBinding, isEmpty, resolve, toDate, truthy, type EvalContext } from './functions.ts';
import { INPUT_NAMES } from './schema.ts';
import type { A2uiAction, A2uiComponent, CheckRule, Surface, ValidationResult } from './types.ts';

// `@checks` evaluated (docs/a2ui.md, Components, bindings, lists): a failing check shows its message under the input,
// and a button whose checks fail is disabled. And an answer checked against its form on the server (Forms, step 5): the
// browser's word isn't taken for it.

/** The messages of a component's checks that fail now (none: it passes). */
export function failedChecks(component: A2uiComponent, context: EvalContext): string[] {
    const checks = (component['@checks'] ?? []) as CheckRule[];
    const failed: string[] = [];
    for (const check of checks) {
        let result: unknown;
        try {
            result = resolve(check.condition, context);
        } catch {
            result = false;
        }
        if (truthy(result)) continue;
        const own = result && typeof result === 'object' ? (result as ValidationResult).message : undefined;
        failed.push(check.message ?? own ?? 'Not valid');
    }
    return failed;
}

/** The longest text an input may answer, in characters. */
export const ANSWER_TEXT_MAX = 10_000;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

/** Why a value doesn't fit its input (a number field a number, a choice among the options, a date ISO 8601), or null. Empty fits. */
export function inputProblem(component: A2uiComponent, value: unknown): string | null {
    const label = typeof component.label === 'string' ? `"${component.label}"` : `'${component.id}'`;
    if (value === undefined || value === null) return null;
    switch (component.component) {
        case 'TextField':
            if (component.variant === 'number') return value === '' || (typeof value === 'number' && Number.isFinite(value)) ? null : `${label} must be a number.`;
            if (typeof value !== 'string') return `${label} must be text.`;
            return value.length > ANSWER_TEXT_MAX ? `${label} is too long.` : null;
        case 'CheckBox':
            return typeof value === 'boolean' ? null : `${label} must be true or false.`;
        case 'ChoicePicker': {
            if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return `${label} must be a list of the options’ values.`;
            const options = new Set(((component.options ?? []) as { value: string }[]).map((option) => option.value));
            const unknown = value.find((item) => !options.has(item));
            if (unknown !== undefined) return `${label}: "${unknown}" isn’t one of its options.`;
            if (component.variant !== 'multipleSelection' && value.length > 1) return `${label} takes one choice.`;
            return null;
        }
        case 'Slider': {
            if (typeof value !== 'number' || !Number.isFinite(value)) return `${label} must be a number.`;
            const min = typeof component.min === 'number' ? component.min : 0;
            const max = typeof component.max === 'number' ? component.max : Infinity;
            return value < min || value > max ? `${label} must be between ${min} and ${max}.` : null;
        }
        case 'DateTimeInput': {
            if (value === '') return null;
            if (typeof value !== 'string') return `${label} must be a date or time in ISO 8601.`;
            const both = component.enableDate === true && component.enableTime === true;
            const form = both ? DATE_TIME : component.enableTime === true ? TIME : DATE;
            if (!form.test(value)) return `${label} must be ${both ? 'a date and time' : component.enableTime === true ? 'a time' : 'a date'} in ISO 8601.`;
            const at = toDate(value);
            const bound = (edge: unknown) => (typeof edge === 'string' ? toDate(edge) : null);
            const min = bound(component.min);
            const max = bound(component.max);
            if (at && min && at < min) return `${label} is before ${component.min as string}.`;
            if (at && max && at > max) return `${label} is after ${component.max as string}.`;
            return null;
        }
        default:
            return null;
    }
}

/** An answer checked: the form's data as answered, and whether it was its Cancel; or why it was refused. */
export type AnswerCheck = { ok: true; cancelled: boolean; data: Record<string, unknown> } | { ok: false; problem: string };

/** The name of the event that cancels a form (Jarvis's own Cancel button). */
export const CANCEL_EVENT = 'cancel';

/**
 * An answer (`action`) checked against its surface, on the server: the button exists and has that event; each value of
 * its context is the button's (a literal unchanged, a binding's value written to its path); each input's value fits it;
 * the checks the surface declared pass (not for Cancel, which only needs its button).
 */
export function checkAnswer(surface: Surface, action: A2uiAction): AnswerCheck {
    if (action.surfaceId !== surface.surfaceId) return { ok: false, problem: 'The answer is for another form.' };
    const button = surface.components.find((component) => component.id === action.sourceComponentId);
    const event =
        button?.component === 'Button' && button.action && typeof button.action === 'object' && 'event' in button.action
            ? (button.action as { event: { name: string; context?: Record<string, unknown> } }).event
            : null;
    if (!button || !event) return { ok: false, problem: 'The form has no such button.' };
    if (event.name !== action.name) return { ok: false, problem: 'The button’s event isn’t that.' };
    const cancelled = event.name === CANCEL_EVENT;
    const data = copy(surface.dataModel ?? {});
    if (cancelled) return { ok: true, cancelled, data };

    const expected = event.context ?? {};
    for (const key of Object.keys(action.context)) if (!(key in expected)) return { ok: false, problem: `"${key}" isn’t part of this form’s answer.` };
    for (const [key, value] of Object.entries(expected)) {
        const answered = action.context[key];
        if (isBinding(value) && !isRelative(value['@path'])) {
            if (answered !== undefined) setAt(data, value['@path'], copy(answered));
        } else if (JSON.stringify(resolve(value, { data: surface.dataModel ?? {} })) !== JSON.stringify(answered ?? null) && answered !== undefined)
            return { ok: false, problem: `"${key}" can’t be changed.` };
    }
    const context: EvalContext = { data };
    for (const component of surface.components) {
        if (!(INPUT_NAMES as readonly string[]).includes(component.component) || !isBinding(component.value)) continue;
        const value = getAt(data, component.value['@path']);
        const problem = inputProblem(component, value);
        if (problem) return { ok: false, problem };
        const failed = failedChecks(component, context);
        if (failed.length) return { ok: false, problem: `${typeof component.label === 'string' ? `"${component.label}"` : component.id}: ${failed[0]}` };
    }
    const failed = failedChecks(button, context);
    if (failed.length) return { ok: false, problem: failed[0]! };
    return { ok: true, cancelled, data };
}

/** The slots of a surface's SecretFields: where the secrets typed in it may go. */
export function secretSlots(surface: Pick<Surface, 'components'>): string[] {
    return surface.components.filter((component) => component.component === 'SecretField' && typeof component.slot === 'string').map((component) => component.slot as string);
}

/** Whether an input's value is empty: what `required` refuses. */
export { isEmpty };
