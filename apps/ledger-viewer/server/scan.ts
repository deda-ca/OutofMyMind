/**
 * A collection's records a page at a time (docs/ledger-viewer.md, Records and Performance): by the index when it can
 * (by id, a parent, the deleted), in memory for a collection held there, and by a scan with a budget for a field or text
 * filter on a collection read on demand. Pages go by cursor, never by skip.
 */
import type { CollectionInfo, CollectionReader, VersionEntry } from '@jarvis/ledger-db';

import type { RecordFilter, RecordRow, RecordsPage, RecordsQuery, Shown } from '../api/index.ts';
import { equalsTyped, preview, searchText, show, valueAt, type ShowOptions } from './values.ts';

export interface ScanLimits {
    /** Bodies a scan reads in one request, at most. */
    scanBodies: number;
    /** Milliseconds a scan runs in one request, at most. */
    scanMs: number;
    previewChars: number;
}

export interface PageInput {
    info: CollectionInfo;
    handle: CollectionReader;
    query: RecordsQuery & { filter: RecordFilter; limit: number; order: 'asc' | 'desc'; previews: boolean };
    /** Current (or deleted) records now, for `total`. */
    counts: { documents: number; deleted: number };
    show: ShowOptions;
    limits: ScanLimits;
    now: () => number;
}

/** How many headers a scan asks the index for at once. */
const SCAN_BATCH = 500;

export function rowOf(entry: VersionEntry): RecordRow {
    return { id: entry.id, v: entry.v, at: entry.at?.toISOString() ?? null, change: entry.change, bytes: entry.bytes, deleted: entry.deleted, parent: entry.parent };
}

/** The test a value filter makes of a shown value; `null` for a filter the index answers. */
function valueTest(filter: RecordFilter): ((shown: Shown) => boolean) | null {
    if (filter.kind === 'field') return (shown) => equalsTyped(valueAt(shown, filter.field), filter.value);
    if (filter.kind === 'contains') {
        const text = filter.text.toLowerCase();
        return (shown) => searchText(shown).includes(text);
    }
    return null;
}

/** A body, shown; `undefined` when it can't be read. */
async function shownOf(handle: CollectionReader, id: number, options: ShowOptions): Promise<Shown | undefined> {
    const value = await handle.get(id);
    return value === undefined ? undefined : show(value, options);
}

async function withPreviews(input: PageInput, rows: RecordRow[], shown?: Map<number, Shown>): Promise<RecordRow[]> {
    if (!input.query.previews) return rows;
    for (const row of rows) {
        if (row.deleted) continue;
        const value = shown?.get(row.id) ?? (await shownOf(input.handle, row.id, input.show));
        if (value !== undefined) row.preview = preview(value, input.limits.previewChars);
    }
    return rows;
}

/** A sort key's order: missing, then numbers, then text, then anything else by its JSON. */
function compareShown(a: Shown | undefined, b: Shown | undefined): number {
    const rank = (value: unknown) => (value === undefined || value === null ? 0 : typeof value === 'number' ? 1 : typeof value === 'string' ? 2 : 3);
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 1) return (a as number) - (b as number);
    if (ra === 2) return (a as string).localeCompare(b as string);
    if (ra === 3) return JSON.stringify(a).localeCompare(JSON.stringify(b));
    return 0;
}

export async function pageRecords(input: PageInput): Promise<RecordsPage> {
    const { query, handle } = input;
    const { filter, limit } = query;
    const sign = query.order === 'asc' ? 1 : -1;
    const base = { sort: query.sort ?? null, order: query.order };
    const total = filter.kind === 'deleted' ? input.counts.deleted : filter.kind === 'parent' ? (await handle.childIds(filter.parent)).length : input.counts.documents;

    if (filter.kind === 'id') {
        const versions = await handle.versions(filter.id);
        const rows = versions.length ? [rowOf(versions.at(-1)!)] : [];
        return { ...base, rows: await withPreviews(input, rows), next: null, prev: null, total };
    }

    const test = valueTest(filter);
    const inMemory = input.info.load === 'start';
    if (query.sort || (test && inMemory)) return inMemoryPage(input, test, total, base);
    if (test) return scanPage(input, test, total, base);

    // By the index: one more than a page, to know if there is a next.
    const deleted = filter.kind === 'deleted';
    const parent = filter.kind === 'parent' ? filter.parent : undefined;
    const back = query.before !== undefined;
    let entries: VersionEntry[];
    if (back) {
        // Going back: the other way from the cursor, then turned round.
        const from = query.before!;
        entries = await handle.entries({ ...(sign === 1 ? { before: from } : { after: from }), order: sign === 1 ? -1 : 1, limit: limit + 1, deleted, parent });
    } else {
        const from = query.after;
        entries = await handle.entries({ ...(from === undefined ? {} : sign === 1 ? { after: from } : { before: from }), order: sign as 1 | -1, limit: limit + 1, deleted, parent });
    }
    const more = entries.length > limit;
    entries = entries.slice(0, limit);
    if (back) entries.reverse();
    const rows = entries.map(rowOf);
    const first = rows[0]?.id ?? null;
    const last = rows.at(-1)?.id ?? null;
    return {
        ...base,
        rows: await withPreviews(input, rows),
        next: back ? last : more ? last : null,
        prev: back ? (more ? first : null) : query.after !== undefined ? first : null,
        total
    };
}

