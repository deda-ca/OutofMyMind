/**
 * Ledger DB's format and storage (docs/ledger-db.md): the lines, their CRC, reading a file into blocks (with the
 * cut-back point of an unfinished change and the damaged lines), and where the bytes are kept (a file, or memory that
 * can fail part-way, for tests). The database on top is in `ledger-db.ts`.
 *
 * Each line is one JSON object with its CRC-32 last. The first names the format; every other is a block: one version of
 * one record. A change's blocks are followed by its change record (collection 1), which makes the change real.
 *
 * Standalone: only Node's built-ins, nothing from Jarvis.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// ─── The format ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const FORMAT = 'ledger-db';
export const FORMAT_VERSION = 1;
/** Collection 0 holds the collections: a record per collection, its id the collection's number. */
export const COLLECTIONS = 0;
/** Collection 1 holds the changes: a record per change, its id the change's id. */
export const CHANGES = 1;
export const FIRST_COLLECTION = 2;
/** Every line ends `,"crc":"xxxxxxxx"}`: 18 bytes. */
const CRC_SUFFIX = 18;
const CRC_PATTERN = /^,"crc":"([0-9a-f]{8})"\}$/;
const NEWLINE = 0x0a;

/** How long a collection keeps old versions. Room for `{ days: number }`, built when a collection needs it. */
export type HistoryRule = 'forever' | 'none';
/** `start`: current records decoded and held in memory. `demand`: only the index; bodies read from the file when asked. */
export type LoadRule = 'start' | 'demand';
/** Who made a change: the owner (a screen, their voice), Jarvis (a tool call), or the server itself. */
export type By = 'owner' | 'jarvis' | 'system';
export const BY: readonly string[] = ['owner', 'jarvis', 'system'];
/** The field holding a record's parent, and the collection the parent is in. */
export interface ParentRule {
    field: string;
    collection: string;
}

/** A record of collection 0: one collection, as the file describes it. Its id is the collection's number. */
export interface CollectionRecord {
    name: string;
    history: HistoryRule;
    load: LoadRule;
    parent: ParentRule | null;
    /** The schema's version: each block carries the version it was written with (`s`). */
    version: number;
    /** The record's shape as JSON Schema, made by the caller. Kept to describe the file; not checked against. */
    schema: unknown;
}

/** One record in a change: its version before (0: none) and after. */
export interface ChangeEntry {
    c: number;
    id: number;
    from: number;
    to: number;
}

/** A record of collection 1. */
export interface Change {
    id: number;
    at: string;
    by: By;
    action: string;
    conversationId?: number;
    records: ChangeEntry[];
    /** The change this one takes back. */
    undoes?: number;
    /** Records forgotten for real: every version gone from the file. */
    purged?: { c: number; id: number }[];
}
/** One line of the file, apart from the first: a version of a record. */
export interface Block {
    c: number;
    id: number;
    v: number;
    p?: number;
    ch: number;
    s?: number;
    /** The record's JSON; `null` for a delete. */
    r: unknown;
}

/** Where a version is, from the index. */
export interface Version {
    v: number;
    ch: number;
    s: number;
    p: number | null;
    deleted: boolean;
    offset: number;
    /** The line's length, without its newline. */
    length: number;
}

export interface Damage {
    line: number;
    offset: number;
    reason: string;
}
export type LedgerErrorCode = 'invalid' | 'parent' | 'children' | 'conflict' | 'not-undoable' | 'not-found' | 'newer' | 'format' | 'damaged' | 'broken' | 'closed' | 'exists';

export class LedgerError extends Error {
    readonly code: LedgerErrorCode;
    constructor(code: LedgerErrorCode, message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.code = code;
        this.name = 'LedgerError';
    }
}

/** A line's bytes, with its CRC-32 last: computed over every byte of the line before `,"crc"`. */
export function encodeLine(fields: object): Buffer {
    const head = Buffer.from(JSON.stringify(fields).slice(0, -1));
    return Buffer.concat([head, Buffer.from(`,"crc":"${crcHex(head)}"}\n`)]);
}

/** A line's fields (without `crc`), or why it can't be read. `line` is without its newline. */
export function decodeLine(line: Buffer): { fields: Record<string, unknown> } | { reason: string } {
    if (line.length <= CRC_SUFFIX) return { reason: 'too short' };
    const match = CRC_PATTERN.exec(line.subarray(line.length - CRC_SUFFIX).toString('latin1'));
    if (!match) return { reason: 'no checksum at its end' };
    if (crcHex(line.subarray(0, line.length - CRC_SUFFIX)) !== match[1]) return { reason: 'its checksum does not match' };
    let fields: unknown;
    try {
        fields = JSON.parse(line.toString('utf8'));
    } catch {
        return { reason: 'not JSON' };
    }
    if (!isObject(fields)) return { reason: 'not an object' };
    delete fields.crc;
    return { fields };
}

