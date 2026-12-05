/**
 * Reading the file into an index (docs/ledger-db.md, "Reading the blocks" and "What the order says").
 *
 * The headers are read and the bodies jumped over. A block belongs to the next change record after it; a body was
 * written at the schema version its collection's record had at that place; its time is its change's. Read in full: the
 * collections' records (collection 0), a purge's change record, and the last change, so its damage is found.
 */
import { CHANGES, COLLECTIONS, MAX_HEADER, NEWLINE, crc, isDeleted, isFirstLineStart, isId, lineIntact, readFirstLine, readHeader, timeOfId, type BodyType, type Header } from './block.ts';
import { LedgerError, message } from './errors.ts';
import type { LedgerStorage } from './storage.ts';
import { isPlain, parseTyped } from './typed-json.ts';

/**
 * How long a collection keeps old versions: all (`forever`), none, or those replaced within the last `days` (each
 * record's newest always kept). Let go of by compaction.
 */
export type HistoryRule = 'forever' | 'none' | { days: number };

/** The days a rule keeps old versions for, or `null` for a rule that isn't by age. */
export function historyDays(rule: HistoryRule): number | null {
    return typeof rule === 'object' ? rule.days : null;
}

/** Whether a value is a history rule the package knows. */
export function isHistoryRule(rule: unknown): rule is HistoryRule {
    if (rule === 'forever' || rule === 'none') return true;
    return isPlain(rule) && Object.keys(rule).length === 1 && Number.isSafeInteger(rule.days) && (rule.days as number) >= 1;
}

/**
 * A collection whose records are kept only while a version of another collection names them, by a field holding the
 * record's id (a file's content, kept while a version of the file points to it). A compaction drops the rest.
 */
export interface KeptBy {
    collection: string;
    field: string;
}
export type LoadRule = 'start' | 'demand';
/** Where a collection's schema is: in the code's declaration, in the file (JSON Schema), or nowhere. */
export type SchemaKind = 'code' | 'file' | 'none';

/** The field holding a record's parent, and the collection the parent is in. */
export interface ParentRule {
    field: string;
    collection: string;
}

/** A step of a migration kept in the file, for a collection kept in the file. */
export type MigrationStep = { rename: [string, string] } | { add: { field: string; value: unknown } } | { drop: string };

/** A record of collection 0: one collection, as the file describes it. Its id is the collection's number. */
export interface CollectionRecord {
    name: string;
    kind: SchemaKind;
    history: HistoryRule;
    load: LoadRule;
    parent: ParentRule | null;
    /** The schema's version; 0 with no schema. */
    version: number;
    /** The stored record's shape as JSON Schema; `null` with no schema. */
    schema: unknown;
    /** A collection kept in the file: the steps to each version, by version. */
    migrations?: Record<string, MigrationStep[]>;
    /** The caller's own words about the collection (a description, a noun, notes per field): kept, never read by the package. */
    info?: Record<string, unknown>;
    /** Its records are kept only while a version of that collection names them (`KeptBy`). */
    keptBy?: KeptBy;
}

/** One version a change wrote. */
export interface ChangeRecordEntry {
    c: number;
    i: number;
    v: number;
}

/** The body of a change record (collection 1). */
export interface ChangeBody {
    meta?: unknown;
    records: ChangeRecordEntry[];
    undoes?: number;
    purged?: { c: number; i: number }[];
    /** Made by a compaction for blocks whose change record was damaged. */
    recovered?: true;
}

/** Where a version is, from the index. */
export interface Version {
    v: number;
    /** Its change's id; 0 when the change can't be named (its change record was damaged). */
    ch: number;
    /** The schema version its body was written at (0: no schema). */
    s: number;
    p: number | null;
    t: BodyType;
    offset: number;
    bodyAt: number;
    n: number;
    b: number;
}

export interface ChangeEntry {
    id: number;
    /** Seconds since the file's base. */
    a: number;
    x: boolean;
    offset: number;
    bodyAt: number;
    n: number;
    b: number;
    /** The blocks it was written with. */
    count: number;
}

export interface Damage {
    offset: number;
    reason: string;
}

export interface Parsed {
    /** `null`: an empty file (or one cut before its first line was whole). */
    base: number | null;
    size: number;
    /** The end of the last whole change: past it is an unfinished change, cut back at open. */
    end: number;
    blocks: number;
    records: Map<number, Map<number, Version[]>>;
    collections: Map<number, CollectionRecord>;
    changes: Map<number, ChangeEntry>;
    order: number[];
    damaged: Damage[];
    /** Versions whose change can't be named. */
    orphans: number;
    /** Bytes of records purged but still in the file (a crash before the purge's compaction). */
    purgedBytes: number;
    /** The first line failed its checksum and was read past: it is the bytes before `readFrom`, the first whole block. */
    firstLineDamaged?: { readFrom: number };
}

