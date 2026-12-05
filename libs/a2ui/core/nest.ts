import type { A2uiComponent, A2uiError } from './types.ts';

// A nested surface flattened to the standard list (docs/a2ui.md, Local models): a small model loses track of ids, so
// the tools take children inline, ids optional. Each inline child gets an id from its type (`textField_2`) and its place
// takes the id; a child written as a string is a reference, as on the wire. Several components at the top are wrapped
// in a Column, the root; one is the root itself. A list that already has a "root" is taken as the flat list it is.

/** A component as a model may write it: its id optional, its children inline or by id. */
export type NestedComponent = Record<string, unknown> & { component?: unknown; id?: unknown };

/** A nested list flattened: the components, and what couldn't be read. */
export interface Flattened {
    components: A2uiComponent[];
    errors: A2uiError[];
}

/** `textField`: a type's name with its first letter small, for the ids made for it. */
function stem(type: string): string {
    const clean = type.replace(/[^\p{L}\p{N}_]/gu, '') || 'component';
    return clean[0]!.toLowerCase() + clean.slice(1);
}

/** Flattens `items` (one or several components, nested) into a flat list whose top is "root". */
export function flatten(items: readonly unknown[], surfaceId = ''): Flattened {
    const errors: A2uiError[] = [];
    const out: A2uiComponent[] = [];
    const taken = new Set<string>();
    const counters = new Map<string, number>();
    const error = (path: string, message: string) => errors.length < 5 && errors.push({ code: 'VALIDATION_FAILED', surfaceId, path, message });

    // Ids the model gave, so a made one never takes them.
    const given = (value: unknown): void => {
        if (Array.isArray(value)) return value.forEach(given);
        if (value === null || typeof value !== 'object') return;
        const record = value as NestedComponent;
        if (typeof record.component === 'string' && typeof record.id === 'string') taken.add(record.id);
        for (const key of ['child', 'children', 'tabs']) if (key in record) given(record[key]);
        if (Array.isArray(record.tabs)) for (const tab of record.tabs as { child?: unknown }[]) given(tab?.child);
    };
    items.forEach(given);

    const makeId = (type: string): string => {
        const base = stem(type);
        let n = counters.get(base) ?? 0;
        let id: string;
        do id = `${base}_${++n}`;
        while (taken.has(id));
        counters.set(base, n);
        taken.add(id);
        return id;
    };

    /** Adds a component (and its inline children) to the list; returns its id, or null when it isn't a component. */
    const add = (value: unknown, path: string, forcedId?: string): string | null => {
        if (typeof value === 'string') return value;
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
            error(path, 'A component must be an object like {"component": "Text", "text": "…"}.');
            return null;
        }
        const record = { ...(value as NestedComponent) };
        const type = typeof record.component === 'string' ? record.component : '';
        if (!type) {
            error(`${path}/component`, 'A component needs its type, like "component": "TextField".');
            return null;
        }
        const id = forcedId ?? (typeof record.id === 'string' && record.id ? record.id : makeId(type));
        record.id = id;
        // Its place in the list first, so a parent comes before its children.
        const index = out.length;
        out.push(record as A2uiComponent);
        if (record.child !== undefined) record.child = add(record.child, `${path}/child`) ?? '';
        if (Array.isArray(record.children)) record.children = (record.children as unknown[]).map((child, i) => add(child, `${path}/children/${i}`)).filter((child): child is string => child !== null);
        if (Array.isArray(record.tabs))
            record.tabs = (record.tabs as unknown[]).map((tab, i) => {
                if (tab === null || typeof tab !== 'object') return tab;
                const entry = { ...(tab as Record<string, unknown>) };
                if (entry.child !== undefined) entry.child = add(entry.child, `${path}/tabs/${i}/child`) ?? '';
                return entry;
            });
        out[index] = record as A2uiComponent;
        return id;
    };

    const objects = items.filter((item) => item !== null && typeof item === 'object' && !Array.isArray(item)) as NestedComponent[];
    if (objects.some((item) => item.id === 'root')) {
        // Already a flat list (perhaps with some children inline): kept as it is, in order.
        items.forEach((item, i) => add(item, `/components/${i}`));
        return { components: out, errors };
    }
    // The components referred to by id from another: not the top's, so not wrapped.
    const referred = new Set<string>();
    const collect = (value: unknown): void => {
        if (typeof value === 'string') return void referred.add(value);
        if (Array.isArray(value)) return value.forEach(collect);
        if (value === null || typeof value !== 'object') return;
        const record = value as NestedComponent;
        if (record.child !== undefined) collect(record.child);
        if (Array.isArray(record.children)) collect(record.children);
        else if (record.children && typeof record.children === 'object') referred.add(String((record.children as { componentId?: unknown }).componentId));
        if (Array.isArray(record.tabs)) for (const tab of record.tabs as { child?: unknown }[]) collect(tab?.child);
    };
    for (const item of objects) {
        if (item.child !== undefined) collect(item.child);
        if (item.children !== undefined) collect(item.children);
        if (Array.isArray(item.tabs)) collect(item.tabs);
    }
    const top = items
        .map((item, i) => ({ item, i }))
        .filter(({ item }) => !(item && typeof item === 'object' && typeof (item as NestedComponent).id === 'string' && referred.has((item as NestedComponent).id as string)));
    if (top.length === 1 && (top[0]!.item as NestedComponent | null)?.id === undefined) {
        add(top[0]!.item, `/components/${top[0]!.i}`, 'root');
    } else {
        const root: A2uiComponent = { id: 'root', component: 'Column', children: [] };
        taken.add('root');
        out.push(root);
        root.children = top.map(({ item, i }) => add(item, `/components/${i}`)).filter((id): id is string => id !== null);
    }
    // The rest (referred to by id from another top-level component).
    items.forEach((item, i) => {
        if (top.some((entry) => entry.i === i)) return;
        add(item, `/components/${i}`);
    });
    return { components: out, errors };
}
