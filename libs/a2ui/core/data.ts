// The data model (docs/a2ui.md, Components, bindings, lists): plain JSON, read and written by JSON Pointer (RFC 6901).
// Inside a template, a path without a leading `/` is relative to the item: its scope is the item's own pointer.

/** Where relative paths start: the item a template is drawing (`/meals/3`), and its position. None: the root. */
export interface Scope {
    base: string;
    index?: number;
}

/** The root scope. */
export const ROOT: Scope = { base: '' };

/** A JSON Pointer's tokens (`/a/b~1c` → `['a', 'b/c']`). Throws on one that isn't a pointer. */
export function parsePointer(pointer: string): string[] {
    if (pointer === '') return [];
    if (!pointer.startsWith('/')) throw new Error(`"${pointer}" isn't a JSON Pointer: it must start with "/".`);
    return pointer
        .slice(1)
        .split('/')
        .map((token) => {
            if (/~[^01]|~$/.test(token)) throw new Error(`"${pointer}" isn't a JSON Pointer: "~" must be followed by 0 or 1.`);
            return token.replace(/~1/g, '/').replace(/~0/g, '~');
        });
}

/** A pointer from tokens. */
export function toPointer(tokens: readonly (string | number)[]): string {
    return tokens.map((token) => `/${String(token).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

/** Whether `text` is a valid absolute pointer (`/` alone is the key "" of the root, `""` the root itself). */
export function isPointer(text: string): boolean {
    try {
        parsePointer(text);
        return true;
    } catch {
        return false;
    }
}

/** Whether a binding's path is relative (to a template's item). */
export function isRelative(path: string): boolean {
    return !path.startsWith('/');
}

/** A binding's path as an absolute pointer: relative ones from the scope's item. `/` alone (and `""`) is the whole model. */
export function resolvePath(path: string, scope: Scope = ROOT): string {
    if (path === '/' || path === '') return isRelative(path) && scope.base ? scope.base : '';
    if (!isRelative(path)) return path;
    const relative = path.startsWith('./') ? path.slice(2) : path;
    return `${scope.base}/${relative}`;
}

/** The value at a pointer, or undefined. */
export function getAt(data: unknown, pointer: string): unknown {
    let at: unknown = data;
    for (const token of parsePointer(pointer)) {
        if (Array.isArray(at)) {
            if (!/^(0|[1-9]\d*)$/.test(token)) return undefined;
            at = at[Number(token)];
        } else if (at !== null && typeof at === 'object') {
            if (!Object.hasOwn(at, token)) return undefined;
            at = (at as Record<string, unknown>)[token];
        } else return undefined;
    }
    return at;
}

/** Sets the value at a pointer in place, making the objects (or arrays, for a numeric token or `-`) on the way. The root can't be set. */
export function setAt(data: Record<string, unknown>, pointer: string, value: unknown): void {
    const tokens = parsePointer(pointer);
    if (tokens.length === 0) throw new Error('The root of the data model can’t be set: set its keys.');
    let at: unknown = data;
    for (const [index, token] of tokens.entries()) {
        const last = index === tokens.length - 1;
        const nextIsIndex = !last && /^(0|[1-9]\d*|-)$/.test(tokens[index + 1]!);
        if (Array.isArray(at)) {
            const position = token === '-' ? at.length : Number(token);
            if (!Number.isInteger(position) || position < 0) throw new Error(`"${pointer}": "${token}" isn't a position in a list.`);
            if (last) at[position] = value;
            else {
                if (at[position] === null || typeof at[position] !== 'object') at[position] = nextIsIndex ? [] : {};
                at = at[position];
            }
        } else {
            const object = at as Record<string, unknown>;
            if (token === '__proto__' || token === 'constructor' || token === 'prototype') throw new Error(`"${pointer}": "${token}" can’t be a key.`);
            if (last) object[token] = value;
            else {
                if (object[token] === null || typeof object[token] !== 'object') object[token] = nextIsIndex ? [] : {};
                at = object[token];
            }
        }
    }
}

/** Deletes the key at a pointer (a list's item is taken out). Nothing when it isn't there. */
export function deleteAt(data: Record<string, unknown>, pointer: string): void {
    const tokens = parsePointer(pointer);
    if (tokens.length === 0) return;
    const parent = getAt(data, toPointer(tokens.slice(0, -1)));
    const last = tokens.at(-1)!;
    if (Array.isArray(parent)) {
        const position = Number(last);
        if (Number.isInteger(position) && position >= 0 && position < parent.length) parent.splice(position, 1);
    } else if (parent !== null && typeof parent === 'object') delete (parent as Record<string, unknown>)[last];
}

/**
 * `updateDataModel` applied in place: no path (or `/`) replaces the whole model with `value` (an object); `value: null`
 * deletes the key; otherwise it is set. Returns the model (a new one when replaced whole).
 */
export function applyUpdate(data: Record<string, unknown>, path: string | undefined, value: unknown): Record<string, unknown> {
    if (path === undefined || path === '/' || path === '') return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    if (value === null) deleteAt(data, path);
    else setAt(data, path, value);
    return data;
}

/** A deep copy of JSON data. */
export function copy<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** The size of JSON data, in bytes of its text. */
export function jsonBytes(value: unknown): number {
    return new TextEncoder().encode(JSON.stringify(value) ?? '').length;
}