const CHUNK = MAX_HEADER + 1;
const SMALL = 8 * 1024;

/** Reads lines and bodies through a buffer, so headers close together cost one read. */
export class Reader {
    private buffer: Buffer = Buffer.alloc(0);
    private at = 0;
    private readonly storage: LedgerStorage;
    readonly size: number;

    constructor(storage: LedgerStorage, size = storage.size()) {
        this.storage = storage;
        this.size = size;
    }

    /** The bytes from `offset` to the next newline (without it), or `null` when there is none within a header's length. */
    async line(offset: number): Promise<Buffer | null> {
        // A small read first, so a header next to a large body costs little; a long header gets a second, larger one.
        for (const length of [SMALL, CHUNK]) {
            const start = offset - this.at;
            if (start < 0 || start >= this.buffer.length || (this.buffer.indexOf(NEWLINE, start) === -1 && this.at + this.buffer.length < this.size && this.buffer.length - start < length)) {
                this.buffer = await this.storage.readAt(offset, length);
                this.at = offset;
            }
            const from = offset - this.at;
            const newline = this.buffer.indexOf(NEWLINE, from);
            if (newline !== -1) return this.buffer.subarray(from, newline);
            if (this.at + this.buffer.length >= this.size) return null;
        }
        return null;
    }

    async bytes(offset: number, length: number): Promise<Buffer> {
        const start = offset - this.at;
        if (start >= 0 && start + length <= this.buffer.length) return this.buffer.subarray(start, start + length);
        return this.storage.readAt(offset, length);
    }

    /** The next offset at or after `from` where a line starting `{"c":` begins, or -1. */
    async nextCandidate(from: number): Promise<number> {
        const pattern = Buffer.from('\n{"c":');
        for (let at = Math.max(0, from - 1); at < this.size; at += CHUNK - pattern.length) {
            const chunk = await this.storage.readAt(at, CHUNK);
            const found = chunk.indexOf(pattern);
            if (found !== -1) return at + found + 1;
            if (chunk.length < CHUNK) return -1;
        }
        return -1;
    }
}

/** A block read: its header, where it is, and where the next begins. */
export interface ReadBlock {
    h: Header;
    offset: number;
    bodyAt: number;
    end: number;
}

/** The block at `offset`, or why there is none: `cut` when the file ends inside it. */
export async function blockAt(reader: Reader, offset: number): Promise<ReadBlock | { reason: string; cut?: true }> {
    const line = await reader.line(offset);
    if (!line) return reader.size - offset < CHUNK ? { reason: 'cut short', cut: true } : { reason: 'no header' };
    const h = readHeader(line);
    if (typeof h === 'string') return { reason: h };
    const bodyAt = offset + line.length + 1;
    const end = bodyAt + h.n + 1;
    if (end > reader.size) return { reason: 'cut short', cut: true };
    return { h, offset, bodyAt, end };
}

/** A body, its CRC and its newline checked. Throws `damaged`. */
export async function bodyOf(read: (offset: number, length: number) => Promise<Buffer>, at: { bodyAt: number; n: number; b: number }): Promise<Buffer> {
    const bytes = await read(at.bodyAt, at.n + 1);
    if (bytes.length !== at.n + 1 || bytes[at.n] !== NEWLINE) throw new LedgerError('damaged', 'its body is cut short');
    const body = bytes.subarray(0, at.n);
    if (crc(body) !== at.b) throw new LedgerError('damaged', "its body's checksum does not match");
    return body;
}

/** A JSON body as a value (typed JSON), or bytes. */
export function bodyValue(t: BodyType, body: Buffer): unknown {
    return t === 'bytes' ? new Uint8Array(body) : parseTyped(body);
}

/**
 * A damaged first line's base time, from the first change: when its id was made, less its `a`. Refused if that isn't
 * a time this file could have: before this package existed (ids from a counter give 2020), or in the future.
 */
function guessBase(parsed: Parsed): number {
    const first = parsed.order.length ? parsed.changes.get(parsed.order[0]) : undefined;
    const guess = first ? Math.floor(timeOfId(first.id) / 1000) - first.a : NaN;
    if (!(guess >= Date.UTC(2026, 0, 1) / 1000 && guess <= Date.now() / 1000 + 86_400)) {
        throw new LedgerError('format', "The first line is damaged and its base time can't be guessed from the changes: give it, repairFirstLine: { base }");
    }
    return guess;
}