/** A collection held in memory: every record looked at (no file read), filtered, sorted, then paged by cursor. */
async function inMemoryPage(input: PageInput, test: ((shown: Shown) => boolean) | null, total: number, base: Pick<RecordsPage, 'sort' | 'order'>): Promise<RecordsPage> {
    const { query, handle } = input;
    const sign = query.order === 'asc' ? 1 : -1;
    const entries = await handle.entries({ deleted: query.filter.kind === 'deleted', parent: query.filter.kind === 'parent' ? query.filter.parent : undefined });
    const shown = new Map<number, Shown>();
    const kept: VersionEntry[] = [];
    for (const entry of entries) {
        if (entry.deleted) {
            if (!test) kept.push(entry);
            continue;
        }
        const value = await shownOf(handle, entry.id, input.show);
        if (value === undefined) continue;
        if (test && !test(value)) continue;
        shown.set(entry.id, value);
        kept.push(entry);
    }
    const sort = query.sort;
    kept.sort((a, b) => sign * (sort ? compareShown(valueAt(shown.get(a.id), sort), valueAt(shown.get(b.id), sort)) || a.id - b.id : a.id - b.id));
    let start = 0;
    let end: number;
    if (query.before !== undefined) {
        const at = kept.findIndex((entry) => entry.id === query.before);
        end = at === -1 ? 0 : at;
        start = Math.max(0, end - query.limit);
    } else {
        if (query.after !== undefined) start = kept.findIndex((entry) => entry.id === query.after) + 1;
        end = start + query.limit;
    }
    const page = kept.slice(start, end);
    const rows = page.map(rowOf);
    return {
        ...base,
        rows: await withPreviews(input, rows, shown),
        next: end < kept.length ? (rows.at(-1)?.id ?? null) : null,
        prev: start > 0 ? (rows[0]?.id ?? null) : null,
        total: test ? kept.length : total
    };
}

/**
 * A collection read on demand, with a field or text filter: bodies read in id order from the cursor until the page is
 * full or the budget is spent (bodies or time). `next` is where to go on; nothing is read twice.
 */
async function scanPage(input: PageInput, test: (shown: Shown) => boolean, total: number, base: Pick<RecordsPage, 'sort' | 'order'>): Promise<RecordsPage> {
    const { query, handle, limits } = input;
    const sign = query.order === 'asc' ? 1 : -1;
    const started = input.now();
    const found: VersionEntry[] = [];
    const shown = new Map<number, Shown>();
    let scanned = 0;
    let cursor = query.after;
    let lastSeen: number | undefined;
    let end = false;
    scan: for (;;) {
        const batch = await handle.entries({ ...(cursor === undefined ? {} : sign === 1 ? { after: cursor } : { before: cursor }), order: sign as 1 | -1, limit: SCAN_BATCH });
        if (!batch.length) {
            end = true;
            break;
        }
        for (const entry of batch) {
            if (found.length >= query.limit || scanned >= limits.scanBodies || input.now() - started >= limits.scanMs) break scan;
            scanned++;
            lastSeen = entry.id;
            const value = await shownOf(handle, entry.id, input.show);
            if (value === undefined || !test(value)) continue;
            found.push(entry);
            shown.set(entry.id, value);
        }
        cursor = batch.at(-1)!.id;
        if (batch.length < SCAN_BATCH) {
            end = true;
            break;
        }
    }
    const rows = found.map(rowOf);
    return { ...base, rows: await withPreviews(input, rows, shown), next: end ? null : (lastSeen ?? null), prev: null, total, scanned, more: !end };
}
