/**
 * The viewer's API client (docs/ledger-viewer.md, The client part): one method per route. `httpSource(request)` makes
 * one over the host's own request function, so the host decides how a request travels (its base URL, its token, its
 * errors). A project with no HTTP implements `ViewerSource` over `createViewer` directly.
 */
import {
    routePath,
    type ChangesPage,
    type ChangesQuery,
    type ChangeView,
    type CollectionsView,
    type HealthView,
    type RecordFilter,
    type RecordsPage,
    type RecordsQuery,
    type RecordView,
    type SchemaView,
    type VersionView
} from './index.ts';

export interface ViewerSource {
    collections(): Promise<CollectionsView>;
    schema(collection: string): Promise<SchemaView>;
    records(collection: string, query?: RecordsQuery): Promise<RecordsPage>;
    record(collection: string, id: number): Promise<RecordView>;
    version(collection: string, id: number, v: number): Promise<VersionView>;
    changes(query?: ChangesQuery): Promise<ChangesPage>;
    change(id: number, page?: { after?: number; limit?: number }): Promise<ChangeView>;
    health(check?: boolean): Promise<HealthView>;
}

/** A GET of a path relative to the mount, with its query string's values: the host's. Throws on an error answer. */
export type ViewerRequest = (path: string, query: Record<string, string>) => Promise<unknown>;

/** A query's values as strings, the ones not given left out. */
function compact(query: Record<string, string | number | boolean | undefined>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === false) continue;
        out[key] = value === true ? '1' : String(value);
    }
    return out;
}

/** A records filter as query values. */
export function filterQuery(filter: RecordFilter | undefined): Record<string, string | number | boolean | undefined> {
    switch (filter?.kind) {
        case 'id':
            return { id: filter.id };
        case 'parent':
            return { parent: filter.parent };
        case 'deleted':
            return { deleted: true };
        case 'field':
            return { field: filter.field, value: filter.value };
        case 'contains':
            return { contains: filter.text };
        default:
            return {};
    }
}

export function httpSource(request: ViewerRequest): ViewerSource {
    const get = <T>(path: string, query: Record<string, string | number | boolean | undefined> = {}) => request(path, compact(query)) as Promise<T>;
    return {
        collections: () => get<CollectionsView>(routePath('collections')),
        schema: (collection) => get<SchemaView>(routePath('schema', { name: collection })),
        records: (collection, query = {}) =>
            get<RecordsPage>(routePath('records', { name: collection }), {
                after: query.after,
                before: query.before,
                limit: query.limit,
                order: query.order,
                sort: query.sort,
                previews: query.previews,
                ...filterQuery(query.filter)
            }),
        record: (collection, id) => get<RecordView>(routePath('record', { name: collection, id })),
        version: (collection, id, v) => get<VersionView>(routePath('version', { name: collection, id, v })),
        changes: (query = {}) =>
            get<ChangesPage>(routePath('changes'), {
                before: query.before,
                limit: query.limit,
                collection: query.collection,
                id: query.id,
                since: query.since,
                until: query.until,
                purges: query.purges,
                ...Object.fromEntries(Object.entries(query.meta ?? {}).map(([field, value]) => [`meta.${field}`, value]))
            }),
        change: (id, page = {}) => get<ChangeView>(routePath('change', { id }), { after: page.after, limit: page.limit }),
        health: (check = false) => get<HealthView>(routePath('health'), { check })
    };
}