/** The next block past damage at `from`: a header whose CRC matches, and a body that matches its own. */
async function resync(reader: Reader, from: number): Promise<number> {
    let at = from + 1;
    for (;;) {
        const candidate = await reader.nextCandidate(at);
        if (candidate === -1) return -1;
        const found = await blockAt(reader, candidate);
        if ('h' in found) {
            try {
                await bodyOf((offset, length) => reader.bytes(offset, length), { bodyAt: found.bodyAt, n: found.h.n, b: found.h.b });
                return candidate;
            } catch {
                // not a block: a header's look-alike inside a body
            }
        }
        at = candidate + 1;
    }
}

interface Group {
    blocks: { block: ReadBlock; s: number; collection?: CollectionRecord }[];
    bad: Damage[];
    change: ReadBlock | null;
}

/** Reads the file into an index. */
/**
 * `repairFirstLine`: a first line that fails its checksum (one flipped bit makes every block after it unreachable) is
 * read past, to the first whole block, with the base time given, or guessed from the first change: its id says when it
 * was made (`idMaker`), and its `a` how long after the base. Without it, such a file is refused (`format`).
 */
export interface ParseOptions {
    repairFirstLine?: { base?: number };
}

export async function parseLog(storage: LedgerStorage, options: ParseOptions = {}): Promise<Parsed> {
    const size = storage.size();
    const parsed: Parsed = { base: null, size, end: 0, blocks: 0, records: new Map(), collections: new Map(), changes: new Map(), order: [], damaged: [], orphans: 0, purgedBytes: 0 };
    if (size === 0) return parsed;
    const reader = new Reader(storage, size);
    const first = await reader.line(0);
    if (!first) {
        // A crash while the file was made: its first line never finished. Only bytes that begin that line are taken for one.
        if (size < CHUNK && isFirstLineStart(await storage.readAt(0, size))) return parsed;
        throw new LedgerError('format', 'Not a Ledger DB file');
    }
    try {
        parsed.base = readFirstLine(first);
        parsed.end = first.length + 1;
    } catch (error) {
        // Only a line that fails its own checksum is damage; one that passes is a file of another kind, or a newer format.
        if (!options.repairFirstLine || lineIntact(first)) throw error;
        const next = await resync(reader, 0);
        if (next === -1) throw error;
        parsed.firstLineDamaged = { readFrom: next };
        parsed.base = options.repairFirstLine.base ?? null;
        parsed.end = next;
        parsed.damaged.push({ offset: 0, reason: `the first line is damaged (${message(error)}); read past, from the block at ${next}` });
    }

    /** The schema version each collection is at, at the place being read. */
    const schemaAt = new Map<number, number>();
    let group: Group = { blocks: [], bad: [], change: null };
    let last: Group | null = null;
    let offset = parsed.end;
    /** Damage with no block after it: an unfinished change, or the last change record's header damaged. */
    let unreadable = -1;

    while (offset < size) {
        const found = await blockAt(reader, offset);
        if (!('h' in found)) {
            if (found.cut) break; // the end, cut short: an unfinished change
            group.bad.push({ offset, reason: found.reason });
            const next = await resync(reader, offset);
            if (next === -1) {
                unreadable = offset;
                break;
            }
            offset = next;
            continue;
        }
        parsed.blocks++;
        offset = found.end;
        const { h } = found;
        if (h.c === CHANGES) {
            group.change = found;
            if (last) await apply(parsed, storage, last);
            last = group;
            group = { blocks: [], bad: [], change: null };
            continue;
        }
        if (h.c === COLLECTIONS) {
            let collection: CollectionRecord | undefined;
            if (!isDeleted(h)) {
                try {
                    const checked = toCollection(bodyValue('json', await bodyOf((at, length) => reader.bytes(at, length), { bodyAt: found.bodyAt, n: h.n, b: h.b })));
                    if (typeof checked === 'string') throw new Error(checked);
                    collection = checked;
                } catch (error) {
                    group.bad.push({ offset: found.offset, reason: `collection ${h.i}: ${message(error)}` });
                    continue;
                }
                schemaAt.set(h.i, collection.version);
            }
            group.blocks.push({ block: found, s: 1, collection });
            continue;
        }
        group.blocks.push({ block: found, s: schemaAt.get(h.c) ?? 0 });
    }

    // Torn or damaged. A change is one append, its change record last, so a crash leaves a part of it from the start: the
    // file ends inside a block, or blocks follow the last change record with none after them. That is cut back. A
    // change record whose header is whole and whose body is all in the file means the whole change was written: a body
    // that fails in it, or a block missing from it, is damage since, kept and reported as it is in the middle of the
    // file. The last change is read in full, bodies too, so that damage is found at open.
    if (last) {
        await damagedBodies(parsed, storage, last);
        await apply(parsed, storage, last);
    }
    if (unreadable !== -1) await headerless(parsed, storage, group, unreadable);
    if (parsed.firstLineDamaged && parsed.base === null) parsed.base = guessBase(parsed);
    return parsed;
}

