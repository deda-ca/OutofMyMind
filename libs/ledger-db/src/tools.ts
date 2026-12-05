/**
 * Dump, load and check (docs/ledger-db.md, "Reading and fixing it by hand"): plain functions over a file, with nothing
 * open. A dump is plain JSON: each body as it is in the file (typed JSON, bytes as `{"$bytes": base64}`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { CHANGES, COLLECTIONS, FORMAT, FORMAT_VERSION, blockBytes, firstLine, isDeleted } from './block.ts';
import { colOf, decodeDoc, type CollectionDeclaration } from './collection.ts';
import { LedgerError, message } from './errors.ts';
import { Engine, Tx, type LedgerLog, type Meta } from './ledger-db.ts';
import { bodyOf, parseLog, toChangeBody, toCollection, type ChangeBody, type CollectionRecord, type Damage, type ParseOptions, type Parsed, type Version } from './log.ts';
import { FileStorage, MemoryStorage, syncFolder, type LedgerStorage } from './storage.ts';
import { fromTyped } from './typed-json.ts';

export interface PlainDump {
    format: typeof FORMAT;
    version: number;
    history: false;
    /** A document whose body is damaged has `doc: null` and `damaged`: fixed or taken out before a load, which refuses it. */
    collections: (CollectionRecord & { n: number; documents: { id: number; v: number; s: number; doc: unknown; damaged?: string }[] })[];
}

export interface DumpBlock {
    c: number;
    i: number;
    v: number;
    p?: number;
    t?: 'bytes';
    /** The body as stored; `null`: a deleted version, or a damaged one (`damaged`). */
    doc: unknown;
    /** Why its body can't be read: fixed or taken out before a load, which refuses it. */
    damaged?: string;
}

export interface HistoryDump {
    format: typeof FORMAT;
    version: number;
    history: true;
    base: number;
    /**
     * Every change, in the file's order, with the blocks it wrote (collection 0's among them). A change record that
     * can't be read has `body: null` and `damaged`; versions whose change can't be named come under a change of their
     * own, its body `{ records, recovered: true }`, as compaction gives them.
     */
    changes: { id: number; a: number; x?: true; body: unknown; blocks: DumpBlock[]; damaged?: string }[];
}

export type LedgerDump = PlainDump | HistoryDump;

export interface LoadOptions {
    /** Declarations: their schemas check every record, and their migrations carry it forward. */
    collections?: CollectionDeclaration<any>[];
    newId?: () => number;
    clock?: () => Date;
    log?: LedgerLog;
    /** With a path: how long to wait for the file's lock (ms; 5000), as `LedgerOptions.lockWait`. */
    lockWait?: number;
    /** The meta of the changes the load writes (as `LedgerOptions.systemMeta`). */
    systemMeta?: Meta;
}

type Source = string | Buffer | LedgerStorage;

/** A path is opened read only, without the lock: a file the server has open can still be dumped or checked. A change it is writing at that moment reads as an unfinished end. */
async function withStorage<T>(source: Source, use: (storage: LedgerStorage, parsed: Parsed) => Promise<T>, parse: ParseOptions = {}): Promise<T> {
    const storage = typeof source === 'string' ? new FileStorage(source, { readOnly: true }) : Buffer.isBuffer(source) ? new MemoryStorage(source) : source;
    await storage.open();
    try {
        return await use(storage, await parseLog(storage, parse));
    } finally {
        if (typeof source === 'string') await storage.close();
    }
}

async function stored(storage: LedgerStorage, version: { bodyAt: number; n: number; b: number; t: 'json' | 'bytes' }): Promise<unknown> {
    const body = await bodyOf((at, length) => storage.readAt(at, length), version);
    return version.t === 'bytes' ? { $bytes: body.toString('base64') } : JSON.parse(body.toString('utf8'));
}

/**
 * The file as JSON, read only (nothing is written; an unfinished end is left out). `repairFirstLine`: a first line that
 * fails its checksum is read past (as `LedgerOptions.repairFirstLine`), so a file damaged there can still be dumped.
 */
