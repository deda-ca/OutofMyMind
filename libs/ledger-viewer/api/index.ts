/**
 * The ledger viewer's API (docs/ledger-viewer.md, The routes): the paths both halves use, and the wire types, as plain
 * interfaces. It imports nothing: the server answers with these, the client reads them.
 *
 * A value in an answer is **display JSON**: typed JSON (`{ "$date": … }`, `{ "$bigint": … }`, `$map`, `$set`, `$regex`,
 * `$number`, `$undefined`, `$literal`) with the viewer's own tags for what it changed on the way out: `$masked` (a value
 * hidden by the mask: its type, and a string's length), `$cut` (a string cut, with how much more there was), and
 * `$bytes` with its `size` (only the first bytes are sent).
 */

export { httpSource, type ViewerRequest, type ViewerSource } from './source.ts';

/** The routes, relative to where the host mounts them. All GET. */
export const ROUTES = {
    collections: '/collections',
    schema: '/collections/:name/schema',
    records: '/collections/:name/records',
    record: '/collections/:name/records/:id',
    version: '/collections/:name/records/:id/versions/:v',
    changes: '/changes',
    change: '/changes/:id',
    health: '/health'
} as const;

export type RouteName = keyof typeof ROUTES;

/** A route's path with its parameters filled in, each encoded. */
export function routePath(route: RouteName, params: Record<string, string | number> = {}): string {
    return ROUTES[route].replace(/:(\w+)/g, (_match, name: string) => {
        if (params[name] === undefined) throw new Error(`${route}: ${name} is missing`);
        return encodeURIComponent(String(params[name]));
    });
}

/** The route a path is, with its parameters decoded; `null` for none. */
export function matchRoute(path: string): { route: RouteName; params: Record<string, string> } | null {
    const parts = path.replace(/\/+$/, '').split('/');
    for (const [route, template] of Object.entries(ROUTES) as [RouteName, string][]) {
        const want = template.split('/');
        if (want.length !== parts.length) continue;
        const params: Record<string, string> = {};
        let ok = true;
        for (let k = 0; k < want.length && ok; k++) {
            if (want[k].startsWith(':')) {
                try {
                    params[want[k].slice(1)] = decodeURIComponent(parts[k]);
                } catch {
                    ok = false;
                }
                ok &&= parts[k] !== '';
            } else ok = want[k] === parts[k];
        }
        if (ok) return { route, params };
    }
    return null;
}

/** What the handler answers for a request it refuses: a code, never a sentence. */
export type ViewerErrorCode = 'not-found' | 'bad-request' | 'busy' | 'too-large' | 'masked';

export const ERROR_STATUS: Record<ViewerErrorCode, number> = { 'not-found': 404, 'bad-request': 400, busy: 409, 'too-large': 413, masked: 403 };

/** A value as the viewer sends it: display JSON (above). */
export type Shown = unknown;

/** The host's change meta, its masked fields masked. */
export type ShownMeta = Record<string, Shown>;

// ─── /collections ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CollectionRow {
    n: number;
    name: string;
    /** `system`: collections 0 and 1. */
    kind: 'code' | 'file' | 'none' | 'system';
    /** Old versions: all kept, none, or those replaced within the days. */
    history: 'forever' | 'none' | { days: number };
    load: 'start' | 'demand';
    parent: { field: string; collection: string } | null;
    /** The schema's version. */
    version: number;
    documents: number;
    deleted: number;
    versions: number;
    currentBytes: number;
    historyBytes: number;
    /** The collections whose parent is this one. */
    children: string[];
    masked: boolean;
}

export interface CollectionsView {
    collections: CollectionRow[];
    /** The file's size, and how much of it is still wanted. */
    file: { size: number; wanted: number };
    /** What the host allows and shows. */
    options: ViewerOptions;
}

export interface ViewerOptions {
    /** Previews may be turned on (`limits.previews`). */
    previews: boolean;
    /** The meta's fields worth a column, and those to filter by. */
    meta: { columns: string[]; filters: string[] };
    page: number;
    maxPage: number;
    /** Check can run (the host gave the file). */
    check: boolean;
}

// ─── /collections/:name/records ───────────────────────────────────────────────────────────────────────────────────────

/** One filter at a time (v1). */
export type RecordFilter =
    { kind: 'none' } | { kind: 'id'; id: number } | { kind: 'parent'; parent: number } | { kind: 'deleted' } | { kind: 'field'; field: string; value: string } | { kind: 'contains'; text: string };

export interface RecordsQuery {
    filter?: RecordFilter;
    /** Continue after this id (in the page's order), or go back before it. */
    after?: number;
    before?: number;
    limit?: number;
    order?: 'asc' | 'desc';
    /** A top-level field to sort by (a collection held in memory only). */
    sort?: string;
    previews?: boolean;
}

