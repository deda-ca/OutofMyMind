/**
 * Ledger DB (docs/ledger-db.md): one file, written a change at a time, every version kept.
 *
 * A change appends its blocks and then its change record, in one write and one `fdatasync`; nothing is ever written
 * over, so a crash can only leave an unfinished change at the end, which the next open cuts back. The start reads the
 * headers only. Collections are used through handles with MongoDB's names; every write is a change, whole or not at
 * all, with the caller's meta (any object, or none), and can be undone.
 */
import { CHANGES, COLLECTIONS, FIRST_COLLECTION, NEWLINE, blockBytes, crc, firstLine, isCount, isDeleted, type BodyType } from './block.ts';
import {
    checkSteps,
    colOf,
    decodeDoc,
    encodeDoc,
    idMaker,
    jsonSchemaOf,
    matches,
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
    clock?: () => Date;
    log?: LedgerLog;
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
    documents: number;
}

export interface CollectionOptions {
    /** A zod schema or JSON Schema, kept in the file as JSON Schema. None: anything. */
    schema?: z.ZodType | object | null;
    history?: HistoryRule;
    load?: LoadRule;
    parent?: ParentRule | null;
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
}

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

function copy<T>(value: T): T {
    return structuredClone(value);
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
    /** Change records' bodies, read once. */
    bodies = new Map<number, ChangeBody>();
    private queue: Promise<unknown> = Promise.resolve();
    private lastId = 0;
    private broken: Error | null = null;
    closed = false;
    /** While a compaction moves the file, reads wait. */
    private gate: Promise<void> | null = null;
    private reading = 0;
    private idle: (() => void) | null = null;

    constructor(options: LedgerOptions) {
        this.options = options;
        this.storage = typeof options.storage === 'string' ? new FileStorage(options.storage) : options.storage;
        this.log = options.log ?? {};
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
        const parsed = await parseLog(this.storage);
        await this.build(parsed); // a schema newer than the code throws here, before anything is written
        if (parsed.end < this.storage.size()) {
            this.log.warn?.('Ledger DB: an unfinished change at the end of the file was cut back', { bytes: this.storage.size() - parsed.end });
            await this.storage.truncate(parsed.end);
        }
        if (parsed.base === null) {
            this.base = Math.floor(this.now().getTime() / 1000);
            await this.storage.append(firstLine(this.base));
        }
        for (const damage of parsed.damaged) this.log.error?.('Ledger DB: a damaged block was left out', { ...damage });
        if (parsed.orphans) this.log.warn?.("Ledger DB: blocks whose change can't be named stand on their own", { count: parsed.orphans });
        await this.syncCollections();
        if (parsed.purgedBytes > 0)
            await this.compactNow(true); // a purge's compaction that a crash stopped: it must finish
        else if (!parsed.damaged.length && this.wasteful()) {
            try {
                await this.compactNow(false);
            } catch (error) {
                this.log.error?.('Ledger DB: the compaction at open stopped, and the file is as it was', { error: message(error) });
            }
        }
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

    /** A body, read from the file and checked. `inside`: a compaction's own read, which doesn't wait for it. */
    async readBody(version: { bodyAt: number; n: number; b: number }, inside = false): Promise<Buffer> {
        while (this.gate && !inside) await this.gate;
        this.reading++;
        try {
            return await bodyOf((at, length) => this.storage.readAt(at, length), version);
        } finally {
            if (--this.reading === 0) this.idle?.();
        }
    }

    /** A version's stored value (typed JSON, without `_id`, or bytes). */
    async readStored(version: Version, inside = false): Promise<unknown> {
        return bodyValue(version.t, await this.readBody(version, inside));
    }

    async read(col: Col, id: number, version: Version, inside = false): Promise<unknown> {
        return decodeDoc(col, id, await this.readStored(version, inside), version.s);
    }

    /** As `read`, but a version that can't be read is logged and comes back `undefined`. */
    async readSafe(col: Col, id: number, version: Version): Promise<unknown> {
        try {
            return await this.read(col, id, version);
        } catch (error) {
            this.log.error?.("Ledger DB: a record can't be read, and is left out", { collection: col.name, id, v: version.v, error: message(error) });
            return undefined;
        }
    }

    async changeBody(id: number, inside = false): Promise<ChangeBody | undefined> {
        const cached = this.bodies.get(id);
        if (cached) return cached;
        const entry = this.changes.get(id);
        if (!entry) return undefined;
        try {
            const body = toChangeBody(parseTyped(await this.readBody(entry, inside)));
            if (typeof body === 'string') throw new Error(body);
            this.bodies.set(id, body);
            return body;
        } catch (error) {
            this.log.error?.("Ledger DB: a change record can't be read", { change: id, error: message(error) });
            return undefined;
        }
    }

    at(a: number): Date {
        return new Date((this.base + a) * 1000);
    }

    async changeInfo(id: number): Promise<ChangeInfo | undefined> {
        const entry = this.changes.get(id);
        const body = await this.changeBody(id);
        if (!entry || !body) return undefined;
        const name = (c: number) => (c === COLLECTIONS ? SYSTEM.name : (this.cols.get(c)?.name ?? `(collection ${c})`));
        const info: ChangeInfo = { id, at: this.at(entry.a), records: body.records.map((r) => ({ collection: name(r.c), id: r.i, v: r.v })) };
        if (body.meta !== undefined) info.meta = body.meta as Meta;
        if (body.undoes !== undefined) info.undoes = body.undoes;
        if (body.purged) info.purged = body.purged.map((p) => ({ collection: name(p.c), id: p.i }));
        return info;
    }

    // ── Writing

    enqueue<T>(task: () => Promise<T>): Promise<T> {
        const run = this.queue.then(() => {
            if (this.closed) throw new LedgerError('closed', 'The database is closed');
            if (this.broken) throw new LedgerError('broken', `A write failed and couldn't be taken back; open the file again: ${this.broken.message}`);
            return task();
        });
        this.queue = run.catch(() => undefined);
        return run;
    }

    /** Runs `build` in the write queue, then writes what it staged as one change. */
    run<R>(meta: Meta | undefined, build: (tx: Tx) => Promise<R>): Promise<{ result: R; change: ChangeInfo | null }> {
        return this.enqueue(async () => {
            const tx = new Tx(this);
            const result = await build(tx);
            return { result, change: await this.commit(meta, tx) };
        });
    }

    nextId(): number {
        let id = this.newId();
        if (!isCount(id)) throw new LedgerError('invalid', `The id maker gave ${id}, which is not an id`);
        if (id <= this.lastId) id = this.lastId + 1;
        this.lastId = id;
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
            if (!op.force && now && !isDeleted(now) && now.t === encoded.t && now.n === encoded.body.length && now.b === crc(encoded.body)) continue;
            writes.push({ op, from, ...encoded, s: op.col.n === COLLECTIONS ? 1 : op.col.version });
        }
        if (!writes.length && !extra.purged?.length) return null;
        this.checkFamily(tx, writes, extra.purged ?? []);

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
        this.bodies.set(id, body);
        this.order.push(id);
        const events: ChangeEvent[] = writes
            .filter((w) => w.op.col.n !== COLLECTIONS)
            .map((w) => ({ change: id, collection: w.op.col.name, id: w.op.id, from: w.from, to: w.from + 1, deleted: w.op.value === null }));
        for (const { c, i } of extra.purged ?? []) {
            const col = c === COLLECTIONS ? undefined : this.cols.get(c);
            if (col) events.push({ change: id, collection: col.name, id: i, from: this.records.get(c)?.get(i)?.at(-1)?.v ?? 0, to: 0, deleted: true, purged: true });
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

    private addChild(c: number, parent: number, id: number): void {
        let byParent = this.family.get(c);
        if (!byParent) this.family.set(c, (byParent = new Map()));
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

    /** Builds the run-time state from a read of the file: the collections, the children, and the records held decoded. */
    async build(parsed: Parsed): Promise<void> {
        this.base = parsed.base ?? this.base;
        this.records = parsed.records;
        this.changes = parsed.changes;
        this.order = parsed.order;
        this.damaged = parsed.damaged;
        this.bodies = new Map();
        this.cols = new Map();
        this.byName = new Map();
        this.family = new Map();
        for (const id of parsed.order) this.lastId = Math.max(this.lastId, id);
        for (const [n, stored] of parsed.collections) {
            const col = colOf(n, stored, this.declared.get(stored.name));
            this.cols.set(n, col);
            this.byName.set(col.name, col);
        }
        for (const [c, byId] of this.records) {
            const col = this.cols.get(c);
            for (const [id, versions] of byId) {
                this.lastId = Math.max(this.lastId, id);
                const now = versions.at(-1)!;
                if (!col || isDeleted(now)) continue;
                if (now.p !== null) this.addChild(c, now.p, id);
                if (!col.current) continue;
                try {
                    col.current.set(id, await this.read(col, id, now, true));
                } catch (error) {
                    if (col.strict) throw new LedgerError('damaged', `${col.name} ${id} can't be read: ${message(error)}`, { cause: error });
                    this.log.error?.("Ledger DB: a record can't be read, and is left out", { collection: col.name, id, v: now.v, error: message(error) });
                }
            }
        }
    }

    /** Collection 0 brought in step with the declarations, and current records migrated: one change, with no meta. */
    private async syncCollections(): Promise<void> {
        const tx = new Tx(this);
        let next = this.nextCollection(tx);
        for (const declaration of this.declared.values()) {
            const wanted = recordOf(declaration);
            const col = this.byName.get(declaration.name);
            if (!col) {
                tx.cols.set(wanted.name, colOf(next, wanted, declaration));
                tx.put(this.system, next++, wanted);
                continue;
            }
            if (canonical(col.stored) !== canonical(wanted)) tx.put(this.system, col.n, wanted);
            if (col.kind !== 'code') continue;
            for (const [id, versions] of this.records.get(col.n) ?? []) {
                const now = versions.at(-1)!;
                if (isDeleted(now) || now.s >= col.version) continue;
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
                if (now.v !== record.v) {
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
                if (isCollection) this.stageCollectionUndo(tx, changeId, record.i, value as CollectionRecord | null);
                else tx.put(col, record.i, value, true);
            }
            if (!tx.ops.size) throw new LedgerError('not-undoable', `Change ${changeId} changed only collections that keep no history`);
            return (await this.commit(meta, tx, { undoes: changeId }))!;
        });
    }

    private stageCollectionUndo(tx: Tx, changeId: number, n: number, before: CollectionRecord | null): void {
        const now = this.cols.get(n)?.stored ?? null;
        const name = now?.name ?? before?.name;
        if ((name && this.declared.has(name)) || (before?.name && this.declared.has(before.name))) throw new LedgerError('not-undoable', `Change ${changeId} changed ${name}, which the code declares`);
        if (now && before && (now.kind !== before.kind || now.version !== before.version)) throw new LedgerError('not-undoable', `Change ${changeId} changed ${name}'s schema, which isn't undone`);
        if (before) {
            const col = colOf(n, before, undefined);
            if (now) tx.cols.set(now.name, null);
            tx.cols.set(before.name, col);
        } else if (now) tx.cols.set(now.name, null);
        tx.put(this.system, n, before, true);
    }

    /** The latest change still in effect whose meta passes `test`: undos are skipped, a redo counts as the change it brought back. */
    async latestUndoable(test?: (meta: Meta | undefined) => boolean): Promise<ChangeInfo | null> {
        const undone = new Set<number>();
        for (let k = this.order.length - 1; k >= 0; k--) {
            const id = this.order[k];
            const entry = this.changes.get(id)!;
            const body = await this.changeBody(id);
            if (!body) continue;
            if (body.undoes !== undefined) undone.add(body.undoes);
            if (entry.x || undone.has(id)) continue;
            if (test && !test(body.meta as Meta | undefined)) continue;
            if (!body.records.some((r) => r.c !== COLLECTIONS && this.cols.get(r.c) && this.cols.get(r.c)!.history !== 'none')) continue; // nothing in it to undo
            let depth = 0;
            for (let undoes = body.undoes; undoes !== undefined; undoes = (await this.changeBody(undoes))?.undoes) depth++;
            if (depth % 2 === 1) continue; // an undo
            return (await this.changeInfo(id)) ?? null;
        }
        return null;
    }

    /** Forgets records for real, their children with them: every version gone from queries at once, and from the file by a compaction before this resolves. */
    purge(meta: Meta | undefined, targets: { c: number; i: number }[]): Promise<ChangeInfo> {
        return this.enqueue(async () => {
            const all = new Map<string, { c: number; i: number }>();
            const add = (c: number, i: number) => {
                if (all.has(`${c}:${i}`)) return;
                all.set(`${c}:${i}`, { c, i });
                const col = this.cols.get(c);
                if (!col) return;
                for (const child of this.cols.values()) {
                    if (child.parent?.collection !== col.name) continue;
                    for (const kid of this.family.get(child.n)?.get(i) ?? []) add(child.n, kid);
                }
            };
            for (const { c, i } of targets) {
                if (!this.records.get(c)?.has(i)) throw new LedgerError('not-found', `${c === COLLECTIONS ? 'collection' : (this.cols.get(c)?.name ?? c)} ${i} isn't there`);
                if (c === COLLECTIONS) for (const id of this.records.get(i)?.keys() ?? []) add(i, id);
                add(c, i);
            }
            const change = await this.commit(meta, new Tx(this), { purged: [...all.values()] });
            await this.compactNow(true);
            return change!;
        });
    }

    // ── Compaction

    /** The blocks a compaction keeps, in the file's order, with each change record after its own; every body's checksum checked on the way. */
    private async *keptBlocks(dropDamaged: boolean): AsyncGenerator<Buffer> {
        yield firstLine(this.base);
        type Item = { version: Version; ch: number; key: string; name: string };
        const blocks: Item[] = [];
        for (const [c, byId] of this.records) {
            const col = c === COLLECTIONS ? this.system : this.cols.get(c);
            for (const [i, versions] of byId) {
                const last = versions.at(-1)!;
                if (col?.history === 'none' && isDeleted(last)) continue;
                for (const version of versions) blocks.push({ version, ch: version.ch, key: `${c}:${i}:${version.v}`, name: `${col?.name ?? `collection ${c}`} ${i} version ${version.v}` });
            }
        }
        blocks.sort((a, b) => a.version.offset - b.version.offset);
        /** The block's bytes, its body checked; `null` when it fails and is dropped. */
        const copy = async (item: Item): Promise<Buffer | null> => {
            const { offset, bodyAt, n, b } = item.version;
            const bytes = await this.storage.readAt(offset, bodyAt + n + 1 - offset);
            const body = bytes.subarray(bodyAt - offset, bodyAt - offset + n);
            if (bytes.length === bodyAt + n + 1 - offset && bytes.at(-1) === NEWLINE && crc(body) === b) return bytes;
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
            for (const { bytes } of mine) yield bytes;
            if (mine.length === change.count) {
                yield await this.storage.readAt(change.offset, change.bodyAt + change.n + 1 - change.offset);
                continue;
            }
            const body = await this.changeBody(change.id, true);
            if (!body) throw new LedgerError('damaged', `Change ${change.id}'s record can't be read: compact after fixing it`);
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

    private wantedBytes(): number {
        let wanted = firstLine(this.base).length;
        const kept = new Map<number, number>();
        for (const [c, byId] of this.records) {
            const col = c === COLLECTIONS ? this.system : this.cols.get(c);
            for (const versions of byId.values()) {
                if (col?.history === 'none' && isDeleted(versions.at(-1)!)) continue;
                for (const version of versions) {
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

    stats(): { size: number; wanted: number } {
        return { size: this.storage.size(), wanted: this.wantedBytes() };
    }

    /** Rewrites the file to `.compact` and renames it in place; reads wait while it does. Then reads it again. */
    async compactNow(dropDamaged: boolean): Promise<void> {
        const before = this.storage.size();
        let open!: () => void;
        this.gate = new Promise((resolve) => (open = resolve));
        try {
            if (this.reading) await new Promise<void>((resolve) => (this.idle = resolve));
            this.idle = null;
            await this.storage.rewrite(this.keptBlocks(dropDamaged));
            await this.build(await parseLog(this.storage));
        } finally {
            this.gate = null;
            open();
        }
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
        if (this.tx) return build(this.tx);
        return this.engine.run(this.meta, build).then(({ result }) => result);
    }

    private async getIn(tx: Tx | null, col: Col, id: number): Promise<T | undefined> {
        const staged = tx?.staged(col, id);
        if (staged) return staged.value === null ? undefined : (copy(staged.value) as T);
        return (await this.engine.get(col, id)) as T | undefined;
    }

    private async allIn(tx: Tx | null, col: Col): Promise<T[]> {
        const ids = new Set(this.engine.ids(col));
        for (const op of tx?.ops.values() ?? []) if (op.col.n === col.n) ids.add(op.id);
        const out: T[] = [];
        for (const id of ids) {
            const value = await this.getIn(tx, col, id);
            if (value !== undefined) out.push(value);
        }
        return out;
    }

    // ── Reading

    /** The document, or `undefined`. A copy. */
    async get(id: number): Promise<T | undefined> {
        const col = this.col();
        return col ? this.getIn(this.tx, col, id) : undefined;
    }

    /** The documents that match, as copies. */
    async find(filter?: Filter<T>, options: FindOptions<T> = {}): Promise<T[]> {
        const col = this.col();
        if (!col) return [];
        let found = (await this.allIn(this.tx, col)).filter((doc) => matches(doc, filter));
        if (options.sort) found = found.sort(sorter(options.sort));
        const skip = options.skip ?? 0;
        return found.slice(skip, options.limit === undefined ? undefined : skip + options.limit);
    }

    async findOne(filter?: Filter<T>): Promise<T | undefined> {
        return (await this.find(filter, { limit: 1 }))[0];
    }

    async count(filter?: Filter<T>): Promise<number> {
        return (await this.find(filter)).length;
    }

    /** The current documents' ids, in the order they were first written. */
    async ids(): Promise<number[]> {
        const col = this.col();
        if (!col) return [];
        if (!this.tx) return this.engine.ids(col);
        return (await this.allIn(this.tx, col)).map((doc) => (doc as any)._id);
    }

    /** The documents whose parent is `parentId` (a conversation's messages), found by the index. */
    async children(parentId: number): Promise<T[]> {
        const col = this.col();
        if (!col) return [];
        const ids = new Set(this.engine.family.get(col.n)?.get(parentId) ?? []);
        for (const op of this.tx?.ops.values() ?? []) if (op.col.n === col.n) ids.add(op.id);
        const out: T[] = [];
        for (const id of ids) {
            const doc = await this.getIn(this.tx, col, id);
            if (doc !== undefined && col.parent && (doc as any)[col.parent.field] === parentId) out.push(doc);
        }
        return out;
    }

    /** Every version, oldest first, with the change that wrote it and when. Versions that can't be read are left out. */
    async history(id: number): Promise<HistoryEntry<T>[]> {
        const col = this.col();
        if (!col) return [];
        const out: HistoryEntry<T>[] = [];
        for (const version of this.engine.records.get(col.n)?.get(id) ?? []) {
            const value = isDeleted(version) ? null : await this.engine.readSafe(col, id, version);
            if (value === undefined) continue;
            const change = this.engine.changes.get(version.ch);
            out.push({ v: version.v, change: version.ch, at: change ? this.engine.at(change.a) : null, value: value as T | null });
        }
        return out;
    }

    /** One version: the document, `null` when it was a delete, `undefined` when it isn't kept. */
    async version(id: number, v: number): Promise<T | null | undefined> {
        const col = this.col();
        const version =
            col &&
            this.engine.records
                .get(col.n)
                ?.get(id)
                ?.find((item) => item.v === v);
        if (!col || !version) return undefined;
        return isDeleted(version) ? null : ((await this.engine.readSafe(col, id, version)) as T | undefined);
    }

    // ── Writing

    /** Adds a document; returns its `_id`. One with an `_id` already in the collection is refused. */
    insertOne(doc: Omit<T, '_id'> & { _id?: number }): Promise<number> {
        return this.write(async (tx) => this.insertIn(tx, doc));
    }

    insertMany(docs: (Omit<T, '_id'> & { _id?: number })[]): Promise<number[]> {
        return this.write(async (tx) => {
            const ids: number[] = [];
            for (const doc of docs) ids.push(await this.insertIn(tx, doc));
            return ids;
        });
    }

    private async insertIn(tx: Tx, doc: unknown): Promise<number> {
        const col = this.writable(tx);
        const given = isPlain(doc) ? doc._id : undefined;
        if (given !== undefined && !isCount(given)) throw new LedgerError('invalid', `${this.name}: an _id is a positive safe integer`);
        const id = given ?? this.engine.nextId();
        if ((await this.getIn(tx, col, id)) !== undefined) throw new LedgerError('exists', `${this.name} ${id} is already there`);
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
            for (const doc of (await this.allIn(tx, col)).filter((item) => matches(item, filter))) if (await this.updateIn(tx, (doc as any)._id, change)) count++;
            return count;
        });
    }

    private async updateIn(tx: Tx, id: number, change: Partial<T> | ((doc: T) => T)): Promise<boolean> {
        const col = this.col(tx);
        const doc = col && (await this.getIn(tx, col, id));
        if (!col || doc === undefined) return false;
        let next: unknown;
        if (typeof change === 'function') next = change(copy(doc));
        else {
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
    replaceOne(id: number, doc: Omit<T, '_id'> & { _id?: number }): Promise<boolean> {
        return this.write(async (tx) => {
            const col = this.col(tx);
            if (!col || (await this.getIn(tx, col, id)) === undefined) return false;
            tx.put(col, id, { ...(doc as object), _id: id });
            return true;
        });
    }

    /** Replaced if its `_id` is there, added if not; returns its `_id`. */
    upsert(doc: Omit<T, '_id'> & { _id?: number }): Promise<number> {
        return this.write(async (tx) => {
            const col = this.writable(tx);
            const given = (doc as any)._id;
            if (given !== undefined && !isCount(given)) throw new LedgerError('invalid', `${this.name}: an _id is a positive safe integer`);
            const id = given ?? this.engine.nextId();
            tx.put(col, id, { ...(doc as object), _id: id });
            return id;
        });
    }

    /** Deletes it, and its children with it: a version with no body, undone like any change. */
    deleteOne(id: number): Promise<boolean> {
        return this.write(async (tx) => {
            const col = this.col(tx);
            if (!col || (await this.getIn(tx, col, id)) === undefined) return false;
            await deleteWithChildren(this.engine, tx, col, id);
            return true;
        });
    }

    deleteMany(filter?: Filter<T>): Promise<number> {
        return this.write(async (tx) => {
            const col = this.col(tx);
            if (!col) return 0;
            const docs = (await this.allIn(tx, col)).filter((doc) => matches(doc, filter));
            for (const doc of docs) await deleteWithChildren(this.engine, tx, col, idOf(doc));
            return docs.length;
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

function idOf(doc: unknown): number {
    return (doc as any)._id;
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

/** What a change's callback is given: the collections, with every call, inside the change. */
export interface ChangeScope {
    collection<T>(collection: CollectionDeclaration<T>): Collection<T>;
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
        await engine.open();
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

    /** The latest change still in effect whose meta passes `test` (Jarvis: not the server's). */
    latestUndoable(test?: (meta: Meta | undefined) => boolean): Promise<ChangeInfo | null> {
        return this.engine.latestUndoable(test);
    }

    getChange(id: number): Promise<ChangeInfo | undefined> {
        return this.engine.changeInfo(id);
    }

    /** The changes, newest first. */
    async listChanges(options: ListChangesOptions = {}): Promise<ChangeInfo[]> {
        const out: ChangeInfo[] = [];
        for (let k = this.engine.order.length - 1; k >= 0 && (options.limit === undefined || out.length < options.limit); k--) {
            const info = await this.engine.changeInfo(this.engine.order[k]);
            if (!info) continue;
            if (options.since && info.at < options.since) continue;
            if (options.until && info.at > options.until) continue;
            if (options.collection && !info.records.some((r) => r.collection === options.collection && (options.id === undefined || r.id === options.id))) continue;
            if (options.test && !options.test(info.meta)) continue;
            out.push(info);
        }
        return out;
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
                documents: this.engine.ids(col).length
            }));
    }

    /** Makes a collection while running; its schema (zod or JSON Schema) kept in the file as JSON Schema. */
    async createCollection(name: string, options: CollectionOptions = {}): Promise<void> {
        await this.engine.run(this.meta, async (tx) => {
            if (!name || name.startsWith('system.')) throw new LedgerError('invalid', `A collection can't be named ${JSON.stringify(name)}`);
            if (tx.col(name) || this.engine.declared.has(name)) throw new LedgerError('exists', `${name} is already there`);
            const schema = schemaJson(options.schema);
            const record: CollectionRecord = {
                name,
                kind: schema === null ? 'none' : 'file',
                history: options.history ?? 'forever',
                load: options.load ?? 'start',
                parent: options.parent ?? null,
                version: schema === null ? 0 : 1,
                schema
            };
            const col = colOf(this.engine.nextCollection(tx), record, undefined);
            tx.cols.set(name, col);
            tx.put(this.engine.system, col.n, record);
        });
    }

    /** A new version of its record: its number stays, so no block is touched. */
    async renameCollection(from: string, to: string): Promise<void> {
        await this.engine.run(this.meta, async (tx) => {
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
    }

    /**
     * A new version of its record: a schema set (its version raised; `migrate` the steps from the version before, as
     * data), removed (`schema: null`), or its history, load or parent. The current documents are carried to a new
     * schema in the same change, and checked by it.
     */
    async updateCollection(name: string, options: CollectionOptions & { migrate?: MigrationStep[] }): Promise<void> {
        await this.engine.run(this.meta, async (tx) => {
            const col = this.undeclared(tx, name);
            const record: CollectionRecord = { ...col.stored };
            if (options.history) record.history = options.history;
            if (options.load) record.load = options.load;
            if (options.parent !== undefined) record.parent = options.parent;
            const reschema = options.schema !== undefined;
            if (reschema) {
                const schema = schemaJson(options.schema);
                if (schema === null) Object.assign(record, { kind: 'none', version: 0, schema: null, migrations: undefined });
                else {
                    const version = col.stored.version + 1;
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
            if (!reschema) return;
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
    }

    /** Every document deleted, and the collection with them, in one change: undone like any. */
    async dropCollection(name: string): Promise<void> {
        await this.engine.run(this.meta, async (tx) => {
            const col = this.undeclared(tx, name);
            for (const id of this.engine.ids(col)) await deleteWithChildren(this.engine, tx, col, id);
            tx.cols.set(name, null);
            tx.put(this.engine.system, col.n, null);
        });
    }

    /** The collection and every version of every document gone from the file. */
    async purgeCollection(name: string): Promise<void> {
        const col = this.engine.byName.get(name);
        if (!col) throw new LedgerError('not-found', `There is no collection ${name}`);
        if (col.declared) throw new LedgerError('declared', `${name} is declared by the code: change its declaration instead`);
        await this.engine.purge(this.meta, [{ c: COLLECTIONS, i: col.n }]);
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

    /** The file's size, and how much of it is still wanted (the rest goes at the next compaction). */
    stats(): { size: number; wanted: number } {
        return this.engine.stats();
    }

    /** The damaged blocks found at the last open or compaction. */
    damage(): Damage[] {
        return copy(this.engine.damaged);
    }

    /** Waits for the writes in line, and closes the file. */
    close(): Promise<void> {
        return this.engine.enqueue(async () => {
            this.engine.closed = true;
            await this.engine.storage.close();
        });
    }
}

function nameOf(engine: Engine, collection: string | CollectionDeclaration): string {
    if (typeof collection === 'string') return collection;
    if (engine.declared.get(collection.name) !== collection) throw new LedgerError('not-found', `${collection.name} wasn't declared when the database was opened`);
    return collection.name;
}

function schemaJson(schema: CollectionOptions['schema']): unknown {
    if (schema === undefined || schema === null) return null;
    const json = schema instanceof z.ZodType ? jsonSchemaOf(schema) : schema;
    schemaFromJson(json, 'the schema'); // it must be usable
    return json;
}
