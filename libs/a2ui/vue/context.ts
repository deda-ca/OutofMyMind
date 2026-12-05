import { inject, type ComputedRef, type InjectionKey, type Ref } from 'vue';

import { ROOT, getAt, resolvePath, setAt, type Scope } from '../core/data.ts';
import { isBinding, resolve, type EvalContext } from '../core/functions.ts';
import type { A2uiComponent, ChildTemplate, DataBinding } from '../core/types.ts';
import en from '../i18n/en.ts';

// What a surface's components share (docs/a2ui.md, The renderer): the components by id, the data model, the host's
// text and handlers, and the secrets typed in its SecretFields, which stay here and never reach the data model.

/** The host's `t(key, params)`, keys as in `i18n/en.ts` (`table.total`); without one, the package's own English. */
export type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The package's own catalog: `domain.leaf`, `{name}` filled in. */
export const ownText: Translate = (key, params) => {
    const [domain, leaf] = key.split('.');
    const found = (en as Record<string, Record<string, string>>)[domain!]?.[leaf!];
    if (found === undefined) return key;
    return found.replace(/\{(\w+)\}/g, (match, name: string) => (params && name in params ? String(params[name]) : match));
};

/** A host's Mermaid (or other) drawing of a chart's source: its SVG, already safe, or why not. */
export type DrawDiagram = (source: string) => Promise<{ svg: string } | { error: string }>;

/** A host's Markdown: the text as safe HTML, with no links, images or HTML of its own. */
export type RenderMarkdown = (text: string) => string;

export interface SurfaceContext {
    surfaceId: ComputedRef<string>;
    byId: ComputedRef<Map<string, A2uiComponent>>;
    data: Ref<Record<string, unknown>>;
    secrets: Record<string, string>;
    readonly: ComputedRef<boolean>;
    t: ComputedRef<Translate>;
    markdown: ComputedRef<RenderMarkdown | null>;
    drawDiagram: ComputedRef<DrawDiagram | null>;
    locale: ComputedRef<string>;
    timeZone: ComputedRef<string | undefined>;
    /** Whether the user tried to send: every failing check shows, not only those of inputs touched. */
    tried: Ref<boolean>;
    /** The inputs the user has changed, by id: their checks show. */
    touched: Set<string>;
    /** The row selected in a table, by the table's id. */
    selected: Record<string, unknown>;
    /** A button pressed (or a table's row action): its action run. */
    press(component: A2uiComponent, scope: Scope, action: unknown): void;
}

export const SURFACE: InjectionKey<SurfaceContext> = Symbol('a2ui-surface');

/** The surface's context, inside `A2uiSurface`. */
export function useSurface(): SurfaceContext {
    const context = inject(SURFACE);
    if (!context) throw new Error('An A2UI component is drawn outside A2uiSurface.');
    return context;
}

/** The context functions are worked out in. */
export function evalContext(surface: SurfaceContext, scope: Scope = ROOT): EvalContext {
    return { data: surface.data.value, scope, locale: surface.locale.value, timeZone: surface.timeZone.value };
}

/** A dynamic value worked out now; a failure is nothing. */
export function valueOf(surface: SurfaceContext, value: unknown, scope: Scope = ROOT): unknown {
    try {
        return resolve(value, evalContext(surface, scope));
    } catch {
        return undefined;
    }
}

/** A value written to an input's binding (nothing for a literal: there is nowhere to write it). */
export function write(surface: SurfaceContext, binding: unknown, scope: Scope, value: unknown): void {
    if (!isBinding(binding) || surface.readonly.value) return;
    const pointer = resolvePath((binding as DataBinding)['@path'], scope);
    if (!pointer) return;
    setAt(surface.data.value, pointer, value);
}

/** What an input's binding holds now. */
export function bound(surface: SurfaceContext, binding: unknown, scope: Scope): unknown {
    if (!isBinding(binding)) return valueOf(surface, binding, scope);
    return getAt(surface.data.value, resolvePath(binding['@path'], scope));
}

/** A container's children to draw: each id with its scope; a template's component once per item of its list. */
export function childrenOf(surface: SurfaceContext, children: unknown, scope: Scope): { id: string; scope: Scope; key: string }[] {
    if (Array.isArray(children)) return children.filter((id): id is string => typeof id === 'string').map((id) => ({ id, scope, key: `${id}@${scope.base}` }));
    if (children && typeof children === 'object' && typeof (children as ChildTemplate).componentId === 'string') {
        const template = children as ChildTemplate;
        const base = resolvePath(template.path, scope);
        const list = getAt(surface.data.value, base);
        if (!Array.isArray(list)) return [];
        return list.map((_item, index) => ({ id: template.componentId, scope: { base: `${base}/${index}`, index }, key: `${template.componentId}@${base}/${index}` }));
    }
    return [];
}

/** The text of a dynamic string, worked out. */
export function textOf(surface: SurfaceContext, value: unknown, scope: Scope): string {
    const resolved = valueOf(surface, value, scope);
    if (resolved === undefined || resolved === null) return '';
    return typeof resolved === 'string' ? resolved : typeof resolved === 'object' ? JSON.stringify(resolved) : String(resolved);
}

/** `@accessibility` as ARIA attributes. */
export function ariaOf(surface: SurfaceContext, component: A2uiComponent, scope: Scope): Record<string, string | boolean | undefined> {
    const a11y = component['@accessibility'];
    if (!a11y) return {};
    return {
        'aria-label': a11y.label !== undefined ? textOf(surface, a11y.label, scope) : undefined,
        'aria-description': a11y.description !== undefined ? textOf(surface, a11y.description, scope) : undefined,
        'aria-live': a11y.live && a11y.live !== 'off' ? a11y.live : undefined,
        'aria-hidden': a11y.hidden !== undefined && valueOf(surface, a11y.hidden, scope) === true ? true : undefined
    };
}

/** A DOM id for a component drawn in a scope (a template's item has its own). */
export function domId(surface: SurfaceContext, component: A2uiComponent, scope: Scope): string {
    return `a2ui-${surface.surfaceId.value}-${component.id}${scope.index !== undefined ? `-${scope.index}` : ''}`.replace(/[^\w-]/g, '_');
}