function crcHex(bytes: Uint8Array): string {
    return zlib.crc32(bytes).toString(16).padStart(8, '0');
}

export function formatLine(): Buffer {
    return encodeLine({ format: FORMAT, version: FORMAT_VERSION });
}

export function blockLine(block: Block): Buffer {
    const { c, id, v, p, ch, s, r } = block;
    return encodeLine(p === undefined ? { c, id, v, ch, s, r } : { c, id, v, p, ch, s, r });
}

export function changeLine(change: Change): Buffer {
    const { id, ...r } = change;
    return encodeLine({ c: CHANGES, id, v: 1, ch: id, r });
}

// ─── Reading the log ─────────────────────────────────────────────────────────────────────────────────────────────────

/** What a read through the file finds. */
export interface Parsed {
    size: number;
    /** The end of the last whole change: past it is an unfinished change, cut back at open. */
    end: number;
    lines: number;
    records: Map<number, Map<number, Version[]>>;
    collections: Map<number, CollectionRecord>;
    changes: Map<number, { change: Change; offset: number; length: number }>;
    order: number[];
    damaged: Damage[];
    /** Blocks no change named: left by a change record that was damaged. */
    orphans: number;
    /** Bytes of records purged but still in the file (a crash before the purge's compaction). */
    purgedBytes: number;
}

export function parseLog(bytes: Buffer): Parsed {
    const parsed: Parsed = { size: bytes.length, end: 0, lines: 0, records: new Map(), collections: new Map(), changes: new Map(), order: [], damaged: [], orphans: 0, purgedBytes: 0 };
    let pending: { block: Block; version: Version }[] = [];
    let bad: Damage[] = [];
    let offset = 0;
    while (offset < bytes.length) {
        const newline = bytes.indexOf(NEWLINE, offset);
        if (newline === -1) break; // a line cut short: part of an unfinished change
        const at = offset;
        const line = bytes.subarray(at, newline);
        offset = newline + 1;
        parsed.lines++;
        const decoded = decodeLine(line);
        if (parsed.lines === 1) {
            if (!('fields' in decoded) || decoded.fields.format !== FORMAT) throw new LedgerError('format', 'Not a Ledger DB file, or its first line is damaged');
            if (decoded.fields.version !== FORMAT_VERSION) throw new LedgerError('newer', `The file's format is version ${String(decoded.fields.version)}; this code reads ${FORMAT_VERSION}`);
            parsed.end = offset;
            continue;
        }
        const block = 'fields' in decoded ? toBlock(decoded.fields) : decoded.reason;
        if (typeof block === 'string') {
            bad.push({ line: parsed.lines, offset: at, reason: block });
            continue;
        }
        const version: Version = { v: block.v, ch: block.ch, s: block.s ?? 1, p: block.p ?? null, deleted: block.r === null, offset: at, length: line.length };
        if (block.c !== CHANGES) {
            pending.push({ block, version });
            continue;
        }
        const change = toChange(block);
        if (typeof change === 'string') {
            bad.push({ line: parsed.lines, offset: at, reason: change });
            continue;
        }
        // A change record: the bad lines before it are damage, not a crash (whole lines follow them).
        parsed.damaged.push(...bad);
        commitParsed(parsed, change, version, pending);
        pending = [];
        bad = [];
        parsed.end = offset;
    }
    return parsed;
}

function commitParsed(parsed: Parsed, change: Change, line: Version, pending: { block: Block; version: Version }[]): void {
    const named = new Map(pending.map((item) => [`${item.block.c}:${item.block.id}:${item.block.v}`, item]));
    for (const entry of change.records) {
        const key = `${entry.c}:${entry.id}:${entry.to}`;
        const item = named.get(key);
        if (!item) continue; // its line is damaged (already counted), or was let go by a compaction
        named.delete(key);
        const versions = getVersions(parsed.records, item.block.c, item.block.id);
        const history = item.block.c === COLLECTIONS ? 'forever' : (parsed.collections.get(item.block.c)?.history ?? 'forever');
        if (history === 'none') versions.length = 0;
        versions.push(item.version);
        if (item.block.c === COLLECTIONS && item.block.r !== null) {
            const collection = toCollection(item.block.r);
            if (typeof collection !== 'string') parsed.collections.set(item.block.id, collection);
        }
    }
    parsed.orphans += named.size;
    for (const { c, id } of change.purged ?? []) {
        const versions = parsed.records.get(c)?.get(id);
        if (!versions) continue;
        for (const version of versions) parsed.purgedBytes += version.length + 1;
        parsed.records.get(c)!.delete(id);
    }
    parsed.changes.set(change.id, { change, offset: line.offset, length: line.length });
    parsed.order.push(change.id);
}