/** The last change's bodies that fail, into the damage. Its change record's is damage too: what it names can't be read. */
async function damagedBodies(parsed: Parsed, storage: LedgerStorage, group: Group): Promise<void> {
    const change = group.change!;
    for (const block of [...group.blocks.map(({ block }) => block), change]) {
        try {
            await bodyOf((at, length) => storage.readAt(at, length), { bodyAt: block.bodyAt, n: block.h.n, b: block.h.b });
        } catch (error) {
            const what = block === change ? `change ${block.h.i}'s record` : `${block.h.c}:${block.h.i} version ${block.h.v}`;
            parsed.damaged.push({ offset: block.offset, reason: `${what}: ${message(error)}` });
        }
    }
}

/**
 * Blocks at the end whose change record's header is damaged. If the last line of the file is a change record's body
 * naming exactly these blocks, and every body checks, the change was written whole and only its header was damaged
 * since: its versions stand as versions of a change that can't be named, as they would in the middle of the file.
 * Otherwise it is an unfinished change, left past `end` to be cut back.
 */
async function headerless(parsed: Parsed, storage: LedgerStorage, group: Group, unreadable: number): Promise<void> {
    if (!group.blocks.length || group.bad.length !== 1) return;
    const tail = await storage.readAt(unreadable, parsed.size - unreadable);
    if (tail.at(-1) !== NEWLINE) return;
    const start = tail.lastIndexOf(NEWLINE, tail.length - 2) + 1;
    if (start === 0) return;
    let body: ChangeBody | string;
    try {
        body = toChangeBody(parseTyped(tail.subarray(start, tail.length - 1)));
    } catch {
        return;
    }
    if (typeof body === 'string') return;
    const named = new Set(body.records.map((entry) => `${entry.c}:${entry.i}:${entry.v}`));
    if (named.size !== body.records.length || named.size !== group.blocks.length) return;
    for (const { block } of group.blocks) {
        if (!named.has(`${block.h.c}:${block.h.i}:${block.h.v}`)) return;
        try {
            await bodyOf((at, length) => storage.readAt(at, length), { bodyAt: block.bodyAt, n: block.h.n, b: block.h.b });
        } catch {
            return;
        }
    }
    parsed.damaged.push({ offset: unreadable, reason: `the last change record's header: ${group.bad[0]!.reason}; its ${named.size} versions stand on their own` });
    place(parsed, group, 0, () => false);
    parsed.end = parsed.size;
}

async function readChangeBody(storage: LedgerStorage, change: { bodyAt: number; n: number; b: number }): Promise<ChangeBody> {
    const body = toChangeBody(parseTyped(await bodyOf((at, length) => storage.readAt(at, length), change)));
    if (typeof body === 'string') throw new LedgerError('damaged', body);
    return body;
}

/** A change and the blocks before it, into the index. */
async function apply(parsed: Parsed, storage: LedgerStorage, group: Group): Promise<void> {
    const change = group.change!;
    const id = change.h.i;
    let named: Set<string> | null = null;
    if (group.bad.length) {
        // Damage among its blocks: what the order says can't be trusted, so the change record says which are its own.
        parsed.damaged.push(...group.bad);
        try {
            named = new Set((await readChangeBody(storage, { bodyAt: change.bodyAt, n: change.h.n, b: change.h.b })).records.map((entry) => `${entry.c}:${entry.i}:${entry.v}`));
        } catch {
            named = new Set();
        }
        // The versions it names that aren't among its blocks were lost to the damage: said with it, so the change isn't
        // taken as whole.
        const found = new Set(group.blocks.map(({ block: { h } }) => `${h.c}:${h.i}:${h.v}`));
        const lost = [...named].filter((name) => !found.has(name));
        if (lost.length) group.bad[0]!.reason += `; change ${id}'s ${lost.join(', ')} can't be read`;
    }
    const own = named;
    const count = place(parsed, group, id, (name) => !own || own.has(name));
    parsed.changes.set(id, { id, a: change.h.a!, x: change.h.x, offset: change.offset, bodyAt: change.bodyAt, n: change.h.n, b: change.h.b, count });
    parsed.order.push(id);
    parsed.end = change.end;
    if (!change.h.x) return;
    let purged: ChangeBody['purged'] = [];
    try {
        purged = (await readChangeBody(storage, { bodyAt: change.bodyAt, n: change.h.n, b: change.h.b })).purged ?? [];
    } catch (error) {
        parsed.damaged.push({ offset: change.offset, reason: `a purge's change record: ${message(error)}` });
    }
    for (const { c, i } of purged) {
        const versions = parsed.records.get(c)?.get(i);
        if (!versions) continue;
        for (const version of versions) parsed.purgedBytes += version.bodyAt + version.n + 1 - version.offset;
        parsed.records.get(c)!.delete(i);
        if (c === COLLECTIONS) parsed.collections.delete(i);
    }
}

