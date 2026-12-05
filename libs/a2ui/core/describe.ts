import { CANCEL_EVENT } from './checks.ts';
import { getAt, resolvePath, type Scope } from './data.ts';
import { formatNumber, isBinding, resolve, textOf, type EvalContext } from './functions.ts';
import { INPUT_NAMES } from './schema.ts';
import { referencesOf } from './validate.ts';
import type { A2uiComponent, ActionEvent, Surface } from './types.ts';

// A surface as short text (docs/a2ui.md): what a messenger is sent and a phone could say of a form, and what the
// bubble reads of a view. Its labels are the surface's own words, as written.

/** The labels of a surface's inputs, in order (a SecretField's too). */
export function inputLabels(surface: Pick<Surface, 'components'>): string[] {
    const byId = new Map(surface.components.map((component) => [component.id, component]));
    const out: string[] = [];
    const walk = (id: string, seen: Set<string>) => {
        const component = byId.get(id);
        if (!component || seen.has(id)) return;
        seen.add(id);
        if ((INPUT_NAMES as readonly string[]).includes(component.component) || component.component === 'SecretField') {
            const label = typeof component.label === 'string' ? component.label : typeof component.placeholder === 'string' ? component.placeholder : component.id;
            out.push(label.trim());
        }
        for (const ref of referencesOf(component).ids) walk(ref.id, seen);
    };
    walk('root', new Set());
    return out.filter(Boolean);
}

/** A form in one line: "Log a workout: Exercise, Sets, Weight (lb)". */
export function formSummary(title: string, surface: Pick<Surface, 'components'>): string {
    const labels = inputLabels(surface);
    const head = title.trim();
    if (!labels.length) return head;
    return head ? `${head}: ${labels.join(', ')}` : labels.join(', ');
}

/** How a figure or a cell is written: a number grouped, minutes as hours and minutes, a date as ISO's day. */
function cell(value: unknown, format: string | undefined, context: EvalContext): string {
    if (value === undefined || value === null || value === '') return '';
    if (format === 'number' && typeof value === 'number') return formatNumber(value, context);
    if (format === 'minutes' && typeof value === 'number') return `${Math.floor(value / 60)}h ${String(Math.round(value % 60)).padStart(2, '0')}m`;
    if (Array.isArray(value)) return value.map((item) => textOf(item)).join(', ');
    return textOf(value);
}

/**
 * A surface as lines of text, cut to `max` characters: headings and texts, each input with its value, each figure, a
 * table's rows a line each (with their `_id`), tabs by title. For the model and the bubble.
 */
export function describeSurface(surface: Surface, options: { max?: number; locale?: string } = {}): string {
    const max = options.max ?? 4000;
    const byId = new Map(surface.components.map((component) => [component.id, component]));
    const lines: string[] = [];
    const data = surface.dataModel ?? {};
    const text = (value: unknown, scope: Scope) => textOf(resolve(value, { data, scope, locale: options.locale }));
    const walk = (id: string, scope: Scope, seen: Set<string>) => {
        const component = byId.get(id);
        if (!component || seen.has(`${id}@${scope.base}`)) return;
        seen.add(`${id}@${scope.base}`);
        const context: EvalContext = { data, scope, locale: options.locale };
        switch (component.component) {
            case 'Text':
                lines.push(text(component.text, scope));
                break;
            case 'Stat':
                lines.push(
                    `${text(component.label, scope)}: ${cell(resolve(component.value, context), (component.format as string) ?? 'number', context)}${component.unit ? ` ${text(component.unit, scope)}` : ''}`
                );
                break;
            case 'Table': {
                const rows = isBinding(component.rows) ? getAt(data, resolvePath(component.rows['@path'], scope)) : undefined;
                const columns = (component.columns ?? []) as { field: string; label: string; format?: string }[];
                lines.push(`Table: ${columns.map((column) => column.label).join(' | ')}`);
                if (!Array.isArray(rows) || rows.length === 0) lines.push('(no rows)');
                else
                    for (const row of rows as Record<string, unknown>[])
                        lines.push(`${columns.map((column) => cell(row?.[column.field], column.format, context)).join(' | ')}${row && '_id' in row ? ` (${textOf(row._id)})` : ''}`);
                break;
            }
            case 'Chart': {
                const rows = isBinding(component.rows) ? getAt(data, resolvePath(component.rows['@path'], scope)) : undefined;
                lines.push(
                    `Chart${component.label ? ` "${component.label as string}"` : ''}: ${Array.isArray(rows) ? rows.length : 0} rows of ${[component.y].flat().join(', ')} by ${component.x as string}`
                );
                break;
            }
            case 'SecretField':
                lines.push(`${component.label as string}: (a password box)`);
                break;
            case 'Button': {
                const child = byId.get(component.child as string);
                lines.push(`[${child?.component === 'Text' ? text(child.text, scope) : component.id}]`);
                return;
            }
            default:
                if ((INPUT_NAMES as readonly string[]).includes(component.component)) {
                    const label = component.label !== undefined ? text(component.label, scope) : component.id;
                    lines.push(`${label}: ${cell(resolve(component.value, context), undefined, context)}`);
                }
        }
        if (component.component === 'Tabs')
            for (const tab of (component.tabs ?? []) as { title: unknown; child: string }[]) {
                lines.push(`Tab: ${text(tab.title, scope)}`);
                walk(tab.child, scope, seen);
            }
        const { ids, template } = referencesOf(component);
        if (component.component !== 'Tabs') for (const ref of ids) walk(ref.id, scope, seen);
        if (template) {
            const list = getAt(data, resolvePath(template.path, scope));
            if (Array.isArray(list)) list.forEach((_item, index) => walk(template.componentId, { base: `${resolvePath(template.path, scope)}/${index}`, index }, seen));
        }
    };
    walk('root', { base: '' }, new Set());
    const out = lines.filter((line) => line.trim()).join('\n');
    return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

/**
 * A surface simple enough to be a messenger's buttons (docs/a2ui.md, On a phone, and on messengers; Later): only
 * buttons with events (at most four), or one single-choice ChoicePicker of at most six options and a submit. Null
 * otherwise. The seam for messengers drawing forms; not used in v1.
 */
export function simple(surface: Pick<Surface, 'components'>): { choices: { label: string; event: string; value?: string }[] } | null {
    const inputs = surface.components.filter((component) => (INPUT_NAMES as readonly string[]).includes(component.component) || component.component === 'SecretField');
    const buttons = surface.components.filter((component) => component.component === 'Button' && (component.action as { event?: ActionEvent })?.event);
    const label = (button: A2uiComponent) => {
        const child = surface.components.find((component) => component.id === button.child);
        return child && typeof child.text === 'string' ? child.text : button.id;
    };
    if (inputs.length === 0 && buttons.length > 0 && buttons.length <= 4)
        return { choices: buttons.map((button) => ({ label: label(button), event: (button.action as { event: ActionEvent }).event.name })) };
    const picker = inputs[0];
    if (inputs.length === 1 && picker!.component === 'ChoicePicker' && picker!.variant !== 'multipleSelection') {
        const options = (picker!.options ?? []) as { label: unknown; value: string }[];
        const submit = buttons.find((button) => (button.action as { event: ActionEvent }).event.name !== CANCEL_EVENT);
        if (options.length > 0 && options.length <= 6 && submit && options.every((option) => typeof option.label === 'string'))
            return { choices: options.map((option) => ({ label: option.label as string, event: (submit.action as { event: ActionEvent }).event.name, value: option.value })) };
    }
    return null;
}