export function getVersions(records: Map<number, Map<number, Version[]>>, c: number, id: number): Version[] {
    let collection = records.get(c);
    if (!collection) records.set(c, (collection = new Map()));
    let versions = collection.get(id);
    if (!versions) collection.set(id, (versions = []));
    return versions;
}

export function toBlock(fields: Record<string, unknown>): Block | string {
    const { c, id, v, p, ch, s } = fields;
    if (!isId(c) || !isId(id) || !isCount(v) || !isId(ch)) return 'not a block: c, id, v or ch missing';
    if (p !== undefined && !isId(p)) return 'not a block: p is not an id';
    if (s !== undefined && !isCount(s)) return 'not a block: s is not a version';
    if (!('r' in fields)) return 'not a block: no record';
    return fields as unknown as Block;
}

export function toChange(block: Block): Change | string {
    const r = block.r;
    if (block.id !== block.ch || !isObject(r)) return 'not a change record';
    if (typeof r.at !== 'string' || typeof r.by !== 'string' || !BY.includes(r.by) || typeof r.action !== 'string' || !Array.isArray(r.records)) return 'not a change record';
    if (!r.records.every((e: unknown) => isObject(e) && isId(e.c) && isId(e.id) && isId(e.from) && isCount(e.to))) return 'not a change record: a record entry is invalid';
    if (r.conversationId !== undefined && !isId(r.conversationId)) return 'not a change record: conversationId';
    if (r.undoes !== undefined && !isId(r.undoes)) return 'not a change record: undoes';
    if (r.purged !== undefined && !(Array.isArray(r.purged) && r.purged.every((e: unknown) => isObject(e) && isId(e.c) && isId(e.id)))) return 'not a change record: purged';
    return { id: block.id, ...(r as Omit<Change, 'id'>) };
}

export function toCollection(json: unknown): CollectionRecord | string {
    if (!isObject(json) || typeof json.name !== 'string' || !json.name) return 'not a collection: no name';
    const { name, history, load, parent, version, schema } = json;
    if (history !== 'forever' && history !== 'none') return `not a collection: history rule ${JSON.stringify(history)} isn't known`;
    if (load !== 'start' && load !== 'demand') return 'not a collection: load is start or demand';
    if (parent !== null && !(isObject(parent) && typeof parent.field === 'string' && typeof parent.collection === 'string')) return 'not a collection: parent';
    if (!isCount(version)) return 'not a collection: version';
    return { name, history, load, parent: parent === null ? null : { field: parent.field as string, collection: parent.collection as string }, version, schema: schema ?? null };
}

