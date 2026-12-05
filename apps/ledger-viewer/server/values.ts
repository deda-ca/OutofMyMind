/**
 * A record's value as it leaves the viewer (docs/ledger-viewer.md, A record): display JSON, masked by the host's mask
 * and cut to size. Typed values are tagged as Ledger DB's typed JSON tags them; the viewer adds `$masked`, `$cut`, and a
 * `size` to `$bytes`, of which only the first bytes are sent.
 */
import { toTyped } from '@jarvis/ledger-db';

import type { Shown } from '../api/index.ts';
import type { Mask } from './mask.ts';

/** Typed JSON's tags: an object of one of these keys alone is a tag, and a plain object that looks like one is a `$literal`. */
const TAGS = new Set(['$date', '$bigint', '$bytes', '$regex', '$map', '$set', '$number', '$undefined', '$literal', '$masked', '$cut']);

export interface ShowOptions {
    mask: Mask;
    /** The collection is masked: every value but the top `_id`. */
    whole: boolean;
    /** Strings longer are cut. */
    maxString: number;
    /** Bytes sent of a value of bytes. */
    maxBytes: number;
}

function isPlain(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** What a hidden value was: its type, and a string's length (an object or array keeps its keys, each value masked). */
function masked(value: unknown): Shown {
    if (typeof value === 'string') return { $masked: 'string', length: value.length };
    if (value === null) return { $masked: 'null' };
    if (value instanceof Date) return { $masked: 'date' };
    if (value instanceof Uint8Array) return { $masked: 'bytes', size: value.byteLength };
    if (value instanceof Map) return { $masked: 'map', size: value.size };
    if (value instanceof Set) return { $masked: 'set', size: value.size };
    if (value instanceof RegExp) return { $masked: 'regex' };
    if (Array.isArray(value)) return value.map(masked);
    if (isPlain(value)) return tagSafe(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, masked(item)])));
    return { $masked: typeof value };
}

/** A plain object whose one key is a tag's is wrapped, so it isn't read as the tag. */
function tagSafe(out: Record<string, unknown>): Shown {
    const keys = Object.keys(out);
    return keys.length === 1 && TAGS.has(keys[0]) ? { $literal: out } : out;
}

function base64(bytes: Uint8Array): string {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** A value as display JSON: masked where the mask says, strings and bytes cut. */
export function show(value: unknown, options: ShowOptions): Shown {
    if (options.whole) {
        if (!isPlain(value)) return masked(value);
        return tagSafe(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === '_id' ? item : masked(item)])));
    }
    return walk(value, options, true);
}

function walk(value: unknown, options: ShowOptions, top: boolean): Shown {
    switch (typeof value) {
        case 'string':
            return value.length > options.maxString ? { $cut: value.slice(0, options.maxString), more: value.length - options.maxString } : value;
        case 'number':
        case 'bigint':
        case 'undefined':
        case 'boolean':
            return toTyped(value);
        case 'function':
        case 'symbol':
            return { $masked: typeof value };
    }
    if (value === null) return null;
    if (value instanceof Date || value instanceof RegExp) return toTyped(value);
    if (value instanceof Uint8Array) return { $bytes: base64(value.subarray(0, options.maxBytes)), size: value.byteLength };
    if (Array.isArray(value)) return value.map((item) => walk(item, options, false));
    if (value instanceof Map) return { $map: [...value].map(([key, item]) => [walk(key, options, false), walk(item, options, false)]) };
    if (value instanceof Set) return { $set: [...value].map((item) => walk(item, options, false)) };
    if (!isPlain(value)) return { $masked: 'object' };
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
        if (item === undefined) continue;
        out[key] = (top && key === '_id') || !options.mask.field(key) ? walk(item, options, false) : masked(item);
    }
    return tagSafe(out);
}

/** The JSON of a value that can't be stored (a cycle, a class) as text, so a comparison doesn't throw. */
function canonical(value: unknown): string {
    try {
        return JSON.stringify(toTyped(value));
    } catch {
        return String(value);
    }
}

/** The masked fields whose values differ between two versions: their paths, never their values. */
export function maskedChanges(before: unknown, after: unknown, options: ShowOptions): string[] {
    const out: string[] = [];
    const visit = (a: unknown, b: unknown, path: string, top: boolean) => {
        if (!isPlain(a) || !isPlain(b)) return;
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
            const at = path ? `${path}.${key}` : key;
            const hidden = options.whole ? !(top && key === '_id') : !(top && key === '_id') && options.mask.field(key);
            if (hidden) {
                if (canonical(a[key]) !== canonical(b[key])) out.push(at);
            } else visit(a[key], b[key], at, false);
        }
    };
    visit(before, after, '', true);
    return out;
}

/** A shown value cut whole when its JSON is over `max` characters. */
export function cutWhole(shown: Shown, max: number): { value: Shown; cut: boolean } {
    const text = JSON.stringify(shown) ?? 'null';
    if (text.length <= max) return { value: shown, cut: false };
    return { value: { $cut: text.slice(0, max), more: text.length - max }, cut: true };
}

/** One line of a shown value, cut at `max` characters. */
export function preview(shown: Shown, max: number): string {
    const text = JSON.stringify(shown) ?? 'null';
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** The value at a dot path (`due.at`) of a shown value; `undefined` when there is none. */
export function valueAt(shown: Shown, path: string): Shown | undefined {
    let at: unknown = shown;
    for (const part of path.split('.')) {
        if (isPlain(at) && isPlain(at.$literal) && Object.keys(at).length === 1) at = at.$literal;
        if (Array.isArray(at) && /^\d+$/.test(part)) at = at[Number(part)];
        else if (isPlain(at) && Object.hasOwn(at, part)) at = at[part];
        else return undefined;
    }
    return at;
}

/** A field equals what was typed: as JSON when it parses, else as text; a tagged value by its tag's body too (`2026-12-04T…`). */
export function equalsTyped(shown: Shown | undefined, text: string): boolean {
    if (shown === undefined) return false;
    if (isPlain(shown) && '$masked' in shown) return false;
    let wanted: unknown = text;
    try {
        wanted = JSON.parse(text);
    } catch {
        // as text
    }
    if (JSON.stringify(shown) === JSON.stringify(wanted)) return true;
    if (typeof shown === 'string' || typeof shown === 'number' || typeof shown === 'boolean') return String(shown) === text;
    if (isPlain(shown)) {
        const keys = Object.keys(shown);
        if (keys.length === 1 && TAGS.has(keys[0]) && (typeof shown[keys[0]] === 'string' || typeof shown[keys[0]] === 'number')) return String(shown[keys[0]]) === text;
    }
    return false;
}

/** The text a text filter searches: keys and values, never a masked value's tag. */
export function searchText(shown: Shown): string {
    const parts: string[] = [];
    const visit = (value: unknown) => {
        if (value === null || value === undefined) return;
        if (typeof value !== 'object') {
            parts.push(String(value));
            return;
        }
        if (Array.isArray(value)) {
            value.forEach(visit);
            return;
        }
        const record = value as Record<string, unknown>;
        if ('$masked' in record) return;
        for (const [key, item] of Object.entries(record)) {
            if (!key.startsWith('$')) parts.push(key);
            visit(item);
        }
    };
    visit(shown);
    return parts.join('\n').toLowerCase();
}