export async function dump(source: Source, options: { history?: boolean; repairFirstLine?: true | { base: number } } = {}): Promise<LedgerDump> {
    const repair = options.repairFirstLine;
    return withStorage(
        source,
        async (storage, parsed) => {
            if (options.history) {
                const byChange = new Map<number, { version: Version; c: number; i: number }[]>();
                for (const [c, byId] of parsed.records)
                    for (const [i, versions] of byId) for (const version of versions) byChange.set(version.ch, [...(byChange.get(version.ch) ?? []), { version, c, i }]);
                const blocksOf = async (items: { version: Version; c: number; i: number }[]): Promise<DumpBlock[]> => {
                    const blocks: DumpBlock[] = [];
                    for (const { version, c, i } of items.sort((a, b) => a.version.offset - b.version.offset)) {
                        const block: DumpBlock = { c, i, v: version.v, doc: null };
                        if (!isDeleted(version)) {
                            try {
                                block.doc = await stored(storage, version);
                            } catch (error) {
                                block.damaged = message(error);
                            }
                        }
                        if (version.p !== null) block.p = version.p;
                        if (version.t === 'bytes') block.t = 'bytes';
                        blocks.push(block);
                    }
                    return blocks;
                };
                // Versions whose change can't be named (its record damaged): each run of them, in the file's order, is given
                // a change of its own, so nothing the file holds is left out of the dump.
                const orphans = (byChange.get(0) ?? []).sort((a, b) => a.version.offset - b.version.offset);
                let spare = Math.max(0, ...parsed.order, ...[...parsed.records.values()].flatMap((byId) => [...byId.keys()])) + 1;
                const changes: HistoryDump['changes'] = [];
                let a = 0;
                const recovered = async (before: number) => {
                    const run: typeof orphans = [];
                    while (orphans.length && orphans[0].version.offset < before) run.push(orphans.shift()!);
                    if (!run.length) return;
                    const blocks = await blocksOf(run);
                    changes.push({ id: spare++, a, body: { records: blocks.map(({ c, i, v }) => ({ c, i, v })), recovered: true }, blocks });
                };
                for (const id of parsed.order) {
                    const entry = parsed.changes.get(id)!;
                    await recovered(entry.offset);
                    const change: HistoryDump['changes'][number] = { id, a: entry.a, body: null, blocks: await blocksOf(byChange.get(id) ?? []) };
                    try {
                        change.body = await stored(storage, { ...entry, t: 'json' });
                    } catch (error) {
                        change.damaged = message(error);
                    }
                    if (entry.x) change.x = true;
                    changes.push(change);
                    a = entry.a;
                }
                await recovered(Infinity);
                return { format: FORMAT, version: FORMAT_VERSION, history: true, base: parsed.base ?? 0, changes };
            }
            const collections: PlainDump['collections'] = [];
            for (const [n, record] of [...parsed.collections].sort(([a], [b]) => a - b)) {
                const documents: PlainDump['collections'][number]['documents'] = [];
                for (const [id, versions] of parsed.records.get(n) ?? []) {
                    const now = versions.at(-1)!;
                    if (isDeleted(now)) continue;
                    try {
                        documents.push({ id, v: now.v, s: now.s, doc: await stored(storage, now) });
                    } catch (error) {
                        documents.push({ id, v: now.v, s: now.s, doc: null, damaged: message(error) });
                    }
                }
                collections.push({ n, ...record, documents });
            }
            return { format: FORMAT, version: FORMAT_VERSION, history: false, collections };
        },
        repair ? { repairFirstLine: repair === true ? {} : repair } : {}
    );
}

/** A stored body (as a dump has it) back to its value: typed JSON, or bytes. */
function valueOf(doc: unknown, t?: 'bytes'): unknown {
    if (t === 'bytes') return new Uint8Array(Buffer.from((doc as { $bytes: string }).$bytes, 'base64'));
    return fromTyped(doc);
}

/**
 * A dump back into a new file. A plain dump becomes one change (its history is gone); a dump with history is written
 * back change by change, as it was. Every record goes through its declared schema (and migrations) first: one that
 * fails stops the load, and no record is written.
 */
export async function load(source: LedgerDump, target: string | LedgerStorage, options: LoadOptions = {}): Promise<{ records: number }> {
    if (typeof target !== 'string') return loadInto(source, target, options);
    // Into a file beside it, renamed into place only once whole and checked: a load that fails leaves nothing behind, and
    // can be tried again. The target's lock is held throughout.
    const existed = await fs.promises.stat(target).then(
        () => true,
        () => false
    );
    const holder = new FileStorage(target, { log: options.log, lockWait: options.lockWait });
    await holder.open(); // a file open elsewhere is refused (`locked`)
    const temp = `${target}.load`;
    let done = false;
    try {
        if (holder.size() > 0) throw new LedgerError('exists', 'load writes a new file only');
        await fs.promises.rm(temp, { force: true });
        const result = await loadInto(source, new FileStorage(temp, { log: options.log, lockWait: options.lockWait }), options);
        await fs.promises.rename(temp, target);
        await syncFolder(path.dirname(target));
        done = true;
        return result;
    } finally {
        await holder.close();
        if (!done) {
            await fs.promises.rm(temp, { force: true });
            if (!existed) await fs.promises.rm(target, { force: true });
        }
    }
}

