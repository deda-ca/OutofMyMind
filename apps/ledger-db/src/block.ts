/**
 * The format (docs/ledger-db.md, "Blocks"): the first line, and blocks of a header line, a body and a newline.
 *
 * A header is one JSON line with one-letter keys, in this order: `c` collection, `i` id, `v` version (left out when 1),
 * `p` parent, `t` body type (left out for typed JSON), `a` a change's time (seconds since the file's base), `x` a purge,
 * then `n` the body's length, `b` the body's CRC-32, and `k` the header's own CRC-32, last. What the file's order says
 * (a block's change, its schema version) isn't written.
 */
import zlib from 'node:zlib';

import { LedgerError } from './errors.ts';

export const FORMAT = 'ledger-db';
export const FORMAT_VERSION = 2;
/** Collection 0 holds the collections: a record per collection, its id the collection's number. */
export const COLLECTIONS = 0;
/** Collection 1 holds the changes: a record per change, its id the change's id. */
export const CHANGES = 1;
export const FIRST_COLLECTION = 2;

export const NEWLINE = 0x0a;
/** Every header ends `,"k":"xxxxxxxx"}`: 16 bytes. */
const K_SUFFIX = 16;
const K_PATTERN = /^,"k":"([0-9a-f]{8})"\}$/;
/** A header longer than this is damage, not a header. */
export const MAX_HEADER = 64 * 1024;

export type BodyType = 'json' | 'bytes';

/** A block's header, as read. */
export interface Header {
    c: number;
    i: number;
    v: number;
    p: number | null;
    t: BodyType;
    /** A change record's time: seconds since the file's base. */
    a: number | null;
    /** A purge's change record. */
    x: boolean;
    n: number;
    b: number;
}

/** What a header is written from: `n` and `b` come from the body. */
export type HeaderFields = Omit<Header, 'n' | 'b'>;

export function crc(bytes: Uint8Array): number {
    return zlib.crc32(bytes);
}

function hex(value: number): string {
    return value.toString(16).padStart(8, '0');
}

export function withK(fields: object): Buffer {
    const head = JSON.stringify(fields).slice(0, -1);
    return Buffer.from(`${head},"k":"${hex(crc(Buffer.from(head)))}"}\n`);
}

/** The file's first line: the format, its version, and its base time (seconds since 1970). */
export function firstLine(base: number): Buffer {
    return withK({ format: FORMAT, version: FORMAT_VERSION, base });
}

/**
 * Whether bytes with no newline are the start of a first line, cut by a crash while the file was made. Anything else
 * (a key file, a note, the wrong path) is not a Ledger DB file, and must not be cut to make one.
 */
export function isFirstLineStart(bytes: Uint8Array): boolean {
    const text = Buffer.from(bytes).toString('latin1');
    const head = `{"format":"${FORMAT}","version":${FORMAT_VERSION},"base":`;
    if (text.length <= head.length) return head.startsWith(text);
    if (!text.startsWith(head)) return false;
    const digits = /^(?:0|[1-9]\d*)/.exec(text.slice(head.length))?.[0];
    if (!digits || !Number.isSafeInteger(Number(digits))) return false;
    return firstLine(Number(digits)).toString('latin1').startsWith(text);
}

/** A whole block: its header line, its body, and a newline. A deleted version has no body. */
export function blockBytes(fields: HeaderFields, body: Buffer): Buffer {
    const h: Record<string, unknown> = { c: fields.c, i: fields.i };
    if (fields.v !== 1) h.v = fields.v;
    if (fields.p !== null) h.p = fields.p;
    if (fields.t !== 'json') h.t = fields.t;
    if (fields.a !== null) h.a = fields.a;
    if (fields.x) h.x = 1;
    h.n = body.length;
    h.b = hex(crc(body));
    return Buffer.concat([withK(h), body, Buffer.from('\n')]);
}

/** A line's fields, its `k` checked, or why it can't be read. `line` is without its newline. */
function checkedLine(line: Uint8Array): Record<string, unknown> | string {
    if (line.length <= K_SUFFIX) return 'too short';
    const tail = Buffer.from(line.buffer, line.byteOffset + line.length - K_SUFFIX, K_SUFFIX).toString('latin1');
    const match = K_PATTERN.exec(tail);
    if (!match) return 'no checksum at its end';
    if (hex(crc(line.subarray(0, line.length - K_SUFFIX))) !== match[1]) return 'its checksum does not match';
    let fields: unknown;
    try {
        fields = JSON.parse(Buffer.from(line.buffer, line.byteOffset, line.length).toString('utf8'));
    } catch {
        return 'not JSON';
    }
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) return 'not an object';
    return fields as Record<string, unknown>;
}

/** Whether a line passes its own checksum: a first line that doesn't is damaged; one that does but isn't Ledger DB's is another file. */
export function lineIntact(line: Uint8Array): boolean {
    return typeof checkedLine(line) !== 'string';
}

/** Where the package's ids count from (`idMaker`): milliseconds since then, times 1024. */
export const ID_EPOCH = Date.UTC(2020, 0, 1);

/** When an id of the package's id maker was made, in milliseconds since 1970. */
export function timeOfId(id: number): number {
    return Math.floor(id / 1024) + ID_EPOCH;
}

/** The first line's base time, or a `format` or `newer` error. */
export function readFirstLine(line: Uint8Array): number {
    const fields = checkedLine(line);
    if (typeof fields === 'string' || fields.format !== FORMAT) throw new LedgerError('format', 'Not a Ledger DB file, or its first line is damaged');
    if (fields.version !== FORMAT_VERSION) {
        if (typeof fields.version === 'number' && fields.version > FORMAT_VERSION) throw new LedgerError('newer', `The file's format is version ${fields.version}; this code reads ${FORMAT_VERSION}`);
        throw new LedgerError('format', `The file's format is version ${String(fields.version)}, which this code doesn't read`);
    }
    if (!Number.isSafeInteger(fields.base)) throw new LedgerError('format', 'The first line has no base time');
    return fields.base as number;
}

/** A header line (without its newline): its fields, or why it isn't one. */
export function readHeader(line: Uint8Array): Header | string {
    const f = checkedLine(line);
    if (typeof f === 'string') return f;
    if (!isId(f.c) || !isId(f.i)) return 'not a header: c or i';
    if (f.v !== undefined && !isCount(f.v)) return 'not a header: v';
    if (f.p !== undefined && !isId(f.p)) return 'not a header: p';
    if (f.t !== undefined && f.t !== 'bytes') return `not a header: a body type ${JSON.stringify(f.t)} isn't known`;
    if (f.a !== undefined && !Number.isSafeInteger(f.a)) return 'not a header: a';
    if (f.x !== undefined && f.x !== 1) return 'not a header: x';
    if (!Number.isSafeInteger(f.n) || (f.n as number) < 0) return 'not a header: n';
    if (typeof f.b !== 'string' || !/^[0-9a-f]{8}$/.test(f.b)) return 'not a header: b';
    if (f.c === CHANGES && f.a === undefined) return 'not a header: a change record has no time';
    return {
        c: f.c as number,
        i: f.i as number,
        v: (f.v as number | undefined) ?? 1,
        p: (f.p as number | undefined) ?? null,
        t: f.t === 'bytes' ? 'bytes' : 'json',
        a: (f.a as number | undefined) ?? null,
        x: f.x === 1,
        n: f.n as number,
        b: parseInt(f.b, 16)
    };
}

/** A deleted version: a typed-JSON block with no body. */
export function isDeleted(header: { t: BodyType; n: number }): boolean {
    return header.n === 0 && header.t === 'json';
}

export function isId(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function isCount(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 1;
}
