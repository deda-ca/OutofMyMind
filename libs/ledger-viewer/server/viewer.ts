/**
 * The viewer's queries (docs/ledger-viewer.md, The server part): one method per thing shown, each answering plain,
 * JSON-safe objects (the wire types in `api/`). It holds a `LedgerReader`, so it can't write; it never calls the access
 * signal; it keeps nothing but Check's last report. Every value leaves masked and cut to size.
 */
import { check, type ChangeInfo, type CollectionInfo, type LedgerReader, type Meta } from '@jarvis/ledger-db';

import type {
    ChangeRecordRow,
    ChangeRow,
    ChangesPage,
    ChangesQuery,
    ChangeView,
    CheckView,
    CollectionRow,
    CollectionsView,
    HealthView,
    RecordFilter,
    RecordsPage,
    RecordsQuery,
    RecordView,
    SchemaView,
    Shown,
    ShownMeta,
    VersionRow,
    VersionView,
    ViewerErrorCode
} from '../api/index.ts';
import type { ViewerSource } from '../api/source.ts';
import { defaultMask, type Mask } from './mask.ts';
import { pageRecords } from './scan.ts';
import { cutWhole, maskedChanges, show, type ShowOptions } from './values.ts';

const SYSTEM_COLLECTION = 'system.collection';
const SYSTEM_CHANGE = 'system.change';

/** A refusal the handler answers with its code (docs/ledger-viewer.md, The server part): never a sentence. */
export class ViewerError extends Error {
    readonly code: ViewerErrorCode;

    constructor(code: ViewerErrorCode, message: string = code) {
        super(message);
        this.name = 'ViewerError';
        this.code = code;
    }
}

/** The defaults of Performance; a host lowers them. */
export interface ViewerLimits {
    /** Rows a page by default, and at most. */
    page: number;
    maxPage: number;
    /** A scan's budget a request. */
    scanBodies: number;
    scanMs: number;
    /** A value's JSON over this many characters is cut whole. */
    valueChars: number;
    /** Strings in a record or a version over this are cut. */
    recordString: number;
    /** A row's preview. */
    previewChars: number;
    /** Bytes sent of a value of bytes. */
    bytes: number;
    /** Previews may be turned on. */
    previews: boolean;
    /** A record's newest versions that are given their change's meta. */
    versionsMeta: number;
    /** A change's records a page. */
    changeRecords: number;
}

export const DEFAULT_LIMITS: ViewerLimits = {
    page: 50,
    maxPage: 200,
    scanBodies: 5000,
    scanMs: 1000,
    valueChars: 1_000_000,
    recordString: 10_000,
    previewChars: 200,
    bytes: 256,
    previews: true,
    versionsMeta: 200,
    changeRecords: 50
};

export interface ViewerLog {
    info?(message: string, data?: object): void;
    warn?(message: string, data?: object): void;
    error?(message: string, data?: object): void;
}

export interface CreateViewerOptions {
    /** The database, as a reader: a write through it doesn't compile. */
    db: LedgerReader;
    /** The file's path, for Check (read only, beside the open database). None: Check is off. */
    file?: string;
    /** The mask (`loadMask(path)`); none: the package's `mask.default.json`. */
    mask?: Mask;
    /** The change meta's fields worth a column, and those to filter by. */
    meta?: { columns?: string[]; filters?: string[] };
    limits?: Partial<ViewerLimits>;
    log?: ViewerLog;
    /** For the tests: the time now, in ms. */
    now?: () => number;
}

/** The queries: the same calls as the API client, so a project with no HTTP uses this as its `ViewerSource`. */
export type Viewer = ViewerSource;

const iso = (date: Date | null | undefined): string | null => date?.toISOString() ?? null;

