/**
 * Ledger DB (docs/ledger-db.md): one file, written a change at a time, every version kept.
 *
 * A change appends its blocks and then its change record, in one write and one `fdatasync`; nothing is ever written
 * over, so a crash can only leave an unfinished change at the end, which the next open cuts back. The start reads the
 * headers only. Collections are used through handles with MongoDB's names; every write is a change, whole or not at
 * all, with the caller's meta (any object, or none), and can be undone.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { CHANGES, COLLECTIONS, FIRST_COLLECTION, NEWLINE, blockBytes, crc, firstLine, isCount, isDeleted, type BodyType } from './block.ts';
import {
    checkSteps,
    colOf,
    decodeDoc,
    encodeDoc,
    idAt,
    idMaker,
    ID_AHEAD_MS,
    jsonSchemaOf,
    matches,
    parentOf,
    recordOf,
    schemaFromJson,
    sorter,
    type Col,
    type CollectionDeclaration,
    type Document,
    type Filter,
    type Sort
} from './collection.ts';
import { LedgerError, message } from './errors.ts';
import {
    bodyOf,
    bodyValue,
    historyDays,
    isHistoryRule,
    parseLog,
    toChangeBody,
    toCollection,
    versionsOf,
    type ChangeBody,
    type ChangeEntry,
    type CollectionRecord,
    type Damage,
    type HistoryRule,
    type LoadRule,
    type MigrationStep,
    type ParentRule,
    type Parsed,
    type Version
} from './log.ts';
import { FileStorage, type LedgerStorage } from './storage.ts';
import { isPlain, parseTyped, toTyped, typedBytes } from './typed-json.ts';
import { z } from 'zod';

/** Who made a change and why: the caller's, any shape, or none. */
export type Meta = Record<string, unknown>;

export interface LedgerLog {
    info?(message: string, data?: object): void;
    warn?(message: string, data?: object): void;
    error?(message: string, data?: object): void;
}

export interface LedgerOptions {
    /** A file's path, or a storage. */
    storage: string | LedgerStorage;
    collections?: CollectionDeclaration<any>[];
    /** Makes ids, for records and changes: positive safe integers. By default, ordered by time (`idMaker`). */
    newId?: () => number;
    /**
     * An `_id` the caller gives is held to at most 12 hours ahead of the ids made now (true, the default). A project whose
     * ids come from its own id maker, which can run ahead of the clock (one set back), turns it off: its ids are still
     * checked to be positive safe integers.
     */
    checkIdTime?: boolean;
    clock?: () => Date;
    log?: LedgerLog;
    /**
     * A first line that fails its checksum: read past, with this base time or one guessed from the first change, and
     * written again (its bytes kept beside the file first). Without it, such a file is refused (`format`).
     */
    repairFirstLine?: true | { base: number };
    /** With a path: how long the open waits for the file's lock, held by another process, to go (ms; 5000). */
    lockWait?: number;
    /** Compacted at open when over this share of the file isn't wanted (1/3) and it is over `compactMinSize` (1 MB). */
    compactRatio?: number;
    compactMinSize?: number;
    /** The meta of the changes the package makes on its own at open: the collections brought in step, records migrated (Jarvis: `{ by: 'system', action: 'ledger.collections' }`). None: they have none. */
    systemMeta?: Meta;
}

/** A change, as the calls give it. */
export interface ChangeInfo {
    id: number;
    at: Date;
    meta?: Meta;
    records: { collection: string; id: number; v: number }[];
    undoes?: number;
    purged?: { collection: string; id: number }[];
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
    /**
     * For a collection's record (`collection` is `system.collection`, `id` its number): its names before and after the
     * change, the same name once when it kept it (made, changed, dropped, purged: one; renamed: two).
     */
    names?: string[];
}

export interface HistoryEntry<T> {
    v: number;
    /** The change that wrote it; 0 when it can't be named. */
    change: number;
    at: Date | null;
    /** `null`: the record was deleted in this version. */
    value: T | null;
}

export interface CollectionInfo {
    n: number;
    name: string;
    kind: CollectionRecord['kind'];
    history: HistoryRule;
    load: LoadRule;
    parent: ParentRule | null;
    version: number;
    schema: unknown;
    /** The caller's words about it, as given to `createCollection` or `updateCollection`. */
    info?: Record<string, unknown>;
    documents: number;
}

export interface CollectionOptions {
    /** A zod schema or JSON Schema, kept in the file as JSON Schema. None: anything. */
    schema?: z.ZodType | object | null;
    history?: HistoryRule;
    load?: LoadRule;
    parent?: ParentRule | null;
    /**
     * The caller's own words about the collection (a description, notes per field), a plain object kept in its record
     * as typed JSON and never read by the package; `null` removes them. Changed alone, it is a new version of the
     * collection's record only: its schema version unchanged, no document written, undone like any change.
     */
    info?: Record<string, unknown> | null;
}

export interface FindOptions<T> {
    sort?: Sort<T>;
    skip?: number;
    limit?: number;
}

export interface ListChangesOptions {
    since?: Date;
    until?: Date;
    collection?: string;
    id?: number;
    test?: (meta: Meta | undefined) => boolean;
    limit?: number;
    /** A cursor: only the changes before this one in the file's order (the next page, newest first). */
    before?: number;
    /** Only purges. */
    purges?: boolean;
}

/** `latestUndoable`'s test: a change's meta, and the records it wrote (collection 0's left out). */
export type UndoableTest = (meta: Meta | undefined, records: { collection: string; id: number }[]) => boolean;

/** A version as the index has it: where it is, what wrote it, its size. No body is read to give it. */
export interface VersionEntry {
    id: number;
    v: number;
    /** The version is a delete. */
    deleted: boolean;
    parent: number | null;
    /** The change that wrote it; 0 when it can't be named. */
    change: number;
    at: Date | null;
    /** The body's length in bytes; 0 for a delete. */
    bytes: number;
    type: BodyType;
    /** The schema version its body was written at (0: no schema). */
    schemaVersion: number;
    /** Where its block starts in the file. */
    offset: number;
}

export interface EntriesOptions {
    /** Only ids above this one. */
    after?: number;
    /** Only ids below this one. */
    before?: number;
    limit?: number;
    /** By id: 1 ascending (the default), -1 descending. */
    order?: 1 | -1;
    /** The records whose last version is a delete, instead of the current ones. */
    deleted?: boolean;
    /** Only the current records whose parent is this one (`deleted` is then ignored: a delete names no parent). */
    parent?: number;
}

/** A collection's space and counts, from the index (`stats({ collections: true })`); the bytes are whole blocks. */
export interface CollectionStats {
    n: number;
    name: string;
    /** Current records; for collection 1, the changes. */
    documents: number;
    deleted: number;
    versions: number;
    currentBytes: number;
    historyBytes: number;
}

export interface LedgerStats {
    size: number;
    wanted: number;
    purgePending: boolean;
    /** With `{ collections: true }`: by collection, 0 and 1 included. */
    collections?: CollectionStats[];
}

/** One collection's share of memory (`memoryStats()`): its records, and those held decoded. */
export interface CollectionMemory {
    name: string;
    load: LoadRule;
    /** Records in the index, deleted ones included (until a compaction). */
    records: number;
    /** Records held decoded in memory: the current ones of a collection loaded at start; 0 for one read on demand. */
    held: number;
    /** The size of those held records' bodies in the file (exact). Decoded, they take more: about 2–3 times this. */
    heldBodyBytes: number;
}

/** What the database holds in memory (`memoryStats()`): counts, from the index, and an estimate of the index's size. */
export interface LedgerMemoryStats {
    /** Records in the index, every collection. */
    records: number;
    /** Versions in the index, every collection: one entry each. */
    versions: number;
    /** Changes in the index. */
    changes: number;
    /** Change records' bodies kept after reading (at most 10,000). */
    changeBodies: number;
    /** An estimate of the index's bytes: the counts times `INDEX_ENTRY_BYTES`. */
    indexBytes: number;
    /** By collection (collection 0 and the changes left out: they are in the counts above). */
    collections: CollectionMemory[];
}

/**
 * The bytes one entry of the index takes, measured on Node 26 (64-bit, `heapUsed` before and after building 200,000 of
 * each): a version (its object and its place in its record's list), a record (its key in the map and its list), a change
 * (its object, its key and its place in the order). An estimate: V8's layout changes between versions.
 */
export const INDEX_ENTRY_BYTES = { version: 120, record: 120, change: 160 } as const;

/** One version of a collection's record in collection 0: its rules and schema as a change left them; `null` when dropped. */
export interface CollectionVersion {
    v: number;
    change: number;
    at: Date | null;
    record: CollectionRecord | null;
}

/** The most change bodies kept in memory: past it, the one kept longest goes (it is read again when asked for). */
const BODY_CACHE = 10_000;

const CHANGES_NAME = 'system.change';

const SYSTEM: CollectionRecord = { name: 'system.collection', kind: 'none', history: 'forever', load: 'start', parent: null, version: 0, schema: null };

interface Op {
    col: Col;
    id: number;
    /** `null`: deleted. For collection 0, the collection's record. */
    value: unknown;
    /** Written even when it equals the current version (a migration, an undo). */
    force?: boolean;
}

/** What a change has staged, before it is written. */
export class Tx {
    readonly ops = new Map<string, Op>();
    /** Set when its callback has returned: a write or read through it after is refused, never silently lost. */
    sealed = false;
    /** Writes started through it and not yet finished: one still running when the callback returns wasn't awaited. */
    pending = 0;
    /** Refused for a write not awaited: every write made through it fails, so none says it was saved. */
    abandoned = false;
    /** Collections made or changed in this change, by name; `null`: dropped. */
    readonly cols = new Map<string, Col | null>();
    readonly engine: Engine;

    constructor(engine: Engine) {
        this.engine = engine;
    }

    col(name: string): Col | undefined {
        if (this.cols.has(name)) return this.cols.get(name) ?? undefined;
        return this.engine.byName.get(name);
    }

    staged(col: Col, id: number): Op | undefined {
        return this.ops.get(`${col.n}:${id}`);
    }

    put(col: Col, id: number, value: unknown, force = false): void {
        if (this.sealed) throw sealedError();
        let held: unknown = null;
        if (value !== null) {
            try {
                if (!col.schema && !(value instanceof Uint8Array)) toTyped(value); // what can't be stored is refused before a copy makes it plain
                held = copy(value);
            } catch (error) {
                throw new LedgerError('invalid', `${col.name} ${id}: ${message(error)}`, { cause: error });
            }
        }
        this.ops.set(`${col.n}:${id}`, { col, id, value: held, force });
    }

    /** A collection by its number: as this change has it, or as it is. */
    colByNumber(n: number): Col | undefined {
        for (const col of this.cols.values()) if (col?.n === n) return col;
        return this.engine.cols.get(n);
    }
}

/** The bytes from `from` to `to`, a megabyte at a time. */
async function* chunksOf(storage: LedgerStorage, from: number, to: number): AsyncIterable<Buffer> {
    for (let at = from; at < to; at += 1 << 20) yield await storage.readAt(at, Math.min(1 << 20, to - at));
}

/** The engine whose write queue the code is running in, if any: a call that would queue behind it is refused. */
const inQueue = new AsyncLocalStorage<Engine>();

function sealedError(): LedgerError {
    return new LedgerError('invalid', "A change's collections are used inside its callback: this change is over");
}

/** An error that is the record's: damaged, or not decoded (by its schema, its migrations, or as JSON). */
function unreadable(error: unknown): boolean {
    return (error instanceof LedgerError && (error.code === 'damaged' || error.code === 'invalid' || error.code === 'newer')) || error instanceof SyntaxError;
}

function copy<T>(value: T): T {
    return structuredClone(value);
}

/**
 * A collection's record with its schema's `default`s left out, to compare. Only schema keywords go: a field named
 * `default` (a key of `properties`) stays.
 */