export function isObject(value: unknown): value is Record<string, any> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isId(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function isCount(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 1;
}

// ─── Storage ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where the log's bytes are: a file, or memory in tests (which can fail part-way, as a crash would). */
export interface LedgerStorage {
    /** Opens it, creating it when there is none. A leftover `.compact` from a crashed compaction is deleted. */
    open(): Promise<void>;
    size(): number;
    readAll(): Promise<Buffer>;
    readAt(offset: number, length: number): Promise<Buffer>;
    /** Writes every byte at the end, then syncs (`fdatasync`). */
    append(bytes: Buffer): Promise<void>;
    truncate(size: number): Promise<void>;
    /** Writes the lines to a new copy, syncs it, and puts it in place in one step (a rename). */
    rewrite(lines: AsyncIterable<Buffer>): Promise<void>;
    close(): Promise<void>;
}

/** The log in a file, mode `600`; a folder it creates is `700`. */
export class FileStorage implements LedgerStorage {
    readonly file: string;
    private handle: fs.promises.FileHandle | null = null;
    private bytes = 0;

    constructor(file: string) {
        this.file = file;
    }

    async open(): Promise<void> {
        await fs.promises.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
        await fs.promises.rm(`${this.file}.compact`, { force: true });
        this.handle = await fs.promises.open(this.file, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600);
        this.bytes = (await this.handle.stat()).size;
    }

    size(): number {
        return this.bytes;
    }

    readAll(): Promise<Buffer> {
        return this.readAt(0, this.bytes);
    }

    async readAt(offset: number, length: number): Promise<Buffer> {
        const buffer = Buffer.alloc(length);
        let done = 0;
        while (done < length) {
            const { bytesRead } = await this.handleOf().read(buffer, done, length - done, offset + done);
            if (bytesRead === 0) throw new LedgerError('damaged', `${this.file}: read past its end`);
            done += bytesRead;
        }
        return buffer;
    }

    async append(bytes: Buffer): Promise<void> {
        await writeAll(this.handleOf(), bytes, this.bytes);
        await this.handleOf().datasync();
        this.bytes += bytes.length;
    }

    async truncate(size: number): Promise<void> {
        await this.handleOf().truncate(size);
        await this.handleOf().datasync();
        this.bytes = size;
    }

    async rewrite(lines: AsyncIterable<Buffer>): Promise<void> {
        const temp = `${this.file}.compact`;
        const out = await fs.promises.open(temp, 'w', 0o600);
        let size = 0;
        try {
            let batch: Buffer[] = [];
            let batched = 0;
            for await (const line of lines) {
                batch.push(line);
                batched += line.length;
                if (batched < 1 << 20) continue;
                await writeAll(out, Buffer.concat(batch), size);
                size += batched;
                batch = [];
                batched = 0;
            }
            await writeAll(out, Buffer.concat(batch), size);
            size += batched;
            await out.datasync();
        } catch (error) {
            await out.close();
            await fs.promises.rm(temp, { force: true });
            throw error;
        }
        await out.close();
        await fs.promises.rename(temp, this.file);
        await syncFolder(path.dirname(this.file));
        await this.handle?.close();
        this.handle = await fs.promises.open(this.file, fs.constants.O_RDWR);
        this.bytes = size;
    }

    async close(): Promise<void> {
        await this.handle?.close();
        this.handle = null;
    }

    private handleOf(): fs.promises.FileHandle {
        if (!this.handle) throw new LedgerError('closed', `${this.file} is not open`);
        return this.handle;
    }
}

async function writeAll(handle: fs.promises.FileHandle, bytes: Buffer, position: number): Promise<void> {
    let done = 0;
    while (done < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, done, bytes.length - done, position + done);
        if (bytesWritten === 0) throw new Error('nothing written');
        done += bytesWritten;
    }
}

/** Syncs a folder, so a rename in it is on disk. */
async function syncFolder(folder: string): Promise<void> {
    let handle: fs.promises.FileHandle | undefined;
    try {
        handle = await fs.promises.open(folder, 'r');
        await handle.sync();
    } catch {
        // Not every system syncs a folder; the rename is still atomic.
    } finally {
        await handle?.close();
    }
}

/** The log in memory, for tests: it can stop part-way through a write, as a crash would. */
export class MemoryStorage implements LedgerStorage {
    data: Buffer;
    /** The next append writes this many bytes, then fails. */
    failAppendAfter: number | null = null;
    /** Truncating fails (so a failed append can't be taken back). */
    failTruncate = false;
    /** The next rewrite fails before its copy is put in place. */
    failRewrite = false;

    constructor(data: Buffer = Buffer.alloc(0)) {
        this.data = data;
    }

    async open(): Promise<void> {}

    size(): number {
        return this.data.length;
    }

    async readAll(): Promise<Buffer> {
        return Buffer.from(this.data);
    }

    async readAt(offset: number, length: number): Promise<Buffer> {
        if (offset + length > this.data.length) throw new LedgerError('damaged', 'read past the end');
        return Buffer.from(this.data.subarray(offset, offset + length));
    }

    async append(bytes: Buffer): Promise<void> {
        if (this.failAppendAfter !== null) {
            const written = Math.min(this.failAppendAfter, bytes.length);
            this.failAppendAfter = null;
            this.data = Buffer.concat([this.data, bytes.subarray(0, written)]);
            throw new Error(`a crash after ${written} bytes`);
        }
        this.data = Buffer.concat([this.data, bytes]);
    }

    async truncate(size: number): Promise<void> {
        if (this.failTruncate) throw new Error('truncate failed');
        this.data = Buffer.from(this.data.subarray(0, size));
    }

    async rewrite(lines: AsyncIterable<Buffer>): Promise<void> {
        const chunks: Buffer[] = [];
        for await (const line of lines) chunks.push(line);
        if (this.failRewrite) {
            this.failRewrite = false;
            throw new Error('a crash during the rewrite');
        }
        this.data = Buffer.concat(chunks);
    }

    async close(): Promise<void> {}
}
