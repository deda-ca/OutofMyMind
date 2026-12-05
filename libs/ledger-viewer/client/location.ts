/**
 * Where the viewer is (docs/ledger-viewer.md, The client part): a plain object, given as a `v-model`, that a host keeps
 * in its router's query (or `LedgerViewer` in the URL's hash), so back, forward, a reload and a pasted link all work.
 */
import type { RecordFilter } from '../api/index.ts';

export type ViewerView = 'overview' | 'records' | 'changes' | 'schema' | 'health';

export interface ChangesFilter {
    collection?: string;
    /** A record's changes, with `collection`. */
    id?: number;
    /** The host's meta filters: `{ by: 'owner' }`. */
    meta?: Record<string, string>;
    /** Local dates, `2026-12-04`. */
    since?: string;
    until?: string;
}

export interface ViewerLocation {
    view: ViewerView;
    /** The collection chosen (Records and Schema). */
    collection?: string;
    filter?: RecordFilter;
    order?: 'asc' | 'desc';
    sort?: string;
    /** The record open. */
    id?: number;
    /** The change open (Changes). */
    change?: number;
    changes?: ChangesFilter;
}

export const HOME: ViewerLocation = { view: 'overview' };

const VIEWS: ViewerView[] = ['overview', 'records', 'changes', 'schema', 'health'];

const positive = (text: string | undefined): number | undefined => {
    if (text === undefined || !/^\d{1,16}$/.test(text)) return undefined;
    const value = Number(text);
    return value > 0 && Number.isSafeInteger(value) ? value : undefined;
};

/** A location as flat query values (only what is set). */
export function toQuery(location: ViewerLocation): Record<string, string> {
    const out: Record<string, string> = { view: location.view };
    if (location.collection) out.c = location.collection;
    const filter = location.filter;
    if (filter && filter.kind !== 'none') {
        out.f = filter.kind;
        if (filter.kind === 'id') out.fv = String(filter.id);
        if (filter.kind === 'parent') out.fv = String(filter.parent);
        if (filter.kind === 'field') {
            out.ff = filter.field;
            out.fv = filter.value;
        }
        if (filter.kind === 'contains') out.fv = filter.text;
    }
    if (location.order) out.order = location.order;
    if (location.sort) out.sort = location.sort;
    if (location.id !== undefined) out.id = String(location.id);
    if (location.change !== undefined) out.change = String(location.change);
    const changes = location.changes;
    if (changes?.collection) out.cc = changes.collection;
    if (changes?.id !== undefined) out.cid = String(changes.id);
    if (changes?.since) out.since = changes.since;
    if (changes?.until) out.until = changes.until;
    for (const [field, value] of Object.entries(changes?.meta ?? {})) if (value) out[`m.${field}`] = value;
    return out;
}

/** A location from query values; anything unknown or malformed is left out. */
export function fromQuery(query: Record<string, string | undefined>): ViewerLocation {
    const view = VIEWS.includes(query.view as ViewerView) ? (query.view as ViewerView) : query.c ? 'records' : 'overview';
    const location: ViewerLocation = { view };
    if (query.c) location.collection = query.c;
    let filter: RecordFilter | undefined;
    const value = query.fv;
    if (query.f === 'id' && positive(value)) filter = { kind: 'id', id: positive(value)! };
    if (query.f === 'parent' && positive(value)) filter = { kind: 'parent', parent: positive(value)! };
    if (query.f === 'deleted') filter = { kind: 'deleted' };
    if (query.f === 'field' && query.ff) filter = { kind: 'field', field: query.ff, value: value ?? '' };
    if (query.f === 'contains' && value) filter = { kind: 'contains', text: value };
    if (filter) location.filter = filter;
    if (query.order === 'asc' || query.order === 'desc') location.order = query.order;
    if (query.sort) location.sort = query.sort;
    if (positive(query.id)) location.id = positive(query.id);
    if (positive(query.change)) location.change = positive(query.change);
    const changes: ChangesFilter = {};
    if (query.cc) changes.collection = query.cc;
    if (positive(query.cid)) changes.id = positive(query.cid);
    if (query.since) changes.since = query.since;
    if (query.until) changes.until = query.until;
    for (const [key, item] of Object.entries(query)) {
        if (key.startsWith('m.') && item) changes.meta = { ...changes.meta, [key.slice(2)]: item };
    }
    if (Object.keys(changes).length) location.changes = changes;
    return location;
}

/** A location in a URL's hash, and back. */
export function toHash(location: ViewerLocation): string {
    return `#${new URLSearchParams(toQuery(location)).toString()}`;
}

export function fromHash(hash: string): ViewerLocation {
    return fromQuery(Object.fromEntries(new URLSearchParams(hash.replace(/^#/, ''))));
}