function withoutDefaults(record: CollectionRecord): CollectionRecord {
    const strip = (node: unknown, names: boolean): unknown => {
        if (Array.isArray(node)) return node.map((item) => strip(item, false));
        if (!isPlain(node)) return node;
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(node)) {
            if (key === 'default' && !names) continue;
            out[key] = strip(value, !names && (key === 'properties' || key === 'patternProperties' || key === '$defs' || key === 'definitions'));
        }
        return out;
    };
    return { ...record, schema: strip(record.schema, false) };
}

function canonical(value: unknown): string {
    return JSON.stringify(toTyped(value), (_key, v: unknown) => (isPlain(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
}

export class Engine {
    readonly storage: LedgerStorage;
    readonly options: LedgerOptions;
    readonly log: LedgerLog;
    readonly declared = new Map<string, CollectionDeclaration>();
    readonly system: Col = colOf(COLLECTIONS, SYSTEM, undefined);
    readonly newId: () => number;
    readonly listeners = new Set<(event: ChangeEvent) => void>();
    base = 0;
    records = new Map<number, Map<number, Version[]>>();
    changes = new Map<number, ChangeEntry>();
    order: number[] = [];
    cols = new Map<number, Col>();
    byName = new Map<string, Col>();
    /** Child collection → parent id → the current children's ids. */
    family = new Map<number, Map<number, Set<number>>>();
    damaged: Damage[] = [];
    /** Change records' bodies, read once; at most `BODY_CACHE` of them, the one kept longest let go first. */
    bodies = new Map<number, ChangeBody>();
    private queue: Promise<unknown> = Promise.resolve();
    private lastId = 0;
    /** A purge whose rewrite failed: its records are forgotten, their bytes still in the file. */
    purgePending = false;
    private broken: Error | null = null;
    closed = false;
    /** While a compaction moves the file, reads wait; it starts once the reads already running are done (`reads`). */
    private gate: Promise<void> | null = null;
    private reading = 0;
    private idle: (() => void) | null = null;

    constructor(options: LedgerOptions) {
        this.options = options;
        // Damage and recovery must not go unseen: with no logger given, warnings and errors go to the console.
        this.log = options.log ?? { warn: (text, data) => console.warn(text, data ?? ''), error: (text, data) => console.error(text, data ?? '') };
        this.storage = typeof options.storage === 'string' ? new FileStorage(options.storage, { log: this.log, lockWait: options.lockWait }) : options.storage;
        this.newId = options.newId ?? idMaker();
        for (const declaration of options.collections ?? []) {
            if (!declaration.name || declaration.name.startsWith('system.')) throw new LedgerError('invalid', `A collection can't be named ${JSON.stringify(declaration.name)}`);
            if (this.declared.has(declaration.name)) throw new LedgerError('invalid', `${declaration.name} is declared twice`);
            this.declared.set(declaration.name, declaration);
        }
    }

    now(): Date {
        return this.options.clock?.() ?? new Date();
    }

    async open(): Promise<void> {
        await this.storage.open();
        const repair = this.options.repairFirstLine;
        const parsed = await parseLog(this.storage, repair ? { repairFirstLine: repair === true ? {} : repair } : {});
        await this.build(parsed); // a schema newer than the code throws here, before anything is written
        let cut: Damage | null = null;
        if (parsed.end < this.storage.size()) {
            // An unfinished change is cut back, but its bytes are kept beside the file first, synced: if what looked like a
            // crash was damage, nothing is lost.
            const { storage } = this;
            const bytes = storage.size() - parsed.end;
            const kept = await storage.keep(`cut-${this.now().toISOString().replace(/[:.]/g, '-')}`, chunksOf(storage, parsed.end, storage.size()));
            this.log.error?.('Ledger DB: an unfinished change at the end of the file was cut back; its bytes are kept', { bytes, kept });
            cut = { offset: parsed.end, reason: `an unfinished change at the end, ${bytes} bytes, was cut back; its bytes are kept in ${kept}` };
            await storage.truncate(parsed.end);
        }
        if (parsed.base === null) {
            this.base = Math.floor(this.now().getTime() / 1000);
            await this.storage.append(firstLine(this.base));
        }
        for (const damage of parsed.damaged) this.log.error?.('Ledger DB: a damaged block was left out', { ...damage });
        if (parsed.orphans) this.log.warn?.("Ledger DB: blocks whose change can't be named stand on their own", { count: parsed.orphans });
        await this.syncCollections();
        let repaired: Damage | null = null;
        if (parsed.firstLineDamaged) {
            // Written again by a compaction, which starts the file with a new first line; the damaged one is kept first.
            const stamp = this.now().toISOString().replace(/[:.]/g, '-');
            const kept = await this.storage.keep(`first-line-${stamp}`, chunksOf(this.storage, 0, parsed.firstLineDamaged.readFrom));
            try {
                await this.compactNow(false);
                repaired = { offset: 0, reason: `the first line was damaged, and was written again with base time ${this.base}; its bytes are kept in ${kept}` };
                this.log.error?.('Ledger DB: the first line was damaged, and was written again', { base: this.base, kept });
            } catch (error) {
                this.log.error?.("Ledger DB: the first line is damaged and couldn't be written again: open with repairFirstLine again", { kept, error: message(error) });
            }
        }
        if (parsed.purgedBytes > 0) {
            // A purge's compaction that a crash, or a full disk, stopped: tried again. If it fails again the database still
            // opens (the purged records are forgotten all the same); their bytes stay until a compaction finishes.
            try {
                await this.compactNow(true);
            } catch (error) {
                this.purgePending = true;
                this.log.error?.("Ledger DB: a purge's rewrite couldn't finish; the records are forgotten, but their bytes stay in the file until a compaction does", { error: message(error) });
            }
        } else if (!parsed.damaged.length && this.wasteful()) {
            try {
                await this.compactNow(false);
            } catch (error) {
                this.log.error?.('Ledger DB: the compaction at open stopped, and the file is as it was', { error: message(error) });
            }
        }
        // After any compaction, which reads the damage again.
        if (cut) this.damaged.push(cut);
        if (repaired) this.damaged.push(repaired);
    }

    // ── Reading

    col(name: string): Col {
        const col = this.byName.get(name);
        if (!col) throw new LedgerError('not-found', `There is no collection ${name}`);
        return col;
    }

    current(col: Col, id: number): Version | undefined {
        const now = this.records.get(col.n)?.get(id)?.at(-1);
        return now && !isDeleted(now) ? now : undefined;
    }

    /** The record, decoded, or `undefined`. A copy. */
    async get(col: Col, id: number): Promise<unknown> {
        if (col.current) return col.current.has(id) ? copy(col.current.get(id)) : undefined;
        const now = this.current(col, id);
        return now ? this.readSafe(col, id, now) : undefined;
    }

    ids(col: Col): number[] {
        if (col.current) return [...col.current.keys()];
        return [...(this.records.get(col.n) ?? [])].filter(([, versions]) => !isDeleted(versions.at(-1)!)).map(([id]) => id);
    }

    /**
     * Runs a read from outside the write queue: it waits for a compaction to finish before it looks anything up, since
     * an offset taken before the file moved points into the wrong file. Reads run side by side; a compaction waits for
     * those already running. Never nested: a read inside one that waits for a compaction would never end.
     */
    async reads<T>(read: () => Promise<T>): Promise<T> {
        if (this.closed) throw new LedgerError('closed', 'The database is closed');
        while (this.gate) await this.gate;
        this.reading++;
        try {
            return await read();
        } finally {
            if (--this.reading === 0) this.idle?.();
        }
    }

    /** A body, read from the file and checked. The caller is in the write queue or in `reads`, so the file can't move under it. */
    async readBody(version: { bodyAt: number; n: number; b: number }): Promise<Buffer> {
        return bodyOf((at, length) => this.storage.readAt(at, length), version);
    }

    /** A version's stored value (typed JSON, without `_id`, or bytes). */
    async readStored(version: Version): Promise<unknown> {
        return bodyValue(version.t, await this.readBody(version));
    }

    async read(col: Col, id: number, version: Version): Promise<unknown> {
        return decodeDoc(col, id, await this.readStored(version), version.s);
    }

    /**
     * As `read`, but a version that can't be read (damaged, or not decoded by its schema) is logged, listed in
     * `damage()`, and comes back `undefined`. Anything else (the file closed, the disk failing) is thrown: it isn't the
     * record's fault, and taking it for "not there" would let a write go over the record.
     */
    async readSafe(col: Col, id: number, version: Version): Promise<unknown> {
        try {
            return await this.read(col, id, version);
        } catch (error) {
            if (!unreadable(error)) throw error;
            this.unreadableRecord(col, id, version, error, this.damaged);
            return undefined;
        }
    }

    /** A record that can't be read: logged, and listed in `damage` (once). */
    unreadableRecord(col: Col, id: number, version: Version, error: unknown, damage: Damage[]): void {
        this.log.error?.("Ledger DB: a record can't be read, and is left out", { collection: col.name, id, v: version.v, error: message(error) });
        if (!damage.some((item) => item.offset === version.offset)) damage.push({ offset: version.offset, reason: `${col.name} ${id} version ${version.v} can't be read: ${message(error)}` });
    }

    /** `keep`: false for a listing, which would otherwise fill the cache with every change it passes. */
    async changeBody(id: number, keep = true): Promise<ChangeBody | undefined> {
        const cached = this.bodies.get(id);
        if (cached) return cached;
        const entry = this.changes.get(id);
        if (!entry) return undefined;
        try {
            const body = toChangeBody(parseTyped(await this.readBody(entry)));
            if (typeof body === 'string') throw new Error(body);
            if (keep) this.cacheBody(id, body);
            return body;
        } catch (error) {
            this.log.error?.("Ledger DB: a change record can't be read", { change: id, error: message(error) });
            return undefined;
        }
    }

    cacheBody(id: number, body: ChangeBody): void {
        this.bodies.set(id, body);
        if (this.bodies.size > BODY_CACHE) this.bodies.delete(this.bodies.keys().next().value!);
    }

    at(a: number): Date {
        return new Date((this.base + a) * 1000);
    }

    /** A version's index entry: no body read. */
    entryOf(id: number, version: Version): VersionEntry {
        const change = this.changes.get(version.ch);
        return {
            id,
            v: version.v,
            deleted: isDeleted(version),
            parent: version.p,
            change: version.ch,
            at: change ? this.at(change.a) : null,
            bytes: version.n,
            type: version.t,
            schemaVersion: version.s,
            offset: version.offset
        };
    }

    /** Space and counts by collection, from the index: 0, 1, then the rest by number. */
    collectionStats(): CollectionStats[] {
        const block = (at: { offset: number; bodyAt: number; n: number }) => at.bodyAt + at.n + 1 - at.offset;
        const out: CollectionStats[] = [];
        const numbers = [...new Set([COLLECTIONS, ...this.cols.keys(), ...this.records.keys()])].sort((a, b) => a - b);
        for (const n of numbers) {
            const name = n === COLLECTIONS ? SYSTEM.name : this.cols.get(n)?.name;
            if (name === undefined) continue; // a dropped collection's records, in the file until a compaction
            const item: CollectionStats = { n, name, documents: 0, deleted: 0, versions: 0, currentBytes: 0, historyBytes: 0 };
            for (const versions of this.records.get(n)?.values() ?? []) {
                const now = versions.at(-1)!;
                item.versions += versions.length;
                if (isDeleted(now)) item.deleted++;
                else item.documents++;
                for (const version of versions) item[version === now ? 'currentBytes' : 'historyBytes'] += block(version);
            }
            out.push(item);
        }
        let changeBytes = 0;
        for (const change of this.changes.values()) changeBytes += block(change);
        out.splice(1, 0, { n: CHANGES, name: CHANGES_NAME, documents: this.changes.size, deleted: 0, versions: this.changes.size, currentBytes: changeBytes, historyBytes: 0 });
        return out;
    }

    /** What is held in memory, from the index: no body is read. One pass over the records, not the versions' bodies. */
    memoryStats(): LedgerMemoryStats {
        let records = 0;
        let versions = 0;
        for (const byId of this.records.values()) {
            records += byId.size;
            for (const list of byId.values()) versions += list.length;
        }
        const collections: CollectionMemory[] = [];
        for (const col of [...this.cols.values()].sort((a, b) => a.n - b.n)) {
            const byId = this.records.get(col.n);
            let heldBodyBytes = 0;
            for (const id of col.current?.keys() ?? []) heldBodyBytes += byId?.get(id)?.at(-1)?.n ?? 0;
            collections.push({ name: col.name, load: col.load, records: byId?.size ?? 0, held: col.current?.size ?? 0, heldBodyBytes });
        }
        const changes = this.changes.size;
        const indexBytes = versions * INDEX_ENTRY_BYTES.version + records * INDEX_ENTRY_BYTES.record + changes * INDEX_ENTRY_BYTES.change;
        return { records, versions, changes, changeBodies: this.bodies.size, indexBytes, collections };
    }

    /** The name a collection had last, from its record's versions in collection 0: for one dropped since. */
    private async lastNameOf(n: number): Promise<string | undefined> {
        const versions = this.records.get(COLLECTIONS)?.get(n) ?? [];
        for (let k = versions.length - 1; k >= 0; k--) {
            if (isDeleted(versions[k]!)) continue;
            try {
                const record = await this.readStored(versions[k]!);
                return isPlain(record) && typeof record.name === 'string' ? record.name : undefined;
            } catch {
                return undefined;
            }
        }
        return undefined;
    }

    async changeInfo(id: number, keep = true): Promise<ChangeInfo | undefined> {
        const entry = this.changes.get(id);
        const body = await this.changeBody(id, keep);
        if (!entry || !body) return undefined;
        // A collection since dropped is named by the last name its record had (read once for the change).
        const gone = new Map<number, string>();
        for (const { c } of [...body.records, ...(body.purged ?? [])]) if (c !== COLLECTIONS && !this.cols.has(c) && !gone.has(c)) gone.set(c, (await this.lastNameOf(c)) ?? `(collection ${c})`);
        const name = (c: number) => (c === COLLECTIONS ? SYSTEM.name : (this.cols.get(c)?.name ?? gone.get(c)!));
        const info: ChangeInfo = { id, at: this.at(entry.a), records: body.records.map((r) => ({ collection: name(r.c), id: r.i, v: r.v })) };
        if (body.meta !== undefined) info.meta = copy(body.meta) as Meta; // the cache's own stays as written
        if (body.undoes !== undefined) info.undoes = body.undoes;
        if (body.purged) info.purged = body.purged.map((p) => ({ collection: name(p.c), id: p.i }));
        return info;
    }

    // ── Writing

    /** `closing`: runs even when broken, so a broken database can still be closed and let go of its lock. */
    enqueue<T>(task: () => Promise<T>, closing = false): Promise<T> {
        // From inside a queued task (a change's callback, a change listener), it would wait for that task to end: forever.
        if (inQueue.getStore() === this) {
            return Promise.reject(new LedgerError('invalid', "Called from inside a change, it would wait for that change to end: write through the change's own collections (tx.collection)"));
        }
        const run = this.queue.then(() => {
            if (this.closed && !closing) throw new LedgerError('closed', 'The database is closed');
            if (this.broken && !closing) throw new LedgerError('broken', `A write failed and couldn't be taken back; open the file again: ${this.broken.message}`);
            return inQueue.run(this, task);
        });
        this.queue = run.catch(() => undefined);
        return run;
    }

    /** Runs `build` in the write queue, then writes what it staged as one change. */
    run<R>(meta: Meta | undefined, build: (tx: Tx) => Promise<R>): Promise<{ result: R; change: ChangeInfo | null }> {
        return this.enqueue(async () => {
            const tx = new Tx(this);
            const result = await build(tx);
            tx.sealed = true;
            // A write still running wasn't awaited: committing without it would lose it, and with it half done is worse.
            if (tx.pending) tx.abandoned = true;
            if (tx.pending) throw new LedgerError('invalid', `A change's callback returned with ${tx.pending} write${tx.pending === 1 ? '' : 's'} not awaited: nothing is written`);
            return { result, change: await this.commit(meta, tx) };
        });
    }

    nextId(): number {
        const made = this.newId();
        if (!isCount(made)) throw new LedgerError('invalid', `The id maker gave ${made}, which is not an id`);
        // Checked again after the bump: past 2^53 the next id would be written, then be unreadable.
        const id = made <= this.lastId ? this.lastId + 1 : made;
        if (!isCount(id)) throw new LedgerError('invalid', `The next id, ${id}, is past the largest safe integer`);
        this.lastId = id;
        return id;
    }

    /**
     * An `_id` the caller gives to a new record: a positive safe integer, at most `ID_AHEAD_MS` (12 hours) ahead of the
     * id made now, so ids stay near the time they were made and far below 2^53. From now on the ids made are past it.
     */
    newGivenId(name: string, id: unknown): number {
        if (!isCount(id)) throw new LedgerError('invalid', `${name}: an _id is a positive safe integer`);
        if (this.options.checkIdTime !== false && id > idAt(this.now().getTime() + ID_AHEAD_MS)) throw new LedgerError('invalid', `${name}: _id ${id} is more than 12 hours ahead of the ids made now`);
        this.lastId = Math.max(this.lastId, id);
        return id;
    }

    /** Encodes, checks and writes a change, then applies it to memory. */
    async commit(meta: Meta | undefined, tx: Tx, extra: { undoes?: number; purged?: { c: number; i: number }[] } = {}): Promise<ChangeInfo | null> {
        if (meta !== undefined && !isPlain(meta)) throw new LedgerError('invalid', 'A change’s meta is a plain object');
        const ops = [...tx.ops.values()].sort((a, b) => (a.col.n === COLLECTIONS ? 0 : 1) - (b.col.n === COLLECTIONS ? 0 : 1));
        const writes: { op: Op; from: number; t: BodyType; body: Buffer; held: unknown; p: number | null; s: number }[] = [];
        for (const op of ops) {
            const now = this.records.get(op.col.n)?.get(op.id)?.at(-1);
            const from = now?.v ?? 0;
            if (op.value === null) {
                if (now && !isDeleted(now)) writes.push({ op, from, t: 'json', body: Buffer.alloc(0), held: undefined, p: null, s: op.col.version });
                continue;
            }
            let encoded: { t: BodyType; body: Buffer; held: unknown; p: number | null };
            if (op.col.n === COLLECTIONS) {
                const record = toCollection(op.value);
                if (typeof record === 'string') throw new LedgerError('invalid', record);
                encoded = { t: 'json', body: typedBytes(record), held: record, p: null };
            } else encoded = encodeDoc(op.col, op.id, op.value);
            // Unchanged only if the bytes are: a length and a CRC-32 can match for different content. The body is read
            // only when both match, which is when the write very likely is the same.
            if (!op.force && now && !isDeleted(now) && now.t === encoded.t && now.n === encoded.body.length && now.b === crc(encoded.body) && (await this.readBody(now)).equals(encoded.body)) continue;
            writes.push({ op, from, ...encoded, s: op.col.n === COLLECTIONS ? 1 : op.col.version });
        }
        if (!writes.length && !extra.purged?.length) return null;
        this.checkFamily(tx, writes, extra.purged ?? []);
        // A collection's names before the change, for its event: a rename or a drop forgets the old one.
        const namesBefore = new Map<number, string>();
        for (const w of writes) if (w.op.col.n === COLLECTIONS) namesBefore.set(w.op.id, this.cols.get(w.op.id)?.name ?? '');
        for (const { c, i } of extra.purged ?? []) if (c === COLLECTIONS) namesBefore.set(i, this.cols.get(i)?.name ?? '');

        const id = this.nextId();
        if (this.changes.has(id)) throw new LedgerError('invalid', `The id maker gave ${id}, which is not a new id`);
        const a = Math.floor(this.now().getTime() / 1000) - this.base;
        const body: ChangeBody = { records: writes.map((w) => ({ c: w.op.col.n, i: w.op.id, v: w.from + 1 })) };
        if (meta !== undefined) body.meta = meta;
        if (extra.undoes !== undefined) body.undoes = extra.undoes;
        if (extra.purged?.length) body.purged = extra.purged;
        const blocks = writes.map((w) => blockBytes({ c: w.op.col.n, i: w.op.id, v: w.from + 1, p: w.p, t: w.t, a: null, x: false }, w.body));
        const changeBody = typedBytes(body);
        blocks.push(blockBytes({ c: CHANGES, i: id, v: 1, p: null, t: 'json', a, x: !!extra.purged?.length }, changeBody));

        let offset = this.storage.size();
        await this.append(Buffer.concat(blocks));
        writes.forEach((w, k) => {
            const bodyAt = offset + blocks[k].length - w.body.length - 1;
            this.applyVersion(tx, w.op, { v: w.from + 1, ch: id, s: w.s, p: w.p, t: w.t, offset, bodyAt, n: w.body.length, b: crc(w.body) }, w.held);
            offset += blocks[k].length;
        });
        const changeBlock = blocks.at(-1)!;
        this.changes.set(id, { id, a, x: !!extra.purged?.length, offset, bodyAt: offset + changeBlock.length - changeBody.length - 1, n: changeBody.length, b: crc(changeBody), count: writes.length });
        // Kept as written, not the caller's own `meta`: changed after, it would change what a compaction writes again.
        this.cacheBody(id, toChangeBody(parseTyped(changeBody)) as ChangeBody);
        this.order.push(id);
        const namesOf = (n: number, after: string | undefined): string[] => [...new Set([namesBefore.get(n), after].filter((name): name is string => !!name))];
        const events: ChangeEvent[] = writes.map((w) => {
            const event: ChangeEvent = { change: id, collection: w.op.col.name, id: w.op.id, from: w.from, to: w.from + 1, deleted: w.op.value === null };
            if (w.op.col.n === COLLECTIONS) event.names = namesOf(w.op.id, (w.held as CollectionRecord | undefined)?.name);
            return event;
        });
        for (const { c, i } of extra.purged ?? []) {
            const col = c === COLLECTIONS ? this.system : this.cols.get(c);
            if (col) {
                const event: ChangeEvent = { change: id, collection: col.name, id: i, from: this.records.get(c)?.get(i)?.at(-1)?.v ?? 0, to: 0, deleted: true, purged: true };
                if (c === COLLECTIONS) event.names = namesOf(i, undefined);
                events.push(event);
            }
            this.forget(c, i);
        }
        for (const event of events)
            for (const listener of this.listeners) {
                try {
                    listener(event);
                } catch (error) {
                    this.log.error?.('Ledger DB: a change listener failed', { error: message(error) });
                }
            }
        await this.fillLoaded();
        return (await this.changeInfo(id))!;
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

    /**
     * An undo or a revert writes an older version again, which names the parent it had then. If that parent is gone
     * (deleted or purged) and this change doesn't bring it back, the record keeps the parent it has now (its newest
     * version that names one): going back in a record's history doesn't fail on, or bring back, a parent it has left.
     */
    keepParents(tx: Tx): void {
        const there = (col: Col, id: number) => {
            const staged = tx.staged(col, id);
            return staged ? staged.value !== null : !!this.current(col, id);
        };
        for (const op of tx.ops.values()) {
            if (!op.col.parent || !isPlain(op.value)) continue;
            const parentCol = tx.col(op.col.parent.collection);
            const then = parentOf(op.col, op.id, op.value);
            if (!parentCol || then === null || there(parentCol, then)) continue;
            const versions = this.records.get(op.col.n)?.get(op.id) ?? [];
            let latest: number | null = null;
            for (let k = versions.length - 1; k >= 0 && latest === null; k--) latest = versions[k].p;
            if (latest !== null && latest !== then && there(parentCol, latest)) op.value[op.col.parent.field] = latest;
        }
    }

    /** A record's parent must exist after the change; a record with children can't go unless they go too. */
    private checkFamily(tx: Tx, writes: { op: Op; p: number | null }[], purged: { c: number; i: number }[]): void {
        const after = new Map<string, { gone: boolean; p: number | null }>(writes.map((w) => [`${w.op.col.n}:${w.op.id}`, { gone: w.op.value === null, p: w.p }]));
        for (const { c, i } of purged) after.set(`${c}:${i}`, { gone: true, p: null });
        const exists = (col: Col, id: number) => {
            const staged = after.get(`${col.n}:${id}`);
            if (staged) return !staged.gone;
            return !!this.current(col, id);
        };
        for (const w of writes) {
            if (w.p === null || !w.op.col.parent) continue;
            const parent = tx.col(w.op.col.parent.collection);
            if (!parent || !exists(parent, w.p)) throw new LedgerError('parent', `${w.op.col.name} ${w.op.id}: its parent, ${w.op.col.parent.collection} ${w.p}, isn't there`);
        }
        for (const [key, item] of after) {
            if (!item.gone) continue;
            const [c, id] = key.split(':').map(Number);
            const col = c === COLLECTIONS ? undefined : this.cols.get(c);
            if (!col) continue;
            for (const child of this.cols.values()) {
                if (child.parent?.collection !== col.name) continue;
                for (const kid of this.family.get(child.n)?.get(id) ?? []) {
                    const staged = after.get(`${child.n}:${kid}`);
                    if (staged ? !staged.gone && staged.p === id : true) throw new LedgerError('children', `${col.name} ${id} still has records in ${child.name}`);
                }
            }
        }
    }

    private applyVersion(tx: Tx, op: Op, version: Version, held: unknown): void {
        if (op.col.n === COLLECTIONS) {
            versionsOf(this.records, COLLECTIONS, op.id).push(version);
            this.installCollection(tx, op.id, held as CollectionRecord | undefined);
            return;
        }
        const col = this.cols.get(op.col.n) ?? op.col;
        const versions = versionsOf(this.records, col.n, op.id);
        const before = versions.at(-1);
        if (col.history === 'none') versions.length = 0;
        versions.push(version);
        if (before && !isDeleted(before) && before.p !== null) this.family.get(col.n)?.get(before.p)?.delete(op.id);
        if (!isDeleted(version) && version.p !== null) this.addChild(col.n, version.p, op.id);
        if (col.current) {
            if (isDeleted(version)) col.current.delete(op.id);
            else col.current.set(op.id, held);
        }
    }

    /** Collections whose records must be read into memory: made `start` by a change. */
    private toFill = new Set<Col>();

    private installCollection(tx: Tx, n: number, record: CollectionRecord | undefined): void {
        const old = this.cols.get(n);
        if (old) this.byName.delete(old.name);
        if (!record) {
            this.cols.delete(n);
            return;
        }
        const staged = tx.cols.get(record.name);
        const col = staged && staged.n === n ? staged : colOf(n, record, this.declared.get(record.name));
        col.stored = record;
        if (old && col.current && old.current && col.current !== old.current) for (const [id, value] of old.current) if (!col.current.has(id)) col.current.set(id, value);
        if (old && col.current && !old.current) this.toFill.add(col);
        this.cols.set(n, col);
        this.byName.set(col.name, col);
    }

    private async fillLoaded(): Promise<void> {
        for (const col of this.toFill) {
            for (const id of this.ids({ ...col, current: null })) {
                const value = await this.readSafe(col, id, this.current(col, id)!);
                if (value !== undefined) col.current!.set(id, value);
            }
        }
        this.toFill.clear();
    }

    private addChild(c: number, parent: number, id: number, family = this.family): void {
        let byParent = family.get(c);
        if (!byParent) family.set(c, (byParent = new Map()));
        let kids = byParent.get(parent);
        if (!kids) byParent.set(parent, (kids = new Set()));
        kids.add(id);
    }

    private forget(c: number, id: number): void {
        const now = this.records.get(c)?.get(id)?.at(-1);
        if (now && now.p !== null) this.family.get(c)?.get(now.p)?.delete(id);
        this.records.get(c)?.delete(id);
        if (c === COLLECTIONS) {
            const col = this.cols.get(id);
            if (col) {
                this.cols.delete(id);
                this.byName.delete(col.name);
            }
            return;
        }
        this.cols.get(c)?.current?.delete(id);
    }

    /**
     * Builds the run-time state from a read of the file: the collections, the children, and the records held decoded.
     * It is built aside and put in place in one step at the end, so nothing sees it half made, and a build that throws
     * leaves the state as it was.
     */
    async build(parsed: Parsed): Promise<void> {
        const cols = new Map<number, Col>();
        const byName = new Map<string, Col>();
        const family = new Map<number, Map<number, Set<number>>>();
        const damaged = [...parsed.damaged];
        let lastId = this.lastId;
        for (const id of parsed.order) lastId = Math.max(lastId, id);
        for (const [n, stored] of parsed.collections) {
            const col = colOf(n, stored, this.declared.get(stored.name));
            cols.set(n, col);
            byName.set(col.name, col);
        }
        for (const [c, byId] of parsed.records) {
            const col = cols.get(c);
            for (const [id, versions] of byId) {
                lastId = Math.max(lastId, id);
                const now = versions.at(-1)!;
                if (!col || isDeleted(now)) continue;
                if (now.p !== null) this.addChild(c, now.p, id, family);
                if (!col.current) continue;
                try {
                    col.current.set(id, await this.read(col, id, now));
                } catch (error) {
                    if (col.strict) throw new LedgerError('damaged', `${col.name} ${id} can't be read: ${message(error)}`, { cause: error });
                    if (!unreadable(error)) throw error;
                    this.unreadableRecord(col, id, now, error, damaged);
                }
            }
        }
        this.base = parsed.base ?? this.base;
        this.records = parsed.records;
        this.changes = parsed.changes;
        this.order = parsed.order;
        this.damaged = damaged;
        this.bodies = new Map();
        this.cols = cols;
        this.byName = byName;
        this.family = family;
        this.lastId = lastId;
    }

    /** Collection 0 brought in step with the declarations, and current records migrated: one change, with no meta. */
    private async syncCollections(): Promise<void> {
        const tx = new Tx(this);
        let next = this.nextCollection(tx);
        for (const declaration of this.declared.values()) {
            const col = this.byName.get(declaration.name);
            const wanted = recordOf(declaration, col?.stored);
            if (!col) {
                tx.cols.set(wanted.name, colOf(next, wanted, declaration));
                tx.put(this.system, next++, wanted);
                continue;
            }
            // Compared without the schema's defaults: one worked out at start (a time) would differ at every open.
            if (canonical(withoutDefaults(col.stored)) !== canonical(withoutDefaults(wanted))) tx.put(this.system, col.n, wanted);
            // A parent rule added or changed: the records already there are written again, so their headers name their parent.
            const reparent = wanted.parent !== null && canonical(col.stored.parent) !== canonical(wanted.parent);
            if (col.kind !== 'code' && !reparent) continue;
            for (const [id, versions] of this.records.get(col.n) ?? []) {
                const now = versions.at(-1)!;
                if (isDeleted(now) || (now.s >= col.version && !reparent)) continue;
                const value = col.current ? col.current.get(id) : await this.readSafe(col, id, now);
                if (value !== undefined) tx.put(col, id, value, true);
            }
        }
        if (tx.ops.size) await this.commit(this.options.systemMeta, tx);
    }

    nextCollection(tx: Tx): number {
        const used = [...this.cols.keys(), ...[...tx.cols.values()].flatMap((col) => (col ? [col.n] : [])), ...[...(this.records.get(COLLECTIONS)?.keys() ?? [])]];
        return Math.max(FIRST_COLLECTION, ...used.map((n) => n + 1));
    }

    // ── Undo and purge

    /**
     * Takes a change back: each record's version from before it is written as a new version, in a new change that
     * `undoes` it. Records in a collection that keeps no history are skipped. Refused when a record has changed since or
     * was purged, for a purge, for a collection the code declares, or a schema's change.
     */
    undo(meta: Meta | undefined, changeId: number): Promise<ChangeInfo> {
        return this.enqueue(async () => {
            const target = await this.changeBody(changeId);
            const entry = this.changes.get(changeId);
            if (!target || !entry) throw new LedgerError('not-found', `There is no change ${changeId}`);
            if (entry.x) throw new LedgerError('not-undoable', `Change ${changeId} is a purge, which can't be undone`);
            const tx = new Tx(this);
            for (const record of [...target.records].sort((a, b) => (a.c === COLLECTIONS ? 0 : 1) - (b.c === COLLECTIONS ? 0 : 1))) {
                const isCollection = record.c === COLLECTIONS;
                const col = isCollection ? this.system : tx.colByNumber(record.c);
                if (!col) throw new LedgerError('not-undoable', `Change ${changeId} changed a collection that is gone`);
                if (col.history === 'none') continue; // the server's own (sessions, keys): left as they are
                const versions = this.records.get(col.n)?.get(record.i);
                const now = versions?.at(-1);
                if (!versions || !now) throw new LedgerError('not-undoable', `${col.name} ${record.i} was purged`);
                // A schema migration since isn't a change of the record's: it is looked past, and the version from
                // before is read through the migrations to today's shape. Nor are later changes that were undone,
                // leaving the record as this change wrote it, byte for byte ("undo both": the later one first).
                if (now.v !== record.v && !(!isCollection && now.v > record.v && ((await this.migratedSince(col, versions, record.v)) || (await this.backTo(versions, record.v))))) {
                    const since = now.ch ? await this.changeInfo(now.ch) : undefined;
                    throw new LedgerError(
                        'conflict',
                        `${isCollection ? 'a collection' : col.name} ${record.i} has changed since change ${changeId}${since ? ` (change ${since.id}${since.meta ? `: ${JSON.stringify(since.meta)}` : ''})` : ''}`
                    );
                }
                let value: unknown = null;
                if (record.v > 1) {
                    const before = versions.find((version) => version.v === record.v - 1);
                    if (!before) throw new LedgerError('not-undoable', `${col.name} ${record.i} version ${record.v - 1} isn't kept`);
                    if (!isDeleted(before)) value = isCollection ? await this.readStored(before) : await this.read(col, record.i, before);
                }
                if (isCollection)
                    this.stageCollectionUndo(tx, changeId, record.i, value as CollectionRecord | null, new Set(target.records.filter((r) => r.c === record.i && r.v === 1).map((r) => r.i)));
                else tx.put(col, record.i, value, true);
            }
            if (!tx.ops.size) throw new LedgerError('not-undoable', `Change ${changeId} changed only collections that keep no history`);
            this.keepParents(tx);
            return (await this.commit(meta, tx, { undoes: changeId }))!;
        });
    }

    private stageCollectionUndo(tx: Tx, changeId: number, n: number, before: CollectionRecord | null, wrote: Set<number>): void {
        const now = this.cols.get(n)?.stored ?? null;
        const name = now?.name ?? before?.name;
        if ((name && this.declared.has(name)) || (before?.name && this.declared.has(before.name))) throw new LedgerError('not-undoable', `Change ${changeId} changed ${name}, which the code declares`);
        if (now && before && (now.kind !== before.kind || now.version !== before.version)) throw new LedgerError('not-undoable', `Change ${changeId} changed ${name}'s schema, which isn't undone`);
        // Making a collection is undone only while it holds no records but those the change itself wrote (which the undo
        // takes back): others would be left in a collection that is gone.
        if (now && !before) {
            const col = this.cols.get(n);
            if (col && this.ids(col).some((id) => !wrote.has(id)))
                throw new LedgerError('not-undoable', `Change ${changeId} made ${name}, which holds records now: it is undone only while it is empty`);
        }
        // Brought back (a drop undone) or renamed back: its name must be free.
        const taken = before ? tx.col(before.name) : undefined;
        if (before && taken && taken.n !== n) throw new LedgerError('exists', `Change ${changeId} can't be undone: ${before.name} is the name of another collection now`);
        if (before) {
            const col = colOf(n, before, undefined);
            if (now) tx.cols.set(now.name, null);
            tx.cols.set(before.name, col);
        } else if (now) tx.cols.set(now.name, null);
        tx.put(this.system, n, before, true);
    }

    /** The latest change still in effect whose meta passes `test`: undos are skipped, a redo counts as the change it brought back. */
    /**
     * Whether every version after `v` was written by a schema migration: a higher schema version than the one before
     * it, in a change that also wrote the collection's record (the schema change itself). Undo looks past those.
     */
    private async migratedSince(col: Col, versions: Version[], v: number): Promise<boolean> {
        for (const version of versions) {
            if (version.v <= v) continue;
            const before = versions.find((item) => item.v === version.v - 1);
            if (!before || isDeleted(version) || isDeleted(before) || version.s <= before.s) return false;
            const body = await this.changeBody(version.ch);
            if (!body?.records.some((r) => r.c === COLLECTIONS && r.i === col.n)) return false;
        }
        return true;
    }

    /** Whether a record's newest version is the same as version `v`: both deletes, or the same bytes at the same schema version. */
    private async backTo(versions: Version[], v: number): Promise<boolean> {
        const now = versions.at(-1);
        const then = versions.find((version) => version.v === v);
        if (!now || !then) return false;
        if (isDeleted(now) || isDeleted(then)) return isDeleted(now) && isDeleted(then);
        if (now.t !== then.t || now.s !== then.s || now.n !== then.n || now.b !== then.b) return false;
        return (await this.readBody(now)).equals(await this.readBody(then));
    }

    async latestUndoable(test?: UndoableTest): Promise<ChangeInfo | null> {
        const undone = new Set<number>();
        for (let k = this.order.length - 1; k >= 0; k--) {
            const id = this.order[k];
            const entry = this.changes.get(id)!;
            const body = await this.changeBody(id);
            if (!body) continue;
            if (body.undoes !== undefined) undone.add(body.undoes);
            if (entry.x || undone.has(id)) continue;
            if (
                test &&
                !test(
                    body.meta as Meta | undefined,
                    body.records.flatMap((r) => (r.c === COLLECTIONS || !this.cols.get(r.c) ? [] : [{ collection: this.cols.get(r.c)!.name, id: r.i }]))
                )
            )
                continue;
            if (!body.records.some((r) => r.c !== COLLECTIONS && this.cols.get(r.c) && this.cols.get(r.c)!.history !== 'none')) continue; // nothing in it to undo
            if (body.records.some((r) => r.c === COLLECTIONS && this.cols.get(r.i)?.declared)) continue; // a declared collection's schema change: not undone
            let depth = 0;
            for (let undoes = body.undoes; undoes !== undefined; undoes = (await this.changeBody(undoes))?.undoes) depth++;
            if (depth % 2 === 1) continue; // an undo
            return (await this.changeInfo(id)) ?? null;
        }
        return null;
    }

    /** Forgets records for real, their children with them: every version gone from queries at once, and from the file by a compaction before this resolves. */
    purge(meta: Meta | undefined, targets: { c: number; i: number }[]): Promise<ChangeInfo | null> {
        return this.enqueue(async () => {
            // Nothing to forget: no change, and no compaction (which would rewrite the file and drop damaged blocks).
            if (!targets.length) return null;
            const all = new Map<string, { c: number; i: number }>();
            const owned = new Map<number, Map<number, number[]>>();
            const add = (c: number, i: number) => {
                if (all.has(`${c}:${i}`)) return;
                all.set(`${c}:${i}`, { c, i });
                const col = this.cols.get(c);
                if (!col) return;
                for (const child of this.cols.values()) {
                    if (child.parent?.collection !== col.name) continue;
                    let byParent = owned.get(child.n);
                    if (!byParent) owned.set(child.n, (byParent = this.owners(child.n)));
                    for (const kid of byParent.get(i) ?? []) add(child.n, kid);
                }
            };
            for (const { c, i } of targets) {
                if (!this.records.get(c)?.has(i)) throw new LedgerError('not-found', `${c === COLLECTIONS ? 'collection' : (this.cols.get(c)?.name ?? c)} ${i} isn't there`);
                if (c === COLLECTIONS) for (const id of this.records.get(i)?.keys() ?? []) add(i, id);
                add(c, i);
            }
            const change = await this.commit(meta, new Tx(this), { purged: [...all.values()] });
            try {
                await this.compactNow(true);
            } catch (error) {
                this.purgePending = true;
                throw new LedgerError(
                    'purge-pending',
                    `The purge is done and the records are forgotten, but their bytes are still in the file: the rewrite failed (${message(error)}). compact(), or the next open, takes them out`,
                    { cause: error }
                );
            }
            return change;
        });
    }

    /**
     * A child collection's records by the parent they belong to, deleted ones included: `family` holds only current
     * children, and a purge must take the deleted ones too, or their old versions stay in the file. A record belongs to
     * the parent its last version with a parent names (a delete names none). One moved to another parent belongs to
     * that one, its versions from before the move too: they are the history of a record that lives on, so purging the
     * old parent leaves them, and purging the record itself forgets them.
     */
    private owners(c: number): Map<number, number[]> {
        const byParent = new Map<number, number[]>();
        for (const [id, versions] of this.records.get(c) ?? []) {
            let owner: number | null = null;
            for (let k = versions.length - 1; k >= 0 && owner === null; k--) owner = versions[k].p;
            if (owner === null) continue;
            const kids = byParent.get(owner);
            if (kids) kids.push(id);
            else byParent.set(owner, [id]);
        }
        return byParent;
    }

    // ── Compaction

    /** The blocks a compaction keeps, in the file's order, with each change record after its own; every body's checksum checked on the way. */
    private async *keptBlocks(dropDamaged: boolean): AsyncGenerator<Buffer> {
        const named = await this.namedIds();
        yield firstLine(this.base);
        type Item = { version: Version; ch: number; key: string; name: string };
        const blocks: Item[] = [];
        for (const [c, byId] of this.records) {
            const col = c === COLLECTIONS ? this.system : this.cols.get(c);
            for (const [i, versions] of byId) {
                for (const version of this.kept(col, i, versions, named))
                    blocks.push({ version, ch: version.ch, key: `${c}:${i}:${version.v}`, name: `${col?.name ?? `collection ${c}`} ${i} version ${version.v}` });
            }
        }
        blocks.sort((a, b) => a.version.offset - b.version.offset);
        /** A block's bytes, if its body is whole and passes its checksum. */
        const whole = async ({ offset, bodyAt, n, b }: { offset: number; bodyAt: number; n: number; b: number }): Promise<Buffer | null> => {
            const bytes = await this.storage.readAt(offset, bodyAt + n + 1 - offset);
            const body = bytes.subarray(bodyAt - offset, bodyAt - offset + n);
            return bytes.length === bodyAt + n + 1 - offset && bytes.at(-1) === NEWLINE && crc(body) === b ? bytes : null;
        };
        /** The block's bytes, its body checked; `null` when it fails and is dropped. */
        const copy = async (item: Item): Promise<Buffer | null> => {
            const bytes = await whole(item.version);
            if (bytes) return bytes;
            const { offset } = item.version;
            if (!dropDamaged) throw new LedgerError('damaged', `${item.name}: its body's checksum does not match; compact({ dropDamaged: true }) leaves it out`);
            this.log.error?.('Ledger DB: a damaged block was dropped by the compaction', { record: item.name, offset });
            return null;
        };
        const changes = this.order.map((id) => this.changes.get(id)!);
        let k = 0;
        for (const change of changes) {
            const mine: { item: Item; bytes: Buffer }[] = [];
            const orphans: Item[] = [];
            while (k < blocks.length && blocks[k].version.offset < change.offset) {
                const item = blocks[k++];
                if (item.ch !== change.id) {
                    orphans.push(item);
                    continue;
                }
                const bytes = await copy(item);
                if (bytes) mine.push({ item, bytes });
            }
            if (orphans.length) yield* this.recovered(orphans, change.a, copy);
            if (!mine.length && !change.x) continue;
            // The change record is checked like any block: copied as it is only when whole, else written again from its body.
            const record = mine.length === change.count ? await whole(change) : null;
            const body = record ? null : await this.changeBody(change.id);
            if (!record && !body) {
                if (!dropDamaged) throw new LedgerError('damaged', `Change ${change.id}'s record can't be read; compact({ dropDamaged: true }) keeps its records under a change of their own`);
                this.log.error?.("Ledger DB: a change record can't be read; its records are kept under a change of their own", { change: change.id, offset: change.offset });
                for (const { bytes } of mine) yield bytes;
                const records = mine.map(({ item }) => {
                    const [c, i, v] = item.key.split(':').map(Number);
                    return { c, i, v };
                });
                if (records.length) yield blockBytes({ c: CHANGES, i: this.nextId(), v: 1, p: null, t: 'json', a: change.a, x: false }, typedBytes({ records, recovered: true }));
                continue;
            }
            for (const { bytes } of mine) yield bytes;
            if (record) {
                yield record;
                continue;
            }
            if (!body) continue;
            const keep = new Set(mine.map(({ item }) => item.key));
            const kept = { ...body, records: body.records.filter((r) => keep.has(`${r.c}:${r.i}:${r.v}`)) };
            yield blockBytes({ c: CHANGES, i: change.id, v: 1, p: null, t: 'json', a: change.a, x: change.x }, typedBytes(kept));
        }
        if (k < blocks.length) yield* this.recovered(blocks.slice(k), this.changes.get(this.order.at(-1)!)?.a ?? 0, copy);
    }

    /** Blocks whose change can't be named, given a change of their own (`recovered`), so the order names it again. */
    private async *recovered(items: { key: string }[], a: number, copy: (item: any) => Promise<Buffer | null>): AsyncGenerator<Buffer> {
        const records: { c: number; i: number; v: number }[] = [];
        for (const item of items) {
            const bytes = await copy(item);
            if (!bytes) continue;
            yield bytes;
            const [c, i, v] = item.key.split(':').map(Number);
            records.push({ c, i, v });
        }
        if (records.length) yield blockBytes({ c: CHANGES, i: this.nextId(), v: 1, p: null, t: 'json', a, x: false }, typedBytes({ records, recovered: true }));
    }

    /**
     * The versions of a record a compaction keeps, by its collection's rule: a collection that keeps no history, none of
     * a deleted record; a rule by age, those replaced within the days (the newest always, unless it is a delete older
     * than the days: then nothing). A version whose change can't be named has no time, and is kept. With `named` (a
     * collection kept by another's versions, `keptBy`), a record no kept version names is let go whole.
     */
    private kept(col: Col | undefined, id: number, versions: Version[], named?: Map<number, Set<number> | null>): Version[] {
        const last = versions.at(-1)!;
        if (col?.history === 'none' && isDeleted(last)) return [];
        if (col && named?.has(col.n)) {
            const ids = named.get(col.n);
            if (ids && !ids.has(id)) return [];
        }
        const days = col ? historyDays(col.history) : null;
        if (days === null) return versions;
        const cutoff = Math.floor(this.now().getTime() / 1000) - this.base - days * 86_400;
        const timeOf = (version: Version): number | undefined => this.changes.get(version.ch)?.a;
        const lastAt = timeOf(last);
        if (isDeleted(last) && lastAt !== undefined && lastAt < cutoff) return [];
        return versions.filter((_version, k) => {
            if (k === versions.length - 1) return true;
            const replacedAt = timeOf(versions[k + 1]!);
            return replacedAt === undefined || replacedAt >= cutoff;
        });
    }

    /**
     * For each collection kept by another's versions (`keptBy`), the ids the versions a compaction keeps of that one name
     * in its field; `null` (keep every record) when one of those versions can't be read, or the collection isn't there.
     */
    private async namedIds(): Promise<Map<number, Set<number> | null>> {
        const out = new Map<number, Set<number> | null>();
        for (const col of this.cols.values()) {
            if (!col.keptBy) continue;
            const by = this.byName.get(col.keptBy.collection);
            if (!by) {
                out.set(col.n, null);
                continue;
            }
            const ids = new Set<number>();
            let readable = true;
            for (const [i, versions] of this.records.get(by.n) ?? []) {
                for (const version of this.kept(by, i, versions)) {
                    if (isDeleted(version) || version.t !== 'json') continue;
                    try {
                        const stored = await this.readStored(version);
                        const value = isPlain(stored) ? stored[col.keptBy.field] : undefined;
                        if (typeof value === 'number') ids.add(value);
                    } catch {
                        readable = false;
                    }
                }
            }
            out.set(col.n, readable ? ids : null);
        }
        return out;
    }

    /** The bytes a compaction would keep: by the rules of each collection, from the index (a collection kept by another's versions isn't counted out: that needs their bodies). */
    private wantedBytes(): number {
        let wanted = firstLine(this.base).length;
        const kept = new Map<number, number>();
        for (const [c, byId] of this.records) {
            const col = c === COLLECTIONS ? this.system : this.cols.get(c);
            for (const [i, all] of byId) {
                for (const version of this.kept(col, i, all)) {
                    wanted += version.bodyAt + version.n + 1 - version.offset;
                    kept.set(version.ch, (kept.get(version.ch) ?? 0) + 1);
                }
            }
        }
        for (const change of this.changes.values()) if (kept.has(change.id) || change.x) wanted += change.bodyAt + change.n + 1 - change.offset;
        return wanted;
    }

    wasteful(): boolean {
        const size = this.storage.size();
        if (size < (this.options.compactMinSize ?? 1 << 20)) return false;
        return size - this.wantedBytes() > size * (this.options.compactRatio ?? 1 / 3);
    }

    stats(options: { collections?: boolean } = {}): LedgerStats {
        const stats: LedgerStats = { size: this.storage.size(), wanted: this.wantedBytes(), purgePending: this.purgePending };
        if (options.collections) stats.collections = this.collectionStats();
        return stats;
    }

    /**
     * Rewrites the file to `.compact` and renames it in place, then reads it again. It runs in the write queue; reads
     * wait at `reads` from the start to the end, and it waits for those already running. A rewrite that fails leaves the
     * file and the state as they were.
     */
    async compactNow(dropDamaged: boolean): Promise<void> {
        const before = this.storage.size();
        let open!: () => void;
        this.gate = new Promise((resolve) => (open = resolve));
        try {
            if (this.reading) await new Promise<void>((resolve) => (this.idle = resolve));
            this.idle = null;
            await this.storage.rewrite(this.keptBlocks(dropDamaged));
            try {
                await this.build(await parseLog(this.storage));
            } catch (error) {
                // The file has moved but the state still points into the old one: writes stop until it is opened again.
                this.broken = error as Error;
                throw error;
            }
        } finally {
            this.gate = null;
            open();
        }
        this.purgePending = false;
        this.log.info?.('Ledger DB: compacted', { before, after: this.storage.size() });
    }

    snapshot(target: string | LedgerStorage): Promise<void> {
        return this.enqueue(async () => {
            const storage = typeof target === 'string' ? new FileStorage(target) : target;
            await storage.open();
            try {
                if (storage.size() > 0) throw new LedgerError('exists', 'A snapshot is written only where there is no file');
                await storage.rewrite(this.keptBlocks(false));
            } finally {
                await storage.close();
            }
        });
    }
}

// ─── The database ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A collection's documents, through MongoDB's calls. Reads see the change's own writes; writes go in the change. */
export class Collection<T = Document> {
    private readonly engine: Engine;
    private readonly name: string;
    private readonly meta: Meta | undefined;
    private readonly tx: Tx | null;

    /** @internal */
    constructor(engine: Engine, name: string, meta: Meta | undefined, tx: Tx | null) {
        this.engine = engine;
        this.name = name;
        this.meta = meta;
        this.tx = tx;
    }

    private col(tx?: Tx | null): Col | undefined {
        return (tx ?? this.tx)?.col(this.name) ?? this.engine.byName.get(this.name);
    }

    /** For a read: collection 0 is read as any (its records are the collections', by number: their versions and history), never written. */
    private readCol(): Col | undefined {
        return this.name === SYSTEM.name ? this.engine.system : this.col();
    }

    /** The collection for a write: made with no schema by its first write, when it isn't there. */
    private writable(tx: Tx): Col {
        const col = tx.col(this.name);
        if (col) return col;
        if (this.engine.declared.has(this.name) || this.name.startsWith('system.') || !this.name) throw new LedgerError('invalid', `A collection can't be named ${JSON.stringify(this.name)}`);
        const record: CollectionRecord = { name: this.name, kind: 'none', history: 'forever', load: 'start', parent: null, version: 0, schema: null };
        const made = colOf(this.engine.nextCollection(tx), record, undefined);
        tx.cols.set(this.name, made);
        tx.put(this.engine.system, made.n, record);
        return made;
    }

    private write<R>(build: (tx: Tx) => Promise<R>): Promise<R> {
        const tx = this.tx;
        if (!tx) return this.engine.run(this.meta, build).then(({ result }) => result);
        if (tx.sealed) return Promise.reject(sealedError());
        tx.pending++;
        return build(tx)
            .finally(() => tx.pending--)
            .then((result) => {
                if (tx.abandoned) throw new LedgerError('invalid', "This write wasn't awaited in its change's callback, so the change was refused: nothing is written");
                return result;
            });
    }

    /** A record in the file that can't be read (see `damage()`) is never written over: only `deleteOne` takes it. */
    private refuseUnreadable(tx: Tx, col: Col, id: number): void {
        if (!tx.staged(col, id) && this.engine.current(col, id))
            throw new LedgerError('damaged', `${this.name} ${id} is there but can't be read (see damage()); it isn't written over: delete it first`);
    }

    private async getIn(tx: Tx | null, col: Col, id: number): Promise<T | undefined> {
        const staged = tx?.staged(col, id);
        if (staged) return staged.value === null ? undefined : (copy(staged.value) as T);
        return (await this.engine.get(col, id)) as T | undefined;
    }

    /** Every record with its id: by id, not by the document's `_id`, which bytes don't have. */
    private async allIn(tx: Tx | null, col: Col): Promise<[number, T][]> {
        const ids = new Set(this.engine.ids(col));
        for (const op of tx?.ops.values() ?? []) if (op.col.n === col.n) ids.add(op.id);
        const out: [number, T][] = [];
        for (const id of ids) {
            const value = await this.getIn(tx, col, id);
            if (value !== undefined) out.push([id, value]);
        }
        return out;
    }

    /** A read: outside a change it waits for a compaction (`Engine.reads`); inside one it is in the write queue already. */
    private reads<R>(read: () => Promise<R>): Promise<R> {
        if (this.tx?.sealed) return Promise.reject(sealedError());
        return this.tx ? read() : this.engine.reads(read);
    }

    // ── Reading

    /** The document, or `undefined`. A copy. */
    get(id: number): Promise<T | undefined> {
        return this.reads(async () => {
            const col = this.readCol();
            return col ? this.getIn(this.tx, col, id) : undefined;
        });
    }

    /** The documents that match, as copies. */
    find(filter?: Filter<T>, options: FindOptions<T> = {}): Promise<T[]> {
        return this.reads(async () => {
            const col = this.readCol();
            if (!col) return [];
            let found = (await this.allIn(this.tx, col)).map(([, doc]) => doc).filter((doc) => matches(doc, filter));
            if (options.sort) found = found.sort(sorter(options.sort));
            const skip = options.skip ?? 0;
            return found.slice(skip, options.limit === undefined ? undefined : skip + options.limit);
        });
    }

    async findOne(filter?: Filter<T>): Promise<T | undefined> {
        return (await this.find(filter, { limit: 1 }))[0];
    }

    async count(filter?: Filter<T>): Promise<number> {
        return (await this.find(filter)).length;
    }

    /** The current documents' ids, in the order they were first written. */
    ids(): Promise<number[]> {
        return this.reads(async () => {
            const col = this.readCol();
            if (!col) return [];
            if (!this.tx) return this.engine.ids(col);
            return (await this.allIn(this.tx, col)).map(([id]) => id);
        });
    }

    /** The ids of the documents whose parent is `parentId`, from the index alone: no body is read. In no set order. */
    childIds(parentId: number): Promise<number[]> {
        if (this.tx) return this.children(parentId).then((docs) => docs.map((doc) => (doc as { _id: number })._id));
        return this.reads(async () => {
            const col = this.readCol();
            if (!col) return [];
            return [...(this.engine.family.get(col.n)?.get(parentId) ?? [])];
        });
    }

    /** The documents whose parent is `parentId` (a conversation's messages), found by the index. */
    children(parentId: number): Promise<T[]> {
        return this.reads(async () => {
            const col = this.readCol();
            if (!col) return [];
            const ids = new Set(this.engine.family.get(col.n)?.get(parentId) ?? []);
            for (const op of this.tx?.ops.values() ?? []) if (op.col.n === col.n) ids.add(op.id);
            const out: T[] = [];
            for (const id of ids) {
                const doc = await this.getIn(this.tx, col, id);
                if (doc !== undefined && col.parent && (doc as any)[col.parent.field] === parentId) out.push(doc);
            }
            return out;
        });
    }

    /** Every version, oldest first, with the change that wrote it and when. Versions that can't be read are left out. */
    history(id: number): Promise<HistoryEntry<T>[]> {
        return this.reads(async () => {
            const col = this.readCol();
            if (!col) return [];
            const out: HistoryEntry<T>[] = [];
            for (const version of this.engine.records.get(col.n)?.get(id) ?? []) {
                const value = isDeleted(version) ? null : await this.engine.readSafe(col, id, version);
                if (value === undefined) continue;
                const change = this.engine.changes.get(version.ch);
                out.push({ v: version.v, change: version.ch, at: change ? this.engine.at(change.a) : null, value: value as T | null });
            }
            return out;
        });
    }

    /** One version: the document, `null` when it was a delete, `undefined` when it isn't kept. */
    version(id: number, v: number): Promise<T | null | undefined> {
        return this.reads(async () => {
            const col = this.readCol();
            const version =
                col &&
                this.engine.records
                    .get(col.n)
                    ?.get(id)
                    ?.find((item) => item.v === v);
            if (!col || !version) return undefined;
            return isDeleted(version) ? null : ((await this.engine.readSafe(col, id, version)) as T | undefined);
        });
    }

    /**
     * The records' index entries, by id, a page at a time: the current ones (or the deleted, or one parent's children),
     * with their version, change, time and size. No body is read. The file as it is: a change's staged writes aren't seen.
     */
    entries(options: EntriesOptions = {}): Promise<VersionEntry[]> {
        return this.reads(async () => {
            const col = this.readCol();
            const byId = col && this.engine.records.get(col.n);
            if (!col || !byId) return [];
            const { after, before } = options;
            const ids = options.parent !== undefined ? (this.engine.family.get(col.n)?.get(options.parent) ?? []) : byId.keys();
            const picked: number[] = [];
            for (const id of ids) {
                if ((after !== undefined && id <= after) || (before !== undefined && id >= before)) continue;
                const now = byId.get(id)?.at(-1);
                if (!now || (options.parent === undefined && isDeleted(now) !== !!options.deleted)) continue;
                picked.push(id);
            }
            // Ids are mostly written in order, which the sort goes through in one pass.
            const order = options.order ?? 1;
            picked.sort((a, b) => order * (a - b));
            return picked.slice(0, options.limit).map((id) => this.engine.entryOf(id, byId.get(id)!.at(-1)!));
        });
    }

    /** Every version's index entry, oldest first: no body read. Empty when there is no such record (or it was purged). */
    versions(id: number): Promise<VersionEntry[]> {
        return this.reads(async () => {
            const col = this.readCol();
            if (!col) return [];
            return (this.engine.records.get(col.n)?.get(id) ?? []).map((version) => this.engine.entryOf(id, version));
        });
    }

    // ── Writing

    /** Adds a document; returns its `_id`. One with an `_id` already in the collection is refused. */
    insertOne(doc: NewDocument<T>): Promise<number> {
        return this.write(async (tx) => this.insertIn(tx, doc));
    }

    insertMany(docs: NewDocument<T>[]): Promise<number[]> {
        return this.write(async (tx) => {
            const ids: number[] = [];
            for (const doc of docs) ids.push(await this.insertIn(tx, doc));
            return ids;
        });
    }

    private async insertIn(tx: Tx, doc: unknown): Promise<number> {
        const col = this.writable(tx);
        const given = isPlain(doc) ? doc._id : undefined;
        const id = given === undefined ? this.engine.nextId() : this.engine.newGivenId(this.name, given);
        if ((await this.getIn(tx, col, id)) !== undefined) throw new LedgerError('exists', `${this.name} ${id} is already there`);
        this.refuseUnreadable(tx, col, id);
        tx.put(col, id, doc instanceof Uint8Array ? doc : { ...(doc as object), _id: id });
        return id;
    }

    /** A patch's fields replace the document's (`undefined` removes one); a function returns the new document. */
    updateOne(id: number, change: Partial<T> | ((doc: T) => T)): Promise<boolean> {
        return this.write(async (tx) => this.updateIn(tx, id, change));
    }

    updateMany(filter: Filter<T>, change: Partial<T> | ((doc: T) => T)): Promise<number> {
        return this.write(async (tx) => {
            const col = this.col(tx);
            if (!col) return 0;
            let count = 0;
            for (const [id, doc] of await this.allIn(tx, col)) if (matches(doc, filter) && (await this.updateIn(tx, id, change))) count++;
            return count;
        });
    }

    private async updateIn(tx: Tx, id: number, change: Partial<T> | ((doc: T) => T)): Promise<boolean> {
        const col = this.col(tx);
        const doc = col && (await this.getIn(tx, col, id));
        if (col && doc === undefined) this.refuseUnreadable(tx, col, id);
        if (!col || doc === undefined) return false;
        let next: unknown;
        if (typeof change === 'function') {
            next = change(copy(doc));
            // A bug in an updater (a lookup that came back empty) must not delete the record: deleting is deleteOne.
            if (next === null || next === undefined) throw new LedgerError('invalid', `${this.name} ${id}: the update gave ${String(next)}; delete with deleteOne`);
        } else {
            next = { ...(doc as object) };
            for (const [field, value] of Object.entries(change as object)) {
                if (value === undefined) delete (next as any)[field];
                else (next as any)[field] = value;
            }
        }
        tx.put(col, id, next);
        return true;
    }

    /** The whole document replaced. */
    replaceOne(id: number, doc: NewDocument<T>): Promise<boolean> {
        return this.write(async (tx) => {
            const col = this.col(tx);
            if (col && (await this.getIn(tx, col, id)) === undefined) this.refuseUnreadable(tx, col, id);
            if (!col || (await this.getIn(tx, col, id)) === undefined) return false;
            tx.put(col, id, doc instanceof Uint8Array ? doc : { ...(doc as object), _id: id });
            return true;
        });
    }

    /** Replaced if its `_id` is there, added if not; returns its `_id`. */
    upsert(doc: NewDocument<T>): Promise<number> {
        return this.write(async (tx) => {
            const col = this.writable(tx);
            if (doc instanceof Uint8Array) return this.insertIn(tx, doc); // bytes have no _id: always a new record
            const given = (doc as { _id?: unknown })._id;
            if (given !== undefined && !isCount(given)) throw new LedgerError('invalid', `${this.name}: an _id is a positive safe integer`);
            // Replacing a record is not making an id: only a new one is held to the 12 hours.
            if (given !== undefined && (await this.getIn(tx, col, given)) === undefined) this.refuseUnreadable(tx, col, given);
            const id = given === undefined ? this.engine.nextId() : (await this.getIn(tx, col, given)) !== undefined ? given : this.engine.newGivenId(this.name, given);
            tx.put(col, id, { ...(doc as object), _id: id });
            return id;
        });
    }

    /** Deletes it, and its children with it: a version with no body, undone like any change. */
    deleteOne(id: number): Promise<boolean> {
        return this.write(async (tx) => {
            const col = this.col(tx);
            // One that can't be read can still be deleted: that is how to be rid of it on purpose.
            if (!col || ((await this.getIn(tx, col, id)) === undefined && (tx.staged(col, id) || !this.engine.current(col, id)))) return false;
            await deleteWithChildren(this.engine, tx, col, id);
            return true;
        });
    }

    deleteMany(filter?: Filter<T>): Promise<number> {
        return this.write(async (tx) => {
            const col = this.col(tx);
            if (!col) return 0;
            const ids = (await this.allIn(tx, col)).filter(([, doc]) => matches(doc, filter)).map(([id]) => id);
            for (const id of ids) await deleteWithChildren(this.engine, tx, col, id);
            return ids.length;
        });
    }

    /** Writes version `v` again as the newest (a delete, if `v` was one). */
    revert(id: number, v: number): Promise<boolean> {
        return this.write(async (tx) => {
            const col = this.col(tx);
            const version =
                col &&
                this.engine.records
                    .get(col.n)
                    ?.get(id)
                    ?.find((item) => item.v === v);
            if (!col || !version) return false;
            if (isDeleted(version)) await deleteWithChildren(this.engine, tx, col, id);
            else tx.put(col, id, await this.engine.read(col, id, version), true);
            this.engine.keepParents(tx);
            return true;
        });
    }

    /** Forgets documents for real, their children with them: every version gone from the file. Its own change, never part of another. */
    async purge(ids: number[]): Promise<void> {
        if (this.tx) throw new LedgerError('invalid', 'A purge is a change of its own, not part of another');
        const col = this.col();
        if (!col) throw new LedgerError('not-found', `There is no collection ${this.name}`);
        await this.engine.purge(
            this.meta,
            ids.map((i) => ({ c: col.n, i }))
        );
    }
}

async function deleteWithChildren(engine: Engine, tx: Tx, col: Col, id: number): Promise<void> {
    tx.put(col, id, null);
    for (const child of [...engine.cols.values(), ...[...tx.cols.values()].filter((c): c is Col => !!c)]) {
        if (child.parent?.collection !== col.name) continue;
        const kids = new Set(engine.family.get(child.n)?.get(id) ?? []);
        for (const op of tx.ops.values()) if (op.col.n === child.n && op.value !== null && isPlain(op.value) && op.value[child.parent.field] === id) kids.add(op.id);
        for (const kid of kids) {
            const staged = tx.staged(child, kid);
            if (staged?.value === null) continue;
            if (staged && isPlain(staged.value) && staged.value[child.parent.field] !== id) continue;
            await deleteWithChildren(engine, tx, child, kid);
        }
    }
}

/** What a write takes: the document without its `_id` (one given is kept), or bytes, in a collection of bytes (`collection<Uint8Array>(name)`). */
export type NewDocument<T> = T extends Uint8Array ? Uint8Array : Omit<T, '_id'> & { _id?: number };

/** What a change's callback is given: the collections, with every call, inside the change. */
export interface ChangeScope {
    collection<T>(collection: CollectionDeclaration<T>): Collection<T>;
    /** `T` is the caller's word for what the collection holds: a collection made at run time has no type to check it by. */
    collection<T = Document>(name: string): Collection<T>;
}

export class LedgerDB {
    private readonly engine: Engine;
    private readonly meta: Meta | undefined;

    private constructor(engine: Engine, meta: Meta | undefined) {
        this.engine = engine;
        this.meta = meta;
    }

    /**
     * Opens the file (creating it), cuts back an unfinished change at its end, reads the headers, brings collection 0 in
     * step with the declarations and migrates current records, and compacts when it is worth it.
     */
    static async open(options: LedgerOptions): Promise<LedgerDB> {
        const engine = new Engine(options);
        try {
            await engine.open();
        } catch (error) {
            // A file that fails to open lets go of its lock, so it can be opened again once fixed.
            await engine.storage.close().catch(() => undefined);
            throw error;
        }
        return new LedgerDB(engine, undefined);
    }

    /** The same database, every write through it a change carrying `meta`. */
    as(meta: Meta): LedgerDB {
        if (!isPlain(meta)) throw new LedgerError('invalid', 'A change’s meta is a plain object');
        return new LedgerDB(this.engine, meta);
    }

    collection<T>(collection: CollectionDeclaration<T>): Collection<T>;
    collection<T = Document>(name: string): Collection<T>;
    collection(collection: string | CollectionDeclaration): Collection<any> {
        return new Collection(this.engine, nameOf(this.engine, collection), this.meta, null);
    }

    /** Several writes, one change: whole or not at all, in the write queue. Resolves with the change, or `null` when nothing changed. */
    async change(meta: Meta | undefined, build: (tx: ChangeScope) => unknown): Promise<ChangeInfo | null> {
        const engine = this.engine;
        const { change } = await engine.run(meta ?? this.meta, async (tx) => {
            await build({ collection: (collection: string | CollectionDeclaration) => new Collection(engine, nameOf(engine, collection), undefined, tx) } as ChangeScope);
        });
        return change;
    }

    // ── Changes

    undo(changeId: number): Promise<ChangeInfo> {
        return this.engine.undo(this.meta, changeId);
    }

    /**
     * The latest change still in effect that passes `test`, given its meta and the records it wrote (Jarvis: not the
     * server's, and not one of conversation records only).
     */
    latestUndoable(test?: UndoableTest): Promise<ChangeInfo | null> {
        return this.engine.reads(() => this.engine.latestUndoable(test));
    }

    getChange(id: number): Promise<ChangeInfo | undefined> {
        return this.engine.reads(() => this.engine.changeInfo(id));
    }

    /**
     * The changes, newest first. Time, `before` and `purges` are answered by the index before any body is read; a
     * record's changes (`collection` and `id`, in a collection that keeps its history) by its versions. Bodies read for a
     * listing aren't kept in the cache.
     */
    listChanges(options: ListChangesOptions = {}): Promise<ChangeInfo[]> {
        return this.engine.reads(async () => {
            const { order, changes } = this.engine;
            let start = order.length - 1;
            let below: number | undefined;
            if (options.before !== undefined) {
                const at = order.lastIndexOf(options.before);
                if (at === -1) below = options.before;
                else start = at - 1;
            }
            let only: Set<number> | null = null;
            const col = options.collection === undefined ? undefined : this.engine.byName.get(options.collection);
            if (col && options.id !== undefined && col.history !== 'none') {
                const versions = this.engine.records.get(col.n)?.get(options.id);
                if (versions) only = new Set(versions.map((version) => version.ch));
            }
            const out: ChangeInfo[] = [];
            for (let k = start; k >= 0 && (options.limit === undefined || out.length < options.limit); k--) {
                const id = order[k];
                const entry = changes.get(id)!;
                if (below !== undefined && id >= below) continue;
                if (options.purges && !entry.x) continue;
                if (only && !only.has(id)) continue;
                const at = this.engine.at(entry.a);
                if (options.since && at < options.since) continue;
                if (options.until && at > options.until) continue;
                const info = await this.engine.changeInfo(id, false);
                if (!info) continue;
                if (options.collection && !info.records.some((r) => r.collection === options.collection && (options.id === undefined || r.id === options.id))) continue;
                if (options.test && !options.test(info.meta)) continue;
                out.push(info);
            }
            return out;
        });
    }

    /** Called after each change, for each record. Returns the call that stops it. */
    watch(listener: (event: ChangeEvent) => void): () => void {
        this.engine.listeners.add(listener);
        return () => this.engine.listeners.delete(listener);
    }

    // ── Collections

    listCollections(): CollectionInfo[] {
        return [...this.engine.cols.values()]
            .sort((a, b) => a.n - b.n)
            .map((col) => ({
                n: col.n,
                name: col.name,
                kind: col.stored.kind,
                history: col.stored.history,
                load: col.stored.load,
                parent: col.stored.parent,
                version: col.stored.version,
                schema: col.stored.schema,
                ...(col.stored.info ? { info: copy(col.stored.info) } : {}),
                documents: this.engine.ids(col).length
            }));
    }

    /** Every version of a collection's record in collection 0, oldest first: its name, rules and schema as each change left them. */
    collectionHistory(name: string): Promise<CollectionVersion[]> {
        return this.engine.reads(async () => {
            const col = this.engine.byName.get(name);
            if (!col) return [];
            const out: CollectionVersion[] = [];
            for (const version of this.engine.records.get(COLLECTIONS)?.get(col.n) ?? []) {
                let record: CollectionRecord | null = null;
                if (!isDeleted(version)) {
                    try {
                        record = (await this.engine.readStored(version)) as CollectionRecord;
                    } catch (error) {
                        if (!unreadable(error)) throw error;
                        continue;
                    }
                }
                const change = this.engine.changes.get(version.ch);
                out.push({ v: version.v, change: version.ch, at: change ? this.engine.at(change.a) : null, record });
            }
            return out;
        });
    }

    /** Makes a collection while running; its schema (zod or JSON Schema) kept in the file as JSON Schema. */
    async createCollection(name: string, options: CollectionOptions = {}): Promise<ChangeInfo | null> {
        const { change } = await this.engine.run(this.meta, async (tx) => {
            if (!name || name.startsWith('system.')) throw new LedgerError('invalid', `A collection can't be named ${JSON.stringify(name)}`);
            if (tx.col(name) || this.engine.declared.has(name)) throw new LedgerError('exists', `${name} is already there`);
            const schema = schemaJson(options.schema, name);
            const record: CollectionRecord = {
                name,
                kind: schema === null ? 'none' : 'file',
                history: options.history ?? 'forever',
                load: options.load ?? 'start',
                parent: options.parent ?? null,
                version: schema === null ? 0 : 1,
                schema
            };
            const info = infoOf(options.info, name);
            if (info) record.info = info;
            const col = colOf(this.engine.nextCollection(tx), record, undefined);
            tx.cols.set(name, col);
            tx.put(this.engine.system, col.n, record);
        });
        return change;
    }

    /** A new version of its record: its number stays, so no block is touched. */
    async renameCollection(from: string, to: string): Promise<ChangeInfo | null> {
        const { change } = await this.engine.run(this.meta, async (tx) => {
            const col = this.undeclared(tx, from);
            if (!to || to.startsWith('system.')) throw new LedgerError('invalid', `A collection can't be named ${JSON.stringify(to)}`);
            if (tx.col(to) || this.engine.declared.has(to)) throw new LedgerError('exists', `${to} is already there`);
            const record = { ...col.stored, name: to };
            tx.cols.set(from, null);
            tx.cols.set(to, { ...colOf(col.n, record, undefined), current: col.current });
            tx.put(this.engine.system, col.n, record);
            for (const child of this.engine.cols.values()) {
                if (child.parent?.collection !== from || child.declared) continue;
                const childRecord = { ...child.stored, parent: { ...child.parent, collection: to } };
                tx.cols.set(child.name, { ...colOf(child.n, childRecord, undefined), current: child.current });
                tx.put(this.engine.system, child.n, childRecord);
            }
        });
        return change;
    }

    /**
     * A new version of its record: a schema set (its version raised; `migrate` the steps from the version before, as
     * data), removed (`schema: null`), or its history, load or parent. The current documents are carried to a new
     * schema in the same change, and checked by it.
     */
    async updateCollection(name: string, options: CollectionOptions & { migrate?: MigrationStep[] }): Promise<ChangeInfo | null> {
        const { change } = await this.engine.run(this.meta, async (tx) => {
            if (options.history !== undefined && !isHistoryRule(options.history)) throw new LedgerError('invalid', `${name}: history ${JSON.stringify(options.history)} isn't a rule`);
            if (tx.col(name)?.declared) return this.updateDeclaredHistory(tx, name, options);
            const col = this.undeclared(tx, name);
            const record: CollectionRecord = { ...col.stored };
            if (options.history) record.history = options.history;
            if (options.load) record.load = options.load;
            if (options.parent !== undefined) record.parent = options.parent;
            if (options.info !== undefined) {
                const info = infoOf(options.info, name);
                if (info) record.info = info;
                else delete record.info;
            }
            const reschema = options.schema !== undefined;
            if (reschema) {
                const schema = schemaJson(options.schema, name);
                // Removed, it keeps its migrations; set again, its version goes on from the highest used (in the record, or
                // by a version in the file), so the versions written at an older one are carried forward, not taken for the new one.
                if (schema === null) Object.assign(record, { kind: 'none', version: 0, schema: null });
                else {
                    let highest = Math.max(col.stored.version, ...Object.keys(col.stored.migrations ?? {}).map(Number));
                    for (const versions of this.engine.records.get(col.n)?.values() ?? []) for (const item of versions) highest = Math.max(highest, item.s);
                    const version = highest + 1;
                    record.kind = 'file';
                    record.version = version;
                    record.schema = schema;
                    record.migrations = { ...(col.stored.migrations ?? {}), [version]: checkSteps(options.migrate ?? []) };
                }
                if (!record.migrations) delete record.migrations;
            }
            const next = { ...colOf(col.n, record, undefined), current: record.load === 'start' ? (col.current ?? new Map()) : null };
            tx.cols.set(name, next);
            tx.put(this.engine.system, col.n, record);
            // A parent rule added or changed: the records already there are written again (as for a new schema), so their
            // headers name their parent, `children` finds them, and their parent can't be deleted from under them.
            const reparent = record.parent !== null && canonical(col.stored.parent) !== canonical(record.parent);
            if (!reschema && !reparent) return;
            for (const id of this.engine.ids(col)) {
                const now = this.engine.current(col, id)!;
                let value: unknown;
                try {
                    value = decodeDoc(next, id, await this.engine.readStored(now), now.s);
                } catch (error) {
                    throw new LedgerError('invalid', `${name} ${id} doesn't fit the new schema: ${message(error)}`, { cause: error });
                }
                tx.put(next, id, value, true);
            }
        });
        return change;
    }

    /** Every document deleted, and the collection with them, in one change: undone like any. */
    async dropCollection(name: string): Promise<ChangeInfo | null> {
        const { change } = await this.engine.run(this.meta, async (tx) => {
            const col = this.undeclared(tx, name);
            for (const id of this.engine.ids(col)) await deleteWithChildren(this.engine, tx, col, id);
            tx.cols.set(name, null);
            tx.put(this.engine.system, col.n, null);
        });
        return change;
    }

    /** The collection and every version of every document gone from the file. */
    async purgeCollection(name: string): Promise<ChangeInfo | null> {
        const col = this.engine.byName.get(name);
        if (!col) throw new LedgerError('not-found', `There is no collection ${name}`);
        if (col.declared) throw new LedgerError('declared', `${name} is declared by the code: change its declaration instead`);
        return this.engine.purge(this.meta, [{ c: COLLECTIONS, i: col.n }]);
    }

    /**
     * A collection the code declares with a rule by age (`{ days }`) has its days set at run time (a setting): only its
     * history, to another rule by age. Anything else of it is its declaration's. Like any change to a declared
     * collection, it isn't undone (the setting that set it is).
     */
    private updateDeclaredHistory(tx: Tx, name: string, options: CollectionOptions & { migrate?: MigrationStep[] }): void {
        const col = tx.col(name)!;
        const declaration = this.engine.declared.get(name)!;
        const others = Object.entries(options).filter(([key, value]) => key !== 'history' && value !== undefined);
        const days = options.history === undefined ? null : historyDays(options.history);
        if (others.length || days === null || historyDays(declaration.history ?? 'forever') === null)
            throw new LedgerError('declared', `${name} is declared by the code: only its days (history: { days }) are set at run time, when it is declared with days`);
        const record: CollectionRecord = { ...col.stored, history: { days } };
        if (canonical(record) === canonical(col.stored)) return;
        tx.cols.set(name, { ...colOf(col.n, record, declaration), current: col.current });
        tx.put(this.engine.system, col.n, record);
    }

    private undeclared(tx: Tx, name: string): Col {
        const col = tx.col(name);
        if (!col) throw new LedgerError('not-found', `There is no collection ${name}`);
        if (col.declared) throw new LedgerError('declared', `${name} is declared by the code: change its declaration instead`);
        return col;
    }

    // ── The file

    /** Rewrites the file with only what is wanted. A body that fails its checksum stops it, the file as it was, unless `dropDamaged`: then it is left out, and logged. */
    compact(options: { dropDamaged?: boolean } = {}): Promise<void> {
        return this.engine.enqueue(() => this.engine.compactNow(options.dropDamaged ?? false));
    }

    /** A compacted copy of the file written to `target` (for a backup), in the write queue: one consistent moment. */
    snapshot(target: string | LedgerStorage): Promise<void> {
        return this.engine.snapshot(target);
    }

    /**
     * The file's size, and how much of it is still wanted (the rest goes at the next compaction). `purgePending`: a
     * purge's rewrite failed, so purged bytes are still in the file until a compaction finishes. With `collections`, the
     * space and counts by collection, from the index (no body read).
     */
    stats(options: { collections?: boolean } = {}): LedgerStats {
        return this.engine.stats(options);
    }

    /**
     * What the database holds in memory, from the index (no body read): the records, versions and changes in the index
     * with an estimate of its bytes, and by collection the records held decoded with their bodies' size in the file.
     */
    memoryStats(): LedgerMemoryStats {
        return this.engine.memoryStats();
    }

    /** The damaged blocks found at the last open or compaction. */
    damage(): Damage[] {
        return copy(this.engine.damaged);
    }

    /** Waits for the writes in line, and closes the file. */
    close(): Promise<void> {
        return this.engine.enqueue(async () => {
            if (this.engine.closed) return; // closed already: closing "just in case" is fine
            this.engine.closed = true;
            await this.engine.storage.close();
        }, true);
    }
}

function nameOf(engine: Engine, collection: string | CollectionDeclaration): string {
    if (typeof collection === 'string') return collection;
    if (engine.declared.get(collection.name) !== collection) throw new LedgerError('not-found', `${collection.name} wasn't declared when the database was opened`);
    return collection.name;
}

function infoOf(info: CollectionOptions['info'], name: string): Record<string, unknown> | null {
    if (info === undefined || info === null) return null;
    if (!isPlain(info)) throw new LedgerError('invalid', `${name}: its info is a plain object`);
    try {
        toTyped(info); // what typed JSON can't carry is refused here, not when the change is written
    } catch (error) {
        throw new LedgerError('invalid', `${name}: its info: ${message(error)}`, { cause: error });
    }
    return copy(info);
}

function schemaJson(schema: CollectionOptions['schema'], name: string): unknown {
    if (schema === undefined || schema === null) return null;
    const json = schema instanceof z.ZodType ? jsonSchemaOf(schema, name) : schema;
    schemaFromJson(json, 'the schema'); // it must be usable
    return json;
}

/** A collection's read calls only. */
export type CollectionReader<T = Document> = Pick<Collection<T>, 'get' | 'find' | 'findOne' | 'count' | 'ids' | 'childIds' | 'children' | 'history' | 'version' | 'entries' | 'versions'>;

/**
 * The database's read calls only, for what must never write (a viewer, a report). A `LedgerDB` is one; given as this
 * type, a write call doesn't compile.
 */
export interface LedgerReader {
    collection<T = Document>(name: string): CollectionReader<T>;
    listCollections(): CollectionInfo[];
    collectionHistory(name: string): Promise<CollectionVersion[]>;
    getChange(id: number): Promise<ChangeInfo | undefined>;
    listChanges(options?: ListChangesOptions): Promise<ChangeInfo[]>;
    stats(options?: { collections?: boolean }): LedgerStats;
    damage(): Damage[];
}