async function loadInto(source: LedgerDump, storage: LedgerStorage, options: LoadOptions): Promise<{ records: number }> {
    await storage.open(); // takes the file's lock: a file open elsewhere is refused (`locked`)
    if (storage.size() > 0) {
        await storage.close();
        throw new LedgerError('exists', 'load writes a new file only');
    }
    if (!source.history) {
        await storage.close();
        return { records: await loadPlain(source, storage, options) };
    }
    let records = 0;
    try {
        const declared = new Map((options.collections ?? []).map((declaration) => [declaration.name, declaration]));
        const names = new Map<number, CollectionRecord>();
        const schemaAt = new Map<number, number>();
        const chunks: Buffer[] = [firstLine(source.base)];
        for (const change of source.changes) {
            if (change.damaged !== undefined) throw new LedgerError('damaged', `change ${change.id} is marked damaged in the dump (${change.damaged}): fix its body, or take it out, then load`);
            const marked = change.blocks.find((block) => block.damaged !== undefined);
            if (marked)
                throw new LedgerError('damaged', `collection ${marked.c} record ${marked.i} version ${marked.v} is marked damaged in the dump (${marked.damaged}): fix it, or take it out, then load`);
            const body = toChangeBody(fromTyped(change.body));
            if (typeof body === 'string') throw new LedgerError('invalid', `change ${change.id}: ${body}`);
            for (const block of change.blocks) {
                const deleted = block.doc === null;
                if (block.c === COLLECTIONS && !deleted) {
                    const record = toCollection(fromTyped(block.doc));
                    if (typeof record === 'string') throw new LedgerError('invalid', `collection ${block.i}: ${record}`);
                    names.set(block.i, record);
                    schemaAt.set(block.i, record.version);
                }
                const record = names.get(block.c);
                const declaration = record && declared.get(record.name);
                if (block.c !== COLLECTIONS && !deleted && declaration && record) {
                    try {
                        decodeDoc(colOf(block.c, record, declaration), block.i, valueOf(block.doc, block.t), schemaAt.get(block.c) ?? 0);
                    } catch (error) {
                        throw new LedgerError('invalid', `${record.name} ${block.i} version ${block.v} is not valid: ${message(error)}`, { cause: error });
                    }
                }
                if (block.c !== COLLECTIONS) records++;
                const bytes = deleted ? Buffer.alloc(0) : block.t === 'bytes' ? Buffer.from((block.doc as { $bytes: string }).$bytes, 'base64') : Buffer.from(JSON.stringify(block.doc));
                chunks.push(blockBytes({ c: block.c, i: block.i, v: block.v, p: block.p ?? null, t: block.t ?? 'json', a: null, x: false }, bytes));
            }
            chunks.push(blockBytes({ c: CHANGES, i: change.id, v: 1, p: null, t: 'json', a: change.a, x: !!change.x }, Buffer.from(JSON.stringify(change.body))));
        }
        await storage.append(Buffer.concat(chunks));
    } finally {
        await storage.close();
    }
    const engine = new Engine({ ...options, storage }); // checks what was written, and brings collection 0 in step
    try {
        await engine.open();
    } finally {
        await engine.storage.close();
    }
    return { records };
}

async function loadPlain(source: PlainDump, storage: LedgerStorage, options: LoadOptions): Promise<number> {
    const engine = new Engine({ ...options, storage });
    let count = 0;
    try {
        await engine.open();
        await engine.enqueue(async () => {
            const tx = new Tx(engine);
            for (const collection of source.collections) {
                const { n: _n, documents, ...record } = collection;
                let col = tx.col(record.name);
                if (!col) {
                    const checked = toCollection(record);
                    if (typeof checked === 'string') throw new LedgerError('invalid', `${record.name}: ${checked}`);
                    col = colOf(engine.nextCollection(tx), checked, undefined);
                    tx.cols.set(record.name, col);
                    tx.put(engine.system, col.n, checked);
                }
                for (const { id, s, doc, damaged } of documents) {
                    if (damaged !== undefined) throw new LedgerError('damaged', `${record.name} ${id} is marked damaged in the dump (${damaged}): fix it, or take it out, then load`);
                    let value: unknown;
                    try {
                        value = decodeDoc(col, id, valueOf(doc, isBytes(doc) ? 'bytes' : undefined), s);
                    } catch (error) {
                        throw new LedgerError('invalid', `${record.name} ${id} is not valid: ${message(error)}`, { cause: error });
                    }
                    tx.put(col, id, value, true);
                    count++;
                }
            }
            await engine.commit(options.systemMeta, tx);
        });
    } finally {
        engine.closed = true;
        await engine.storage.close();
    }
    return count;
}

