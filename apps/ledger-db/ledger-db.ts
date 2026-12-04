/**
 * Ledger DB: one file of JSON lines, written a change at a time, every version kept (docs/ledger-db.md). The package's
 * entry: the database (collections, the index, changes, versions, undo, purge, compaction, snapshot) and `dump`, `load`
 * and `check`, on the format and storage in `format.ts`, which it re-exports.
 *
 * A change appends its blocks and then its change record, in one write and one `fdatasync`; nothing is ever written
 * over, so a crash can only leave an unfinished change at the end, which the next open cuts back. Collection 0 holds the
 * collections (name, history rule, how it loads, parent field, JSON Schema), so the file can be read, dumped and
 * compacted with nothing but this package.
 *
 * Standalone: only Node's built-ins, nothing from Jarvis. What the caller knows is injected: an id maker, a logger, and
 * each collection's codec (`encode(value)` to JSON, `decode(json)` back, both throwing when invalid; zod's fit).
 */
import fs from 'node:fs';

import {
    BY,
    CHANGES,
    COLLECTIONS,
    FileStorage,
    FIRST_COLLECTION,
    FORMAT,
    FORMAT_VERSION,
    LedgerError,
    blockLine,
    changeLine,
    decodeLine,
    formatLine,
    getVersions,
    isCount,
    isId,
    isObject,
    parseLog,
    toBlock,
    toChange,
    toCollection,
    type Block,
    type By,
    type Change,
    type ChangeEntry,
    type CollectionRecord,
    type Damage,
    type HistoryRule,
    type LedgerStorage,
    type LoadRule,
    type ParentRule,
    type Parsed,
    type Version
} from './format.ts';

export {
    CHANGES,
    COLLECTIONS,
    FileStorage,
    FORMAT,
    FORMAT_VERSION,
    LedgerError,
    MemoryStorage,
    decodeLine,
    encodeLine,
    type Block,
    type By,
    type Change,
    type ChangeEntry,
    type CollectionRecord,
    type Damage,
    type HistoryRule,
    type LedgerErrorCode,
    type LedgerStorage,
    type LoadRule,
    type ParentRule,
    type Version
} from './format.ts';

/** Turns a value into JSON and back, throwing when it isn't valid. A zod schema or codec is one. */
export interface Codec<T> {
    encode(value: T): unknown;
    decode(json: unknown): T;
}

/** The codec for a collection declared by nobody: its JSON as it is. */
export const jsonCodec: Codec<unknown> = { encode: (value) => value, decode: (json) => json };

/** A collection as the code declares it. The file's record of it follows this at open. */
export interface CollectionDeclaration<T = any> {
    name: string;
    codec: Codec<T>;
    history?: HistoryRule;
    load?: LoadRule;
    parent?: ParentRule;
    version?: number;
    schema?: unknown;
    /** `{ 2: (json) => json' }`: the stored JSON of version 1 carried to version 2, and so on. */
    migrations?: Record<number, (json: any) => unknown>;
    /** A record that can't be decoded at open stops the open (the user, the keys), rather than being left out. */
    strict?: boolean;
}

export interface ChangeMeta {
    by: By;
    action: string;
    conversationId?: number;
}

export interface HistoryEntry<T> {
    v: number;
    change: Change | undefined;
    /** `null`: the record was deleted in this version. */
    value: T | null;
}

export interface ChangeEvent {
    change: number;
    collection: string;
    id: number;
    from: number;
    /** 0 when purged. */
    to: number;
    deleted: boolean;
    purged?: true;
}

export interface LedgerLog {
    info?(message: string, data?: object): void;
    warn?(message: string, data?: object): void;
    error?(message: string, data?: object): void;
}

/** The codec of collection 0's records. */
const collectionCodec: Codec<CollectionRecord> = {
    encode: (value) => {
        const checked = toCollection(value);
        if (typeof checked === 'string') throw new Error(checked);
        return checked;
    },
    decode: (json) => {
        const checked = toCollection(json);
        if (typeof checked === 'string') throw new Error(checked);
        return checked;
    }
};

