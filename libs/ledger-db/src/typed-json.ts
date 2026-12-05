/**
 * Typed JSON (docs/ledger-db.md, "Values JSON can't hold"): plain JSON, with each value JSON can't hold written as an
 * object of one tagged field, as MongoDB's Extended JSON does: `{"$date":"…"}`, `{"$bigint":"…"}`, `{"$bytes":"…"}`.
 * What goes in comes back equal; a value that can't be carried is refused, never changed.
 */
import { LedgerError } from './errors.ts';

const TAGS = new Set(['$date', '$bigint', '$bytes', '$regex', '$map', '$set', '$number', '$undefined', '$literal']);

/** A value as typed JSON, ready for `JSON.stringify`. Throws `invalid`, naming the field, for what can't be carried. */
export function toTyped(value: unknown): unknown {
    return encode(value, '', new Set());
}

/** Typed JSON (as `JSON.parse` gave it) back to the values it was made from. */
export function fromTyped(json: unknown): unknown {
    if (Array.isArray(json)) return json.map(fromTyped);
    if (!isPlain(json)) return json;
    const keys = Object.keys(json);
    if (keys.length === 1 && TAGS.has(keys[0])) return untag(keys[0], json[keys[0]]);
    const out: Record<string, unknown> = {};
    for (const key of keys) setField(out, key, fromTyped(json[key]));
    return out;
}

/**
 * A field set as a field: `out[key] = …` with the key `__proto__` would set the object's prototype instead, losing the
 * field and handing its value's fields to the object.
 */
function setField(out: Record<string, unknown>, key: string, value: unknown): void {
    if (key === '__proto__') Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
    else out[key] = value;
}

/** Bytes of typed JSON for a value. */
export function typedBytes(value: unknown): Buffer {
    return Buffer.from(JSON.stringify(toTyped(value)));
}

/** A value from bytes of typed JSON. */
export function parseTyped(bytes: Uint8Array): unknown {
    return fromTyped(JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')));
}

function encode(value: unknown, path: string, seen: Set<object>): unknown {
    switch (typeof value) {
        case 'string':
        case 'boolean':
            return value;
        case 'number':
            if (Number.isNaN(value)) return { $number: 'NaN' };
            if (value === Infinity) return { $number: 'Infinity' };
            if (value === -Infinity) return { $number: '-Infinity' };
            if (Object.is(value, -0)) return { $number: '-0' };
            return value;
        case 'bigint':
            return { $bigint: value.toString() };
        case 'undefined':
            return { $undefined: true };
        case 'function':
        case 'symbol':
            throw refuse(path, `a ${typeof value} can't be stored`);
    }
    if (value === null) return null;
    const object = value as object;
    if (object instanceof Date) return { $date: Number.isNaN(object.getTime()) ? null : object.toISOString() };
    if (object instanceof Uint8Array) return { $bytes: Buffer.from(object.buffer, object.byteOffset, object.byteLength).toString('base64') };
    if (object instanceof RegExp) return { $regex: [object.source, object.flags] };
    if (seen.has(object)) throw refuse(path, 'it refers to itself');
    seen.add(object);
    try {
        if (Array.isArray(object)) return object.map((item, i) => encode(item, `${path}[${i}]`, seen));
        if (object instanceof Map) return { $map: [...object].map(([k, v], i) => [encode(k, `${path}<key ${i}>`, seen), encode(v, `${path}<${i}>`, seen)]) };
        if (object instanceof Set) return { $set: [...object].map((item, i) => encode(item, `${path}<${i}>`, seen)) };
        if (!isPlain(object)) throw refuse(path, `a ${object.constructor?.name ?? 'class'} can't be stored as it is: give a plain object`);
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(object)) {
            if (item === undefined) continue; // as JSON: left out, and reads back undefined
            setField(out, key, encode(item, path ? `${path}.${key}` : key, seen));
        }
        const keys = Object.keys(out);
        return keys.length === 1 && TAGS.has(keys[0]) ? { $literal: out } : out;
    } finally {
        seen.delete(object);
    }
}

/** A tag's body back to its value; a body of the wrong shape is refused (the file holds only what `toTyped` wrote). */
function untag(tag: string, body: unknown): unknown {
    const wrong = () => new Error(`a ${tag} whose body isn't one`);
    switch (tag) {
        case '$date':
            if (body !== null && typeof body !== 'string' && typeof body !== 'number') throw wrong();
            return new Date(body === null ? NaN : body);
        case '$bigint':
            if (typeof body !== 'string') throw wrong();
            return BigInt(body);
        case '$bytes':
            if (typeof body !== 'string') throw wrong();
            return new Uint8Array(Buffer.from(body, 'base64'));
        case '$regex':
            if (!Array.isArray(body) || typeof body[0] !== 'string' || typeof body[1] !== 'string') throw wrong();
            return new RegExp(body[0], body[1]);
        case '$map':
            if (!Array.isArray(body) || !body.every((pair) => Array.isArray(pair) && pair.length === 2)) throw wrong();
            return new Map((body as [unknown, unknown][]).map(([k, v]) => [fromTyped(k), fromTyped(v)]));
        case '$set':
            if (!Array.isArray(body)) throw wrong();
            return new Set(body.map(fromTyped));
        case '$number':
            if (typeof body !== 'string') throw wrong();
            return Number(body);
        case '$undefined':
            return undefined;
        default: {
            // $literal: an object of the caller's that looks like a tag; its values are typed, it isn't
            if (!isPlain(body)) throw wrong();
            const out: Record<string, unknown> = {};
            for (const [key, item] of Object.entries(body)) setField(out, key, fromTyped(item));
            return out;
        }
    }
}

export function isPlain(value: unknown): value is Record<string, any> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function refuse(path: string, why: string): LedgerError {
    return new LedgerError('invalid', `${path || 'the value'}: ${why}`);
}