function isBytes(doc: unknown): boolean {
    return typeof doc === 'object' && doc !== null && Object.keys(doc).length === 1 && typeof (doc as { $bytes?: unknown }).$bytes === 'string';
}

export interface CheckReport {
    size: number;
    blocks: number;
    changes: number;
    /** Headers found damaged, and bodies whose checksum fails. */
    damaged: Damage[];
    /** Bytes of an unfinished change at the end (cut back at the next open). */
    unfinished: number;
    orphans: number;
    collections: { n: number; name: string; documents: number; deleted: number; versions: number; currentBytes: number; historyBytes: number }[];
    /** Current records their schemas refuse: the code's (given its declarations), or the file's JSON Schema. */
    invalid: { collection: string; id: number; v: number; reason: string }[];
}

/** Every header and body checked, unfinished changes, and the space each collection takes, without writing. */
export async function check(source: Source, options: { collections?: CollectionDeclaration<any>[] } = {}): Promise<CheckReport> {
    // A damaged first line is reported and read past: a check says what is wrong, it doesn't stop at it (its base time
    // only gives the changes' times, which a check doesn't report).
    return withStorage(
        source,
        async (storage, parsed) => {
            const declared = new Map((options.collections ?? []).map((declaration) => [declaration.name, declaration]));
            const damaged = [...parsed.damaged];
            // A block the parse already found damaged (the last change's, since recovery keeps it) is said once.
            const known = new Set(parsed.damaged.map((item) => item.offset));
            const addDamage = (offset: number, reason: string) => {
                if (!known.has(offset)) damaged.push({ offset, reason });
            };
            const invalid: CheckReport['invalid'] = [];
            const read = (at: number, length: number) => storage.readAt(at, length);
            for (const change of parsed.changes.values()) {
                try {
                    const body = toChangeBody(fromTyped(JSON.parse((await bodyOf(read, change)).toString('utf8'))));
                    if (typeof body === 'string') throw new Error(body);
                } catch (error) {
                    addDamage(change.offset, `change ${change.id}: ${message(error)}`);
                }
            }
            const collections: CheckReport['collections'] = [];
            for (const n of [...new Set([...parsed.collections.keys(), ...parsed.records.keys()])].sort((a, b) => a - b)) {
                const record = parsed.collections.get(n);
                const name = n === COLLECTIONS ? 'system.collection' : (record?.name ?? `(collection ${n}, not described)`);
                const report = { n, name, documents: 0, deleted: 0, versions: 0, currentBytes: 0, historyBytes: 0 };
                let col: ReturnType<typeof colOf> | undefined;
                try {
                    if (record && n !== COLLECTIONS) col = colOf(n, record, declared.get(record.name));
                } catch (error) {
                    invalid.push({ collection: name, id: 0, v: 0, reason: message(error) });
                }
                for (const [id, versions] of parsed.records.get(n) ?? []) {
                    const now = versions.at(-1)!;
                    report.versions += versions.length;
                    if (isDeleted(now)) report.deleted++;
                    else report.documents++;
                    for (const version of versions) {
                        const bytes = version.bodyAt + version.n + 1 - version.offset;
                        if (version === now) report.currentBytes += bytes;
                        else report.historyBytes += bytes;
                        let body: Buffer;
                        try {
                            body = await bodyOf(read, version);
                        } catch (error) {
                            addDamage(version.offset, `${name} ${id} version ${version.v}: ${message(error)}`);
                            continue;
                        }
                        if (version !== now || isDeleted(now) || !col || (!col.schema && !col.migrates)) continue;
                        try {
                            decodeDoc(col, id, version.t === 'bytes' ? new Uint8Array(body) : fromTyped(JSON.parse(body.toString('utf8'))), version.s);
                        } catch (error) {
                            invalid.push({ collection: name, id, v: version.v, reason: message(error) });
                        }
                    }
                }
                collections.push(report);
            }
            return {
                size: parsed.size,
                blocks: parsed.blocks,
                changes: parsed.order.length,
                damaged,
                unfinished: parsed.size - parsed.end,
                orphans: parsed.orphans,
                collections,
                invalid
            };
        },
        { repairFirstLine: { base: 0 } }
    );
}

export type { ChangeBody };