/** JSON with its keys sorted, to compare two values. */
function canonical(value: unknown): string {
    return JSON.stringify(value, (_key, v: unknown) => (isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

// ─── The database ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LedgerOptions {
    /** A file's path, or a storage. */
    storage: string | LedgerStorage;
    collections?: CollectionDeclaration[];
    /** Makes a change's id: a positive safe integer, never one used before. By default, time-ordered like Jarvis's. */
    newId?: () => number;
    now?: () => Date;
    log?: LedgerLog;
    /** Told after each change, for each record it changed. */
    onChange?: (event: ChangeEvent) => void;
    /** Compacted at open when over this share of the file isn't wanted (1/3) and it is over `compactMinSize` (1 MB). */
    compactRatio?: number;
    compactMinSize?: number;
}

/** What a change has staged, by `c:id`. */
interface Staged {
    col: Col;
    id: number;
    value: unknown;
    /** Written even when it equals the current version (a migration). */
    force?: boolean;
}

/** A collection at run time. */
interface Col {
    n: number;
    name: string;
    /** As the file has it. */
    stored: CollectionRecord;
    codec: Codec<unknown>;
    /** The schema version records are written and read at: the code's, else the file's. */
    version: number;
    migrations: Record<number, (json: any) => unknown>;
    history: HistoryRule;
    parent: ParentRule | null;
    strict: boolean;
    /** The current records, decoded, for a collection loaded at start; `null` for one loaded on demand. */
    current: Map<number, unknown> | null;
}

/** The writes a change can make, inside the write queue. */
export interface LedgerTx {
    /** The record as this change has it so far. */
    get<T>(collection: string, id: number): Promise<T | undefined>;
    put<T>(collection: string, id: number, value: T): void;
    delete(collection: string, id: number): void;
}

const SYSTEM_COLLECTION: CollectionRecord = { name: 'system.collection', history: 'forever', load: 'start', parent: null, version: 1, schema: null };

export class LedgerDB {
    private readonly storage: LedgerStorage;
    private readonly declared: Map<string, CollectionDeclaration>;
    private readonly options: LedgerOptions;
    private readonly log: LedgerLog;
    private readonly system: Col = {
        n: COLLECTIONS,
        name: SYSTEM_COLLECTION.name,
        stored: SYSTEM_COLLECTION,
        codec: collectionCodec,
        version: 1,
        migrations: {},
        history: 'forever',
        parent: null,
        strict: true,
        current: null
    };
    private records = new Map<number, Map<number, Version[]>>();
    private changes = new Map<number, { change: Change; offset: number; length: number }>();
    private order: number[] = [];
    private cols = new Map<number, Col>();
    private byName = new Map<string, Col>();
    /** Child collection → parent id → the current children's ids. */
    private family = new Map<number, Map<number, Set<number>>>();
    private damaged: Damage[] = [];
    private queue: Promise<unknown> = Promise.resolve();
    private lastId = 0;
    private broken: Error | null = null;
    private closed = false;
    /** While a compaction moves the file, reads wait. */
    private gate: Promise<void> | null = null;
    private reading = 0;
    private idle: (() => void) | null = null;

    private constructor(options: LedgerOptions) {
        this.options = options;
        this.storage = typeof options.storage === 'string' ? new FileStorage(options.storage) : options.storage;
        this.log = options.log ?? {};
        this.declared = new Map();
        for (const declaration of options.collections ?? []) {
            if (!declaration.name || declaration.name.startsWith('system.')) throw new LedgerError('invalid', `A collection can't be named ${JSON.stringify(declaration.name)}`);
            if (this.declared.has(declaration.name)) throw new LedgerError('invalid', `${declaration.name} is declared twice`);
            this.declared.set(declaration.name, declaration);
        }
    }

    /**
     * Opens the file (creating it), cuts back an unfinished change at its end, loads the index and the collections
     * loaded at start, brings collection 0 in step with the declarations and migrates current records (one change by
     * `system`), and compacts when it is worth it.
     */
    static async open(options: LedgerOptions): Promise<LedgerDB> {
        const db = new LedgerDB(options);
        await db.storage.open();
        let bytes = await db.storage.readAll();
        const parsed = parseLog(bytes);
        db.build(parsed, bytes); // a schema newer than the code throws here, before anything is written
        if (parsed.end < bytes.length) {
            db.log.warn?.('Ledger DB: an unfinished change at the end of the file was cut back', { bytes: bytes.length - parsed.end });
            await db.storage.truncate(parsed.end);
            bytes = bytes.subarray(0, parsed.end);
        }
        if (parsed.end === 0) await db.storage.append(formatLine());
        for (const damage of parsed.damaged) db.log.error?.('Ledger DB: a damaged line was left out', { ...damage });
        if (parsed.orphans) db.log.warn?.('Ledger DB: lines no change names were left out', { count: parsed.orphans });
        await db.syncCollections();
        if (parsed.purgedBytes > 0 || (!parsed.damaged.length && db.wasteful())) await db.compactNow();
        return db;
    }

    // ── Reading

    /** The record, or `undefined`. A copy: changing it changes nothing stored. */
    async get<T>(collection: string, id: number): Promise<T | undefined> {
        const col = this.col(collection);
        if (col.current) return col.current.has(id) ? (structuredClone(col.current.get(id)) as T) : undefined;
        const version = this.records.get(col.n)?.get(id)?.at(-1);
        if (!version || version.deleted) return undefined;
        return (await this.readSafe(col, id, version)) as T | undefined;
    }

    /** Every current record of the collection. */
    async all<T>(collection: string): Promise<T[]> {
        const col = this.col(collection);
        if (col.current) return [...col.current.values()].map((value) => structuredClone(value) as T);
        return this.many<T>(col, this.ids(collection));
    }

    /** The ids of the collection's current records, in the order they were first written. */
    ids(collection: string): number[] {
        const col = this.col(collection);
        if (col.current) return [...col.current.keys()];
        return [...(this.records.get(col.n) ?? [])].filter(([, versions]) => !versions.at(-1)!.deleted).map(([id]) => id);
    }

    /** The current records of `collection` whose parent is `parentId` (a conversation's messages). */
    async children<T>(collection: string, parentId: number): Promise<T[]> {
        const col = this.col(collection);
        return this.many<T>(col, [...(this.family.get(col.n)?.get(parentId) ?? [])]);
    }

    /** Every version of a record, oldest first, with the change that made it. Versions that can't be read are left out. */
    async history<T>(collection: string, id: number): Promise<HistoryEntry<T>[]> {
        const col = this.col(collection);
        const out: HistoryEntry<T>[] = [];
        for (const version of this.records.get(col.n)?.get(id) ?? []) {
            const value = version.deleted ? null : await this.readSafe(col, id, version);
            if (value === undefined) continue;
            out.push({ v: version.v, change: this.getChange(version.ch), value: value as T | null });
        }
        return out;
    }

    /** One version of a record: its value, `null` when it was a delete, `undefined` when it isn't kept. */
    async version<T>(collection: string, id: number, v: number): Promise<T | null | undefined> {
        const col = this.col(collection);
        const version = this.records
            .get(col.n)
            ?.get(id)
            ?.find((item) => item.v === v);
        if (!version) return undefined;
        return version.deleted ? null : ((await this.readSafe(col, id, version)) as T | undefined);
    }

    getChange(id: number): Change | undefined {
        const found = this.changes.get(id);
        return found && structuredClone(found.change);
    }

    /** Every change, oldest first. */
    listChanges(): Change[] {
        return this.order.map((id) => structuredClone(this.changes.get(id)!.change));
    }

    /** The collections, as the file describes them, by number. */
    collections(): (CollectionRecord & { n: number })[] {
        return [...this.cols.values()].map((col) => ({ n: col.n, ...structuredClone(col.stored) }));
    }

    /** The damaged lines found at the last open or compaction. */
    damage(): Damage[] {
        return structuredClone(this.damaged);
    }

    /** The file's size, and how much of it is still wanted (the rest goes at the next compaction). */
    stats(): { size: number; wanted: number } {
        return { size: this.storage.size(), wanted: this.wantedBytes() };
    }

    // ── Writing

    /**
     * Makes a change: `build` stages puts and deletes, inside the write queue, and they are written whole or not at all.
     * Every record is encoded by its codec first (an invalid one throws and nothing is written) and its parent checked.
     * Resolves with the change, or `null` when nothing changed (a put equal to the record, a delete of a missing one).
     */
    change(meta: ChangeMeta, build: (tx: LedgerTx) => void | Promise<void>): Promise<Change | null> {
        return this.enqueue(async () => {
            const staged = new Map<string, Staged>();
            await build(this.tx(staged));
            return this.commit(meta, staged);
        });
    }

    /**
     * Takes a change back: each record's version from before it is written as a new version, in a new change that
     * `undoes` it. Records in a collection that keeps no history (`none`: a session written in the same change) are
     * skipped, never a reason to refuse. Refused when a record has changed since or was purged, or when nothing in the
     * change can be undone. Redo is undoing the undo.
     */
    undo(changeId: number, meta: ChangeMeta): Promise<Change> {
        return this.enqueue(async () => {
            const target = this.changes.get(changeId)?.change;
            if (!target) throw new LedgerError('not-found', `There is no change ${changeId}`);
            if (target.purged) throw new LedgerError('not-undoable', `Change ${changeId} is a purge, which can't be undone`);
            const staged = new Map<string, Staged>();
            for (const entry of target.records) {
                const col = this.cols.get(entry.c);
                if (!col) throw new LedgerError('not-undoable', `Change ${changeId} changed the collections, which aren't undone`);
                if (col.history === 'none') continue; // the server's own (sessions, keys): left as they are
                const versions = this.records.get(col.n)?.get(entry.id);
                const now = versions?.at(-1);
                if (!versions || !now) throw new LedgerError('not-undoable', `${col.name} ${entry.id} was purged`);
                if (now.v !== entry.to) {
                    const since = this.changes.get(now.ch)?.change;
                    throw new LedgerError('conflict', `${col.name} ${entry.id} has changed since change ${changeId}${since ? `: by ${since.by}, ${since.action} (change ${since.id})` : ''}`);
                }
                let value: unknown = null;
                if (entry.from > 0) {
                    const before = versions.find((version) => version.v === entry.from);
                    if (!before) throw new LedgerError('not-undoable', `${col.name} ${entry.id} version ${entry.from} isn't kept`);
                    if (!before.deleted) value = await this.read(col, before);
                }
                staged.set(`${col.n}:${entry.id}`, { col, id: entry.id, value, force: true });
            }
            if (!staged.size) throw new LedgerError('not-undoable', `Change ${changeId} changed only collections that keep no history`);
            return (await this.commit(meta, staged, { undoes: changeId }))!;
        });
    }

    /**
     * The change "undo" takes back: the latest by the owner or Jarvis (never `system`'s) that is still in effect.
     * Undos are skipped (undo again goes further back); a redo counts as the change it brought back.
     */
    latestUndoable(): Change | null {
        const undoneBy = new Map<number, number>();
        for (const id of this.order) {
            const undoes = this.changes.get(id)!.change.undoes;
            if (undoes !== undefined) undoneBy.set(undoes, id);
        }
        for (let i = this.order.length - 1; i >= 0; i--) {
            const change = this.changes.get(this.order[i])!.change;
            if (change.by === 'system' || change.purged || undoneBy.has(change.id)) continue;
            if (!change.records.some((entry) => this.cols.get(entry.c) && this.cols.get(entry.c)!.history !== 'none')) continue; // nothing in it to undo
            let depth = 0;
            let undoes = change.undoes;
            while (undoes !== undefined) {
                depth++;
                undoes = this.changes.get(undoes)?.change.undoes;
            }
            if (depth % 2 === 1) continue; // an undo
            return structuredClone(change);
        }
        return null;
    }

    /**
     * Forgets records for real: every version, gone from every query and history at once (a change records that it was
     * purged, with no content), and from the file by a compaction that runs before this resolves.
     */
    purge(meta: ChangeMeta, targets: { collection: string; id: number }[]): Promise<Change> {
        return this.enqueue(async () => {
            const purged = targets.map(({ collection, id }) => {
                const col = this.col(collection);
                if (!this.records.get(col.n)?.has(id)) throw new LedgerError('not-found', `${collection} ${id} isn't there`);
                return { c: col.n, id };
            });
            const change = await this.commit(meta, new Map(), { purged });
            await this.compactNow();
            return change!;
        });
    }

    /** Rewrites the file with only what is wanted: current versions, the history their rules keep, their changes. */
    compact(): Promise<void> {
        return this.enqueue(() => this.compactNow());
    }

    /** A compacted copy of the file written to `target` (for a backup), in the write queue: one consistent moment. */
    snapshot(target: string | LedgerStorage): Promise<void> {
        return this.enqueue(async () => {
            const storage = typeof target === 'string' ? new FileStorage(target) : target;
            await storage.open();
            try {
                if (storage.size() > 0) throw new LedgerError('exists', 'A snapshot is written only where there is no file');
                await storage.rewrite(this.keptLines());
            } finally {
                await storage.close();
            }
        });
    }

    /** The file as JSON: its current records by collection, or with `history` every change and version. */
    dump(options: { history?: boolean } = {}): Promise<LedgerDump> {
        return this.enqueue(async () => dumpBytes(await this.storage.readAll(), options));
    }

    /** Waits for the writes in line, and closes the file. */
    close(): Promise<void> {
        return this.enqueue(async () => {
            this.closed = true;
            await this.storage.close();
        });
    }

    // ── Inside

    private col(name: string): Col {
        const col = this.byName.get(name);
        if (!col) throw new LedgerError('not-found', `There is no collection ${name}`);
        return col;
    }

    private enqueue<T>(task: () => Promise<T>): Promise<T> {
        const run = this.queue.then(() => {
            if (this.closed) throw new LedgerError('closed', 'The database is closed');
            if (this.broken) throw new LedgerError('broken', `A write failed and couldn't be taken back; open the file again: ${this.broken.message}`);
            return task();
        });
        this.queue = run.catch(() => undefined);
        return run;
    }

    private tx(staged: Map<string, Staged>): LedgerTx {
        const stage = (collection: string, id: number, value: unknown) => {
            const col = this.col(collection);
            if (!isCount(id)) throw new LedgerError('invalid', `${collection}: ${id} is not an id`);
            staged.set(`${col.n}:${id}`, { col, id, value: value === null ? null : structuredClone(value) });
        };
        return {
            get: async <T>(collection: string, id: number) => {
                const found = staged.get(`${this.col(collection).n}:${id}`);
                if (found) return found.value === null ? undefined : (structuredClone(found.value) as T);
                return this.get<T>(collection, id);
            },
            put: (collection, id, value) => {
                if (value === null || value === undefined) throw new LedgerError('invalid', `${collection} ${id}: a record can't be ${String(value)}`);
                stage(collection, id, value);
            },
            delete: (collection, id) => stage(collection, id, null)
        };
    }

    /** Encodes, checks and writes a change, then applies it to memory. */
    private async commit(meta: ChangeMeta, staged: Map<string, Staged>, extra: { undoes?: number; purged?: { c: number; id: number }[] } = {}): Promise<Change | null> {
        if (!BY.includes(meta.by) || typeof meta.action !== 'string') throw new LedgerError('invalid', 'A change needs by (owner, jarvis or system) and an action');
        if (meta.conversationId !== undefined && !isId(meta.conversationId)) throw new LedgerError('invalid', 'conversationId is not an id');
        const ops: { col: Col; id: number; from: number; json: unknown; held: unknown; p: number | null }[] = [];
        for (const { col, id, value, force } of staged.values()) {
            const now = this.records.get(col.n)?.get(id)?.at(-1);
            const from = now?.v ?? 0;
            if (value === null) {
                if (now && !now.deleted) ops.push({ col, id, from, json: null, held: undefined, p: null });
                continue;
            }
            let json: unknown;
            let held: unknown;
            try {
                json = JSON.parse(JSON.stringify(col.codec.encode(value)) ?? 'null');
                if (json === null) throw new Error('it encodes to nothing');
                held = col.codec.decode(json);
            } catch (error) {
                throw new LedgerError('invalid', `${col.name} ${id} is not valid: ${message(error)}`, { cause: error });
            }
            if (!force && now && !now.deleted && col.current?.has(id) && JSON.stringify(col.codec.encode(col.current.get(id))) === JSON.stringify(json)) continue;
            ops.push({ col, id, from, json, held, p: this.parentOf(col, id, json) });
        }
        if (!ops.length && !extra.purged?.length) return null;
        this.checkFamily(ops, extra.purged ?? []);

        const id = this.newChangeId();
        const change: Change = {
            id,
            at: (this.options.now?.() ?? new Date()).toISOString(),
            by: meta.by,
            action: meta.action,
            ...(meta.conversationId === undefined ? {} : { conversationId: meta.conversationId }),
            records: ops.map((op) => ({ c: op.col.n, id: op.id, from: op.from, to: op.from + 1 }))
        };
        if (extra.undoes !== undefined) change.undoes = extra.undoes;
        if (extra.purged?.length) change.purged = extra.purged;
        const lines = ops.map((op) => blockLine({ c: op.col.n, id: op.id, v: op.from + 1, ...(op.p === null ? {} : { p: op.p }), ch: id, s: op.col.version, r: op.json }));
        lines.push(changeLine(change));

        let offset = this.storage.size();
        await this.append(Buffer.concat(lines));
        ops.forEach((op, i) => {
            this.applyVersion(op.col, op.id, { v: op.from + 1, ch: id, s: op.col.version, p: op.p, deleted: op.json === null, offset, length: lines[i].length - 1 }, op.held);
            offset += lines[i].length;
        });
        this.changes.set(id, { change, offset, length: lines.at(-1)!.length - 1 });
        this.order.push(id);
        const events: ChangeEvent[] = ops
            .filter((op) => op.col.n !== COLLECTIONS)
            .map((op) => ({ change: id, collection: op.col.name, id: op.id, from: op.from, to: op.from + 1, deleted: op.json === null }));
        for (const { c, id: purgedId } of change.purged ?? []) {
            const col = this.cols.get(c)!;
            events.push({ change: id, collection: col.name, id: purgedId, from: this.records.get(c)?.get(purgedId)?.at(-1)?.v ?? 0, to: 0, deleted: true, purged: true });
            this.forget(col, purgedId);
        }
        for (const event of events) {
            try {
                this.options.onChange?.(event);
            } catch (error) {
                this.log.error?.('Ledger DB: a change listener failed', { error: message(error) });
            }
        }
        return structuredClone(change);
    }

    /** Appends, and on failure takes the bytes back; if that fails too, writes stop until the file is opened again. */
    private async append(bytes: Buffer): Promise<void> {
        const size = this.storage.size();
        try {
            await this.storage.append(bytes);
        } catch (error) {
            try {
                await this.storage.truncate(size);
            } catch {
                this.broken = error as Error;
                this.log.error?.("Ledger DB: a write failed and couldn't be taken back; writes stop until the file is opened again", { error: message(error) });
            }
            throw error;
        }
    }

    private newChangeId(): number {
        const id = this.options.newId ? this.options.newId() : Math.max(this.lastId + 1, Date.now() * 1024);
        if (!isCount(id) || this.changes.has(id)) throw new LedgerError('invalid', `The id maker gave ${id}, which is not a new id`);
        this.lastId = Math.max(this.lastId, id);
        return id;
    }

    private parentOf(col: Col, id: number, json: unknown): number | null {
        if (!col.parent || !isObject(json)) return null;
        const parent = json[col.parent.field];
        if (parent === undefined || parent === null) return null;
        if (!isCount(parent)) throw new LedgerError('parent', `${col.name} ${id}: ${col.parent.field} is not an id`);
        return parent;
    }

    /** A record's parent must exist after the change; a record with children can't go unless they go too. */
    private checkFamily(ops: { col: Col; id: number; json: unknown; p: number | null }[], purged: { c: number; id: number }[]): void {
        const after = new Map<string, { json: unknown; p: number | null }>(ops.map((op) => [`${op.col.n}:${op.id}`, op]));
        for (const { c, id } of purged) after.set(`${c}:${id}`, { json: null, p: null });
        const exists = (col: Col, id: number) => {
            const staged = after.get(`${col.n}:${id}`);
            if (staged) return staged.json !== null;
            const now = this.records.get(col.n)?.get(id)?.at(-1);
            return !!now && !now.deleted;
        };
        for (const op of ops) {
            if (op.p === null || !op.col.parent) continue;
            const parent = this.byName.get(op.col.parent.collection);
            if (!parent || !exists(parent, op.p)) throw new LedgerError('parent', `${op.col.name} ${op.id}: its parent, ${op.col.parent.collection} ${op.p}, isn't there`);
        }
        for (const [key, item] of after) {
            if (item.json !== null) continue;
            const [c, id] = key.split(':').map(Number);
            const col = this.cols.get(c);
            if (!col) continue;
            for (const child of this.cols.values()) {
                if (child.parent?.collection !== col.name) continue;
                for (const kid of this.family.get(child.n)?.get(id) ?? []) {
                    const staged = after.get(`${child.n}:${kid}`);
                    if (staged ? staged.json !== null && staged.p === id : true) throw new LedgerError('children', `${col.name} ${id} still has records in ${child.name}`);
                }
            }
        }
    }

    private applyVersion(col: Col, id: number, version: Version, held: unknown): void {
        const versions = getVersions(this.records, col.n, id);
        const before = versions.at(-1);
        if (col.history === 'none') versions.length = 0;
        versions.push(version);
        if (before && !before.deleted && before.p !== null) this.family.get(col.n)?.get(before.p)?.delete(id);
        if (!version.deleted && version.p !== null) this.addChild(col.n, version.p, id);
        if (col.current) {
            if (version.deleted) col.current.delete(id);
            else col.current.set(id, held);
        }
        if (col.n === COLLECTIONS && !version.deleted) this.setCollection(id, held as CollectionRecord);
    }

    private addChild(c: number, parent: number, id: number): void {
        let byParent = this.family.get(c);
        if (!byParent) this.family.set(c, (byParent = new Map()));
        let kids = byParent.get(parent);
        if (!kids) byParent.set(parent, (kids = new Set()));
        kids.add(id);
    }

    private forget(col: Col, id: number): void {
        const versions = this.records.get(col.n)?.get(id);
        const now = versions?.at(-1);
        if (now && now.p !== null) this.family.get(col.n)?.get(now.p)?.delete(id);
        this.records.get(col.n)?.delete(id);
        col.current?.delete(id);
    }

    /** A collection's record, from the file or just written: its run-time collection made or brought in step. */
    private setCollection(n: number, stored: CollectionRecord): void {
        const existing = this.cols.get(n);
        if (existing) {
            existing.stored = stored;
            if (!this.declared.has(stored.name)) Object.assign(existing, { version: stored.version, history: stored.history, parent: stored.parent });
            return;
        }
        const declaration = this.declared.get(stored.name);
        const version = declaration ? (declaration.version ?? 1) : stored.version;
        if (stored.version > version)
            throw new LedgerError('newer', `${stored.name} is at schema version ${stored.version}, newer than this code's ${version}: run the newer release, or restore the backup made before it`);
        const load = declaration ? (declaration.load ?? 'start') : stored.load;
        const col: Col = {
            n,
            name: stored.name,
            stored,
            codec: declaration?.codec ?? jsonCodec,
            version,
            migrations: declaration?.migrations ?? {},
            history: declaration ? (declaration.history ?? 'forever') : stored.history,
            parent: declaration ? (declaration.parent ?? null) : stored.parent,
            strict: declaration?.strict ?? false,
            current: load === 'start' ? new Map() : null
        };
        this.cols.set(n, col);
        this.byName.set(col.name, col);
    }

    /** Builds the run-time state from a read of the file: the collections, the children, and the records held decoded. */
    private build(parsed: Parsed, bytes: Buffer): void {
        this.records = parsed.records;
        this.changes = parsed.changes;
        this.order = parsed.order;
        this.damaged = parsed.damaged;
        this.cols = new Map();
        this.byName = new Map();
        this.family = new Map();
        for (const id of parsed.order) this.lastId = Math.max(this.lastId, id);
        for (const [n, stored] of parsed.collections) this.setCollection(n, stored);
        for (const col of this.cols.values()) {
            for (const [id, versions] of this.records.get(col.n) ?? []) {
                const now = versions.at(-1)!;
                if (now.deleted) continue;
                if (now.p !== null) this.addChild(col.n, now.p, id);
                if (!col.current) continue;
                try {
                    const line = decodeLine(bytes.subarray(now.offset, now.offset + now.length));
                    if (!('fields' in line)) throw new Error(line.reason);
                    col.current.set(id, this.decode(col, line.fields.r, now.s));
                } catch (error) {
                    if (col.strict) throw new LedgerError('damaged', `${col.name} ${id} can't be read: ${message(error)}`, { cause: error });
                    this.log.error?.("Ledger DB: a record can't be read, and is left out", { collection: col.name, id, v: now.v, error: message(error) });
                }
            }
        }
    }

    /** Collection 0 brought in step with the declarations, and current records migrated: one change by `system`. */
    private async syncCollections(): Promise<void> {
        const staged = new Map<string, Staged>();
        let next = Math.max(FIRST_COLLECTION, ...[...this.cols.keys()].map((n) => n + 1));
        for (const declaration of this.declared.values()) {
            const wanted: CollectionRecord = {
                name: declaration.name,
                history: declaration.history ?? 'forever',
                load: declaration.load ?? 'start',
                parent: declaration.parent ?? null,
                version: declaration.version ?? 1,
                schema: declaration.schema ?? null
            };
            const col = this.byName.get(declaration.name);
            if (!col) {
                staged.set(`0:${next}`, { col: this.system, id: next, value: wanted });
                next++;
                continue;
            }
            if (canonical(col.stored) !== canonical(wanted)) staged.set(`0:${col.n}`, { col: this.system, id: col.n, value: wanted });
            for (const [id, versions] of this.records.get(col.n) ?? []) {
                const now = versions.at(-1)!;
                if (now.deleted || now.s >= col.version) continue;
                const value = col.current ? col.current.get(id) : await this.readSafe(col, id, now);
                if (value !== undefined) staged.set(`${col.n}:${id}`, { col, id, value, force: true });
            }
        }
        if (staged.size) await this.commit({ by: 'system', action: 'ledger.collections' }, staged);
    }

    /** Stored JSON at schema version `s`, migrated to the code's version and decoded. */
    private decode(col: Col, json: unknown, s: number): unknown {
        if (s > col.version) throw new LedgerError('newer', `${col.name}: written at schema version ${s}, newer than ${col.version}`);
        for (let v = s + 1; v <= col.version; v++) {
            const step = col.migrations[v];
            if (!step) throw new LedgerError('invalid', `${col.name}: no migration to version ${v}`);
            json = step(json);
        }
        return col.codec.decode(json);
    }

    /** A version's value, read from the file. Throws when it can't be read. */
    private async read(col: Col, version: Version): Promise<unknown> {
        while (this.gate) await this.gate;
        this.reading++;
        let bytes: Buffer;
        try {
            bytes = await this.storage.readAt(version.offset, version.length);
        } finally {
            if (--this.reading === 0) this.idle?.();
        }
        const line = decodeLine(bytes);
        if (!('fields' in line)) throw new LedgerError('damaged', line.reason);
        return this.decode(col, line.fields.r, version.s);
    }

    /** As `read`, but a version that can't be read is logged and comes back `undefined`. */
    private async readSafe(col: Col, id: number, version: Version): Promise<unknown> {
        try {
            return await this.read(col, version);
        } catch (error) {
            this.log.error?.("Ledger DB: a record can't be read, and is left out", { collection: col.name, id, v: version.v, error: message(error) });
            return undefined;
        }
    }

    private async many<T>(col: Col, ids: number[]): Promise<T[]> {
        const out: T[] = [];
        for (const id of ids) {
            const value = await this.get<T>(col.name, id);
            if (value !== undefined) out.push(value);
        }
        return out;
    }

    /** The versions a compaction keeps for a change, and the entries naming them. */
    private kept(change: Change): { versions: Version[]; entries: ChangeEntry[] } {
        const versions: Version[] = [];
        const entries: ChangeEntry[] = [];
        for (const entry of change.records) {
            const version = this.records
                .get(entry.c)
                ?.get(entry.id)
                ?.find((item) => item.v === entry.to);
            if (!version) continue;
            if (version.deleted && this.cols.get(entry.c)?.history === 'none') continue;
            versions.push(version);
            entries.push(entry);
        }
        return { versions, entries };
    }

    private async *keptLines(): AsyncGenerator<Buffer> {
        yield formatLine();
        for (const id of this.order) {
            const { change, offset, length } = this.changes.get(id)!;
            const { versions, entries } = this.kept(change);
            if (!entries.length && !change.purged) continue;
            for (const version of versions) yield await this.storage.readAt(version.offset, version.length + 1);
            yield entries.length === change.records.length ? await this.storage.readAt(offset, length + 1) : changeLine({ ...change, records: entries });
        }
    }

    private wantedBytes(): number {
        let wanted = formatLine().length;
        for (const id of this.order) {
            const { change, length } = this.changes.get(id)!;
            const { versions, entries } = this.kept(change);
            if (!entries.length && !change.purged) continue;
            wanted += length + 1;
            for (const version of versions) wanted += version.length + 1;
        }
        return wanted;
    }

    private wasteful(): boolean {
        const size = this.storage.size();
        if (size < (this.options.compactMinSize ?? 1 << 20)) return false;
        return size - this.wantedBytes() > size * (this.options.compactRatio ?? 1 / 3);
    }

    /** Rewrites the file to `.compact` and renames it in place; reads wait while it does. Then reads it again. */
    private async compactNow(): Promise<void> {
        const before = this.storage.size();
        let open!: () => void;
        this.gate = new Promise((resolve) => (open = resolve));
        try {
            if (this.reading) await new Promise<void>((resolve) => (this.idle = resolve));
            this.idle = null;
            await this.storage.rewrite(this.keptLines());
            const bytes = await this.storage.readAll();
            this.build(parseLog(bytes), bytes);
        } finally {
            this.gate = null;
            open();
        }
        this.log.info?.('Ledger DB: compacted', { before, after: this.storage.size() });
    }

    /** `load` for a plain dump: the collections, then every record in one change by `system`, through the codecs. */
    static async loadPlain(dump: PlainDump, storage: LedgerStorage, options: LoadOptions): Promise<number> {
        const declared = new Map((options.collections ?? []).map((declaration) => [declaration.name, declaration]));
        const collections: CollectionDeclaration[] = dump.collections.map(
            (collection) =>
                declared.get(collection.name) ?? {
                    name: collection.name,
                    codec: jsonCodec,
                    history: collection.history,
                    load: collection.load,
                    parent: collection.parent ?? undefined,
                    version: collection.version,
                    schema: collection.schema
                }
        );
        for (const declaration of declared.values()) if (!dump.collections.some((collection) => collection.name === declaration.name)) collections.push(declaration);
        const db = await LedgerDB.open({ ...options, storage, collections });
        let count = 0;
        try {
            await db.change({ by: 'system', action: 'ledger.load' }, (tx) => {
                for (const collection of dump.collections) {
                    const col = db.col(collection.name);
                    for (const record of collection.records) {
                        let value: unknown;
                        try {
                            value = db.decode(col, record.record, record.s ?? 1);
                        } catch (error) {
                            throw new LedgerError('invalid', `${collection.name} ${record.id} is not valid: ${message(error)}`, { cause: error });
                        }
                        tx.put(collection.name, record.id, value);
                        count++;
                    }
                }
            });
        } finally {
            await db.close();
        }
        return count;
    }
}

// ─── Dump, load and check: plain functions over the file ──────────────────────────────────────────────────────────────

export interface PlainDump {
    format: typeof FORMAT;
    version: number;
    history: false;
    collections: (CollectionRecord & { records: { id: number; v: number; s: number; record: unknown }[] })[];
}

export interface HistoryDump {
    format: typeof FORMAT;
    version: number;
    history: true;
    /** Every change, in order, with the versions it wrote (collection 0's among them). */
    changes: (Change & { blocks: Block[] })[];
}

export type LedgerDump = PlainDump | HistoryDump;

export interface LoadOptions {
    /** Declarations: their codecs check every record, and their migrations carry it forward. */
    collections?: CollectionDeclaration[];
    newId?: () => number;
    now?: () => Date;
    log?: LedgerLog;
}

export interface CheckReport {
    size: number;
    lines: number;
    changes: number;
    damaged: Damage[];
    /** Bytes of an unfinished change at the end (cut back at the next open). */
    unfinished: number;
    orphans: number;
    /** Bytes the next compaction would take back (old versions let go, purged records, unfinished, damaged). */
    unwanted: number;
    collections: { n: number; name: string; records: number; deleted: number; versions: number; currentBytes: number; historyBytes: number }[];
    /** With declarations: current records their codecs refuse. */
    invalid: { collection: string; id: number; v: number; reason: string }[];
}

async function bytesOf(source: string | Buffer | LedgerStorage): Promise<Buffer> {
    if (Buffer.isBuffer(source)) return source;
    if (typeof source === 'string') return fs.promises.readFile(source);
    return source.readAll();
}

function recordAt(bytes: Buffer, version: Version): unknown {
    const line = decodeLine(bytes.subarray(version.offset, version.offset + version.length));
    if (!('fields' in line)) throw new LedgerError('damaged', line.reason);
    return line.fields.r;
}

/** The file as JSON, read only (nothing is written, an unfinished end is just left out). */
export async function dump(source: string | Buffer | LedgerStorage, options: { history?: boolean } = {}): Promise<LedgerDump> {
    return dumpBytes(await bytesOf(source), options);
}

function dumpBytes(bytes: Buffer, options: { history?: boolean }): LedgerDump {
    const parsed = parseLog(bytes);
    if (options.history) {
        const changes = parsed.order.map((id) => {
            const change = parsed.changes.get(id)!.change;
            const blocks: Block[] = [];
            for (const entry of change.records) {
                const version = parsed.records
                    .get(entry.c)
                    ?.get(entry.id)
                    ?.find((item) => item.v === entry.to);
                if (!version) continue;
                blocks.push({ c: entry.c, id: entry.id, v: version.v, ...(version.p === null ? {} : { p: version.p }), ch: version.ch, s: version.s, r: recordAt(bytes, version) });
            }
            return { ...change, blocks };
        });
        return { format: FORMAT, version: FORMAT_VERSION, history: true, changes };
    }
    const collections = [...parsed.collections]
        .sort(([a], [b]) => a - b)
        .map(([n, collection]) => ({
            ...collection,
            records: [...(parsed.records.get(n) ?? [])].flatMap(([id, versions]) => {
                const now = versions.at(-1)!;
                return now.deleted ? [] : [{ id, v: now.v, s: now.s, record: recordAt(bytes, now) }];
            })
        }));
    return { format: FORMAT, version: FORMAT_VERSION, history: false, collections };
}

/**
 * A dump back into a new file. A plain dump becomes one change by `system` (its history is gone); a dump with history
 * is written back change by change, as it was. Every record goes through its declared codec (and migrations) first:
 * one that fails stops the load, and nothing is written.
 */
export async function load(source: LedgerDump, target: string | LedgerStorage, options: LoadOptions = {}): Promise<{ records: number }> {
    const storage = typeof target === 'string' ? new FileStorage(target) : target;
    await storage.open();
    if (storage.size() > 0) {
        await storage.close();
        throw new LedgerError('exists', 'load writes a new file only');
    }
    if (!source.history) {
        await storage.close();
        return { records: await LedgerDB.loadPlain(source, storage, options) };
    }
    const declared = new Map((options.collections ?? []).map((declaration) => [declaration.name, declaration]));
    const names = new Map<number, string>();
    const lines: Buffer[] = [formatLine()];
    let records = 0;
    for (const { blocks, ...change } of source.changes) {
        const checked = toChange({ c: CHANGES, id: change.id, v: 1, ch: change.id, r: (({ id: _id, ...r }) => r)(change) });
        if (typeof checked === 'string') throw new LedgerError('invalid', `change ${change.id}: ${checked}`);
        for (const block of blocks) {
            const fields = toBlock(block as unknown as Record<string, unknown>);
            if (typeof fields === 'string') throw new LedgerError('invalid', `change ${change.id}: ${fields}`);
            if (block.c === COLLECTIONS && block.r !== null) {
                const collection = toCollection(block.r);
                if (typeof collection === 'string') throw new LedgerError('invalid', `collection ${block.id}: ${collection}`);
                names.set(block.id, collection.name);
            }
            const declaration = declared.get(names.get(block.c) ?? '');
            if (block.c >= FIRST_COLLECTION && block.r !== null && declaration) {
                try {
                    let json: unknown = block.r;
                    for (let v = (block.s ?? 1) + 1; v <= (declaration.version ?? 1); v++) json = declaration.migrations![v](json);
                    declaration.codec.decode(json);
                } catch (error) {
                    throw new LedgerError('invalid', `${declaration.name} ${block.id} version ${block.v} is not valid: ${message(error)}`, { cause: error });
                }
            }
            if (block.c >= FIRST_COLLECTION) records++;
            lines.push(blockLine(block));
        }
        lines.push(changeLine(checked));
    }
    try {
        await storage.append(Buffer.concat(lines));
    } finally {
        await storage.close();
    }
    const db = await LedgerDB.open({ ...options, storage }); // checks what was written, and brings collection 0 in step
    await db.close();
    return { records };
}

/** Every line's checksum and structure, unfinished changes, and the space each collection takes, without writing. */
export async function check(source: string | Buffer | LedgerStorage, options: { collections?: CollectionDeclaration[] } = {}): Promise<CheckReport> {
    const bytes = await bytesOf(source);
    const parsed = parseLog(bytes);
    const declared = new Map((options.collections ?? []).map((declaration) => [declaration.name, declaration]));
    const invalid: CheckReport['invalid'] = [];
    let wanted = 0;
    const numbers = new Set([...parsed.collections.keys(), ...parsed.records.keys()]);
    const collections = [...numbers]
        .sort((a, b) => a - b)
        .map((n) => {
            const stored = n === COLLECTIONS ? SYSTEM_COLLECTION : parsed.collections.get(n);
            const report = { n, name: stored?.name ?? `(collection ${n}, not described)`, records: 0, deleted: 0, versions: 0, currentBytes: 0, historyBytes: 0 };
            const declaration = stored && declared.get(stored.name);
            for (const [id, versions] of parsed.records.get(n) ?? []) {
                const now = versions.at(-1)!;
                report.versions += versions.length;
                if (now.deleted) report.deleted++;
                else report.records++;
                const dropped = now.deleted && stored?.history === 'none';
                if (!dropped) report.currentBytes += now.length + 1;
                for (const version of versions.slice(0, -1)) report.historyBytes += version.length + 1;
                if (declaration && !now.deleted) {
                    try {
                        let json = recordAt(bytes, now);
                        for (let v = now.s + 1; v <= (declaration.version ?? 1); v++) json = declaration.migrations![v](json);
                        declaration.codec.decode(json);
                    } catch (error) {
                        invalid.push({ collection: stored.name, id, v: now.v, reason: message(error) });
                    }
                }
            }
            wanted += report.currentBytes + report.historyBytes;
            return report;
        });
    for (const { length } of parsed.changes.values()) wanted += length + 1;
    return {
        size: bytes.length,
        lines: parsed.lines,
        changes: parsed.order.length,
        damaged: parsed.damaged,
        unfinished: bytes.length - parsed.end,
        orphans: parsed.orphans,
        unwanted: Math.max(0, bytes.length - wanted - formatLine().length),
        collections,
        invalid
    };
}