export function createViewer(options: CreateViewerOptions): Viewer {
    const db = options.db;
    const mask = options.mask ?? defaultMask();
    const limits: ViewerLimits = { ...DEFAULT_LIMITS, ...options.limits };
    const metaColumns = options.meta?.columns ?? [];
    const metaFilters = options.meta?.filters ?? [];
    const now = options.now ?? (() => Date.now());
    const log = options.log ?? {};
    let lastCheck: CheckView | null = null;
    let checking = false;

    const showing = (collection: string, maxString = limits.recordString): ShowOptions => ({ mask, whole: mask.collection(collection), maxString, maxBytes: limits.bytes });
    const showMeta = (meta: Meta | undefined): ShownMeta | undefined => (meta === undefined ? undefined : (show(meta, showing('')) as ShownMeta));
    const showValue = (collection: string, value: unknown): { value: Shown; cut: boolean } => cutWhole(show(value, showing(collection)), limits.valueChars);

    /** A collection that holds records (not 0 or 1), or `not-found`. */
    const collectionOf = (name: string): CollectionInfo => {
        const info = db.listCollections().find((item) => item.name === name);
        if (!info) throw new ViewerError('not-found', `There is no collection ${name}`);
        return info;
    };

    const pageSize = (limit: number | undefined, max = limits.maxPage): number => {
        if (limit === undefined) return Math.min(limits.page, max);
        if (limit > max) throw new ViewerError('too-large', `At most ${max} a page`);
        return limit;
    };

    const changeRow = (info: ChangeInfo): ChangeRow => {
        const row: ChangeRow = {
            id: info.id,
            at: iso(info.at),
            records: info.records.length,
            collections: [...new Set([...info.records.map((r) => r.collection), ...(info.purged ?? []).map((p) => p.collection)])],
            purge: !!info.purged?.length,
            system: info.records.some((r) => r.collection === SYSTEM_COLLECTION)
        };
        const meta = showMeta(info.meta);
        if (meta !== undefined) row.meta = meta;
        if (info.undoes !== undefined) row.undoes = info.undoes;
        return row;
    };

    /** A record's purge: the change that forgot it, if it was purged. */
    const purgeOf = async (collection: string, id: number): Promise<ChangeInfo | undefined> => {
        for (const change of await db.listChanges({ purges: true })) if (change.purged?.some((p) => p.collection === collection && p.id === id)) return change;
        return undefined;
    };

    /** A record's value at a version: `null` for a delete, `undefined` when not kept. For collection 0, the collection's record. */
    const valueAtVersion = async (collection: string, id: number, v: number): Promise<unknown> => {
        if (v < 1) return null;
        if (collection === SYSTEM_COLLECTION) {
            const name = db.listCollections().find((info) => info.n === id)?.name;
            if (!name) return undefined;
            const found = (await db.collectionHistory(name)).find((item) => item.v === v);
            return found ? found.record : undefined;
        }
        return db.collection(collection).version(id, v);
    };

    const recordFilter = (info: CollectionInfo, filter: RecordFilter): void => {
        if (filter.kind === 'field') {
            if (mask.collection(info.name) || filter.field.split('.').some((part) => mask.field(part))) throw new ViewerError('masked', `${filter.field} is masked`);
        }
        if (filter.kind === 'contains' && mask.collection(info.name)) throw new ViewerError('masked', `${info.name} is masked`);
    };

    return {
        async collections(): Promise<CollectionsView> {
            const infos = db.listCollections();
            const stats = db.stats({ collections: true });
            const byNumber = new Map((stats.collections ?? []).map((item) => [item.n, item]));
            const counts = (n: number) => byNumber.get(n) ?? { documents: 0, deleted: 0, versions: 0, currentBytes: 0, historyBytes: 0 };
            const system = (n: number, name: string): CollectionRow => {
                const { documents, deleted, versions, currentBytes, historyBytes } = counts(n);
                return { n, name, kind: 'system', history: 'forever', load: 'start', parent: null, version: 0, documents, deleted, versions, currentBytes, historyBytes, children: [], masked: false };
            };
            const rows: CollectionRow[] = [system(0, SYSTEM_COLLECTION), system(1, SYSTEM_CHANGE)];
            for (const info of infos) {
                const { deleted, versions, currentBytes, historyBytes } = counts(info.n);
                rows.push({
                    n: info.n,
                    name: info.name,
                    kind: info.kind,
                    history: info.history,
                    load: info.load,
                    parent: info.parent,
                    version: info.version,
                    documents: info.documents,
                    deleted,
                    versions,
                    currentBytes,
                    historyBytes,
                    children: infos.filter((child) => child.parent?.collection === info.name).map((child) => child.name),
                    masked: mask.collection(info.name)
                });
            }
            return {
                collections: rows,
                file: { size: stats.size, wanted: stats.wanted },
                options: { previews: limits.previews, meta: { columns: metaColumns, filters: metaFilters }, page: limits.page, maxPage: limits.maxPage, check: options.file !== undefined }
            };
        },

        async schema(name): Promise<SchemaView> {
            const info = collectionOf(name);
            const plain: ShowOptions = {
                mask: { file: { collections: [], fields: [] }, collection: () => false, field: () => false },
                whole: false,
                maxString: limits.recordString,
                maxBytes: limits.bytes
            };
            const history = await db.collectionHistory(name);
            const rows = [];
            let before: Record<string, unknown> | null = null;
            for (const item of history) {
                const record = item.record as unknown as Record<string, unknown> | null;
                const changed = ['name', 'kind', 'history', 'load', 'parent', 'version', 'schema', 'migrations'].filter(
                    (key) => JSON.stringify(record?.[key] ?? null) !== JSON.stringify(before?.[key] ?? null)
                );
                const change = item.change ? await db.getChange(item.change) : undefined;
                const meta = showMeta(change?.meta);
                rows.push({ v: item.v, change: item.change, at: iso(item.at), ...(meta === undefined ? {} : { meta }), record: record === null ? null : show(record, plain), changed });
                before = record;
            }
            return { collection: name, n: info.n, kind: info.kind, version: info.version, schema: show(info.schema, plain), history: rows };
        },

        async records(name, query: RecordsQuery = {}): Promise<RecordsPage> {
            const info = collectionOf(name);
            const filter = query.filter ?? { kind: 'none' };
            recordFilter(info, filter);
            if (query.sort && info.load !== 'start') throw new ViewerError('bad-request', `${name} is read on demand: it sorts by _id only`);
            const stats = db.stats({ collections: true }).collections?.find((item) => item.n === info.n);
            return pageRecords({
                info,
                handle: db.collection(name),
                query: { ...query, filter, limit: pageSize(query.limit), order: query.order ?? 'desc', previews: !!query.previews && limits.previews },
                counts: { documents: info.documents, deleted: stats?.deleted ?? 0 },
                show: showing(name),
                limits,
                now
            });
        },

        async record(name, id): Promise<RecordView> {
            const info = collectionOf(name);
            const handle = db.collection(name);
            const entries = await handle.versions(id);
            const masked = mask.collection(name);
            const keepsHistory = info.history === 'forever';
            if (!entries.length) {
                const purge = await purgeOf(name, id);
                if (!purge) throw new ViewerError('not-found', `There is no ${name} ${id}`);
                const meta = showMeta(purge.meta);
                return {
                    collection: name,
                    id,
                    purged: { change: purge.id, at: iso(purge.at), ...(meta === undefined ? {} : { meta }) },
                    value: null,
                    cut: false,
                    masked,
                    header: null,
                    versions: [],
                    keepsHistory,
                    parent: null,
                    children: []
                };
            }
            const last = entries.at(-1)!;
            const raw = last.deleted ? null : await handle.get(id);
            const shown = raw === null || raw === undefined ? { value: null, cut: false } : showValue(name, raw);
            const versions: VersionRow[] = [];
            for (const [k, entry] of entries.entries()) {
                const row: VersionRow = { v: entry.v, deleted: entry.deleted, change: entry.change, at: iso(entry.at), bytes: entry.bytes, schemaVersion: entry.schemaVersion };
                if (entry.change && k >= entries.length - limits.versionsMeta) {
                    const change = await db.getChange(entry.change);
                    const meta = showMeta(change?.meta);
                    if (meta !== undefined) row.meta = meta;
                    if (change?.undoes !== undefined) row.undoes = change.undoes;
                }
                versions.push(row);
            }
            const parentId = [...entries].reverse().find((entry) => entry.parent !== null)?.parent ?? null;
            const children = [];
            for (const child of db.listCollections()) {
                if (child.parent?.collection !== name) continue;
                children.push({ collection: child.name, field: child.parent.field, count: (await db.collection(child.name).childIds(id)).length });
            }
            return {
                collection: name,
                id,
                value: shown.value,
                cut: shown.cut,
                masked,
                header: {
                    v: last.v,
                    schemaVersion: last.schemaVersion,
                    currentSchema: info.version,
                    parent: last.parent,
                    bytes: last.bytes,
                    offset: last.offset,
                    change: last.change,
                    at: iso(last.at),
                    type: last.type
                },
                versions,
                keepsHistory,
                parent: info.parent && parentId !== null ? { collection: info.parent.collection, id: parentId } : null,
                children
            };
        },

        async version(name, id, v): Promise<VersionView> {
            collectionOf(name);
            const handle = db.collection(name);
            const entry = (await handle.versions(id)).find((item) => item.v === v);
            const value = entry ? await handle.version(id, v) : undefined;
            if (!entry || value === undefined) throw new ViewerError('not-found', `${name} ${id} has no version ${v}`);
            const shown = value === null ? { value: null, cut: false } : showValue(name, value);
            const change = entry.change ? await db.getChange(entry.change) : undefined;
            const meta = showMeta(change?.meta);
            return { collection: name, id, v, value: shown.value, cut: shown.cut, change: entry.change, at: iso(entry.at), ...(meta === undefined ? {} : { meta }) };
        },

        async changes(query: ChangesQuery = {}): Promise<ChangesPage> {
            const limit = pageSize(query.limit);
            const wanted = Object.entries(query.meta ?? {});
            for (const [field] of wanted) if (!metaFilters.includes(field)) throw new ViewerError('bad-request', `The changes can't be filtered by meta.${field}`);
            const since = query.since === undefined ? undefined : new Date(query.since);
            const until = query.until === undefined ? undefined : new Date(query.until);
            for (const date of [since, until]) if (date && Number.isNaN(date.getTime())) throw new ViewerError('bad-request', 'Not a time');
            if (query.collection !== undefined && query.collection !== SYSTEM_COLLECTION) collectionOf(query.collection);
            const found = await db.listChanges({
                before: query.before,
                limit: limit + 1,
                since,
                until,
                collection: query.collection,
                id: query.id,
                purges: query.purges,
                test: wanted.length ? (meta) => wanted.every(([field, value]) => meta !== undefined && String(meta[field]) === value) : undefined
            });
            const rows = found.slice(0, limit).map(changeRow);
            return { rows, next: found.length > limit ? (rows.at(-1)?.id ?? null) : null };
        },

        async change(id, page = {}): Promise<ChangeView> {
            const info = await db.getChange(id);
            if (!info) throw new ViewerError('not-found', `There is no change ${id}`);
            const limit = pageSize(page.limit, limits.changeRecords);
            const from = page.after ?? 0;
            const records: ChangeRecordRow[] = [];
            for (const record of info.records.slice(from, from + limit)) {
                const options = record.collection === SYSTEM_COLLECTION ? { ...showing(record.collection), whole: false, mask: { ...mask, field: () => false } } : showing(record.collection);
                const after = await valueAtVersion(record.collection, record.id, record.v);
                const before = record.v > 1 ? await valueAtVersion(record.collection, record.id, record.v - 1) : null;
                const row: ChangeRecordRow = {
                    collection: record.collection,
                    id: record.id,
                    v: record.v,
                    after: after === null || after === undefined ? null : cutWhole(show(after, options), limits.valueChars).value,
                    masked: options.whole,
                    maskedChanged: maskedChanges(before, after, options)
                };
                if (before !== undefined) row.before = before === null ? null : cutWhole(show(before, options), limits.valueChars).value;
                records.push(row);
            }
            const next = from + limit < info.records.length ? from + limit : null;
            return { change: changeRow(info), records, next, ...(info.purged ? { purged: info.purged } : {}) };
        },

        async health(runCheck = false): Promise<HealthView> {
            if (runCheck) {
                if (options.file === undefined) throw new ViewerError('bad-request', 'Check needs the file');
                if (checking) throw new ViewerError('busy', 'A check is running');
                checking = true;
                const started = now();
                try {
                    const report = await check(options.file);
                    lastCheck = { at: new Date().toISOString(), ...report };
                    log.info?.('Ledger viewer: the file was checked', { ms: now() - started, damaged: report.damaged.length, invalid: report.invalid.length });
                } finally {
                    checking = false;
                }
            }
            const stats = db.stats({ collections: true });
            return { size: stats.size, wanted: stats.wanted, purgePending: stats.purgePending, damage: db.damage(), collections: stats.collections ?? [], check: lastCheck, checking };
        }
    };
}