/** A group's blocks into the index: those `own` passes as change `id`'s, the rest as versions of a change that can't be named. */
function place(parsed: Parsed, group: Group, id: number, own: (name: string) => boolean): number {
    let count = 0;
    for (const { block, s, collection } of group.blocks) {
        const { h } = block;
        const mine = own(`${h.c}:${h.i}:${h.v}`);
        if (mine) count++;
        else parsed.orphans++;
        const versions = versionsOf(parsed.records, h.c, h.i);
        const history = h.c === COLLECTIONS ? 'forever' : (parsed.collections.get(h.c)?.history ?? 'forever');
        if (history === 'none') versions.length = 0;
        versions.push({ v: h.v, ch: mine ? id : 0, s, p: h.p, t: h.t, offset: block.offset, bodyAt: block.bodyAt, n: h.n, b: h.b });
        if (h.c === COLLECTIONS) {
            if (collection) parsed.collections.set(h.i, collection);
            else parsed.collections.delete(h.i);
        }
    }
    return count;
}

export function versionsOf(records: Map<number, Map<number, Version[]>>, c: number, id: number): Version[] {
    let collection = records.get(c);
    if (!collection) records.set(c, (collection = new Map()));
    let versions = collection.get(id);
    if (!versions) collection.set(id, (versions = []));
    return versions;
}

export function toCollection(json: unknown): CollectionRecord | string {
    if (!isPlain(json) || typeof json.name !== 'string' || !json.name) return 'not a collection: no name';
    const { name, kind, history, load, parent, version, schema, migrations, info, keptBy } = json;
    if (kind !== 'code' && kind !== 'file' && kind !== 'none') return 'not a collection: kind';
    if (!isHistoryRule(history)) return `not a collection: history rule ${JSON.stringify(history)} isn't known`;
    if (load !== 'start' && load !== 'demand') return 'not a collection: load is start or demand';
    if (parent !== null && !(isPlain(parent) && typeof parent.field === 'string' && typeof parent.collection === 'string')) return 'not a collection: parent';
    if (!Number.isSafeInteger(version) || version < 0 || (kind === 'none') !== (version === 0)) return 'not a collection: version';
    if (migrations !== undefined && !isPlain(migrations)) return 'not a collection: migrations';
    if (info !== undefined && !isPlain(info)) return 'not a collection: info is a plain object';
    if (keptBy !== undefined && !(isPlain(keptBy) && typeof keptBy.collection === 'string' && keptBy.collection && typeof keptBy.field === 'string' && keptBy.field))
        return 'not a collection: keptBy names a collection and a field';
    const rule: HistoryRule = typeof history === 'object' ? { days: history.days } : history;
    const out: CollectionRecord = { name, kind, history: rule, load, parent: parent === null ? null : { field: parent.field, collection: parent.collection }, version, schema: schema ?? null };
    if (migrations) out.migrations = migrations as CollectionRecord['migrations'];
    if (info) out.info = info;
    if (keptBy) out.keptBy = { collection: keptBy.collection as string, field: keptBy.field as string };
    return out;
}

export function toChangeBody(json: unknown): ChangeBody | string {
    if (!isPlain(json) || !Array.isArray(json.records)) return 'not a change record';
    if (!json.records.every((e: unknown) => isPlain(e) && isId(e.c) && isId(e.i) && Number.isSafeInteger(e.v) && e.v >= 1)) return 'not a change record: a record entry is invalid';
    if (json.undoes !== undefined && !isId(json.undoes)) return 'not a change record: undoes';
    if (json.purged !== undefined && !(Array.isArray(json.purged) && json.purged.every((e: unknown) => isPlain(e) && isId(e.c) && isId(e.i)))) return 'not a change record: purged';
    return json as unknown as ChangeBody;
}