/** A record's header, from the index: no body read. */
export interface RecordRow {
    id: number;
    v: number;
    /** When it last changed (ISO). */
    at: string | null;
    change: number;
    bytes: number;
    deleted: boolean;
    parent: number | null;
    /** With previews on: one line of its body, cut. */
    preview?: string;
}

export interface RecordsPage {
    rows: RecordRow[];
    /** The cursors: the id to go on after, or back before; `null` at the end. */
    next: number | null;
    prev: number | null;
    /** Records in the collection now (current, or deleted with that filter). */
    total: number;
    /** A scan (a field or text filter): how many bodies it read, and whether it stopped before the end. */
    scanned?: number;
    more?: boolean;
    /** The sort and order used. */
    sort: string | null;
    order: 'asc' | 'desc';
}

// ─── /collections/:name/records/:id ───────────────────────────────────────────────────────────────────────────────────

export interface VersionRow {
    v: number;
    deleted: boolean;
    change: number;
    at: string | null;
    bytes: number;
    schemaVersion: number;
    /** The change's meta, for the newest versions. */
    meta?: ShownMeta;
    /** The change it wrote undid this one. */
    undoes?: number;
}

export interface RecordView {
    collection: string;
    id: number;
    /** Purged: only the purge is left. */
    purged?: { change: number; at: string | null; meta?: ShownMeta };
    /** As the app reads it today; `null` when its last version is a delete. */
    value: Shown | null;
    /** Over the size limit, and cut. */
    cut: boolean;
    masked: boolean;
    header: { v: number; schemaVersion: number; currentSchema: number; parent: number | null; bytes: number; offset: number; change: number; at: string | null; type: 'json' | 'bytes' } | null;
    /** Every version, from the index, oldest first. */
    versions: VersionRow[];
    /** The collection keeps no history: only the current version is kept. */
    keepsHistory: boolean;
    parent: { collection: string; id: number } | null;
    children: { collection: string; field: string; count: number }[];
}

export interface VersionView {
    collection: string;
    id: number;
    v: number;
    /** `null`: a delete. */
    value: Shown | null;
    cut: boolean;
    change: number;
    at: string | null;
    meta?: ShownMeta;
}

// ─── /changes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ChangesQuery {
    before?: number;
    limit?: number;
    collection?: string;
    id?: number;
    since?: string;
    until?: string;
    purges?: boolean;
    /** The host's meta filters: `{ by: 'owner' }`. */
    meta?: Record<string, string>;
}

export interface ChangeRow {
    id: number;
    at: string | null;
    meta?: ShownMeta;
    /** How many records it wrote, and in which collections. */
    records: number;
    collections: string[];
    undoes?: number;
    purge: boolean;
    /** It wrote a collection's record (collection 0). */
    system: boolean;
}

export interface ChangesPage {
    rows: ChangeRow[];
    next: number | null;
}

export interface ChangeRecordRow {
    collection: string;
    id: number;
    v: number;
    /** `null`: there was none (an insert) or it was deleted; `undefined` (left out): not kept. */
    before?: Shown | null;
    after: Shown | null;
    masked: boolean;
    /** Masked fields whose values differ (never the values). */
    maskedChanged: string[];
}

export interface ChangeView {
    change: ChangeRow;
    records: ChangeRecordRow[];
    /** The index to go on from in the change's records; `null` at the end. */
    next: number | null;
    purged?: { collection: string; id: number }[];
}

// ─── /collections/:name/schema ────────────────────────────────────────────────────────────────────────────────────────

export interface SchemaVersionRow {
    v: number;
    change: number;
    at: string | null;
    meta?: ShownMeta;
    /** The collection's record as this version left it; `null`: dropped. */
    record: Shown | null;
    /** What changed from the version before: `schema`, `history`, `load`, `parent`, `name`, `version`, `migrations`. */
    changed: string[];
}

export interface SchemaView {
    collection: string;
    n: number;
    kind: string;
    version: number;
    schema: Shown;
    history: SchemaVersionRow[];
}

// ─── /health ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CheckView {
    at: string;
    size: number;
    blocks: number;
    changes: number;
    damaged: { offset: number; reason: string }[];
    unfinished: number;
    orphans: number;
    invalid: { collection: string; id: number; v: number; reason: string }[];
    collections: { n: number; name: string; documents: number; deleted: number; versions: number; currentBytes: number; historyBytes: number }[];
}

export interface HealthView {
    size: number;
    wanted: number;
    purgePending: boolean;
    damage: { offset: number; reason: string }[];
    collections: { n: number; name: string; documents: number; deleted: number; versions: number; currentBytes: number; historyBytes: number }[];
    /** The last Check's report, kept until the next; `null` when none ran. */
    check: CheckView | null;
    checking: boolean;
}
