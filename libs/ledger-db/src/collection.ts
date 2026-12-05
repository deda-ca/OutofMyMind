/**
 * Collections (docs/ledger-db.md, "Schemas"): a declaration, and a collection at run time with its kind of schema.
 * A collection declared with a zod schema checks every record in and out, with migrations; one kept in the file is
 * checked by its JSON Schema; one with none takes any plain object, or bytes, as MongoDB does.
 */
import { z } from 'zod';

import { LedgerError, message } from './errors.ts';
import { historyDays, type CollectionRecord, type HistoryRule, type KeptBy, type LoadRule, type MigrationStep, type ParentRule, type SchemaKind } from './log.ts';
import { fromTyped, isPlain, parseTyped, toTyped, typedBytes } from './typed-json.ts';
import type { BodyType } from './block.ts';
import { ID_EPOCH, isCount } from './block.ts';

/** A document as a collection with no schema holds it. */
export type Document = { _id: number } & Record<string, unknown>;

/**
 * One schema version's stored JSON (its `_id` in it) to the next's: an object. Its argument is `any` so a migration can
 * type it as the old shape (`({ title }: { title: string }) => …`); what it gives is checked to be an object.
 */
export type Migration = (json: any) => Record<string, unknown>;

/** A collection as the code declares it. The file's record of it follows this at open. */
export interface CollectionDeclaration<T = Document> {
    name: string;
    /** The record's zod schema (or zod codec): every record is encoded by it on write and decoded on read. None: anything. */
    schema?: z.ZodType;
    /** The schema's version (1 when left out): raised when its shape changes, with a migration. */
    version?: number;
    /** `{ 2: (json) => json' }`: the stored JSON of version 1 carried to version 2, and so on. */
    migrations?: Record<number, Migration>;
    /**
     * `forever` when left out. A rule by age (`{ days }`) is the one the collection starts with: changed at run time
     * (`updateCollection(name, { history: { days } })`, a setting), the file's rule stands from then on.
     */
    history?: HistoryRule;
    load?: LoadRule;
    parent?: ParentRule;
    /** Its records are kept only while a version of that collection names them by this field: a compaction drops the rest. */
    keptBy?: KeptBy;
    /** A record that can't be decoded at open stops the open (the user, the keys), rather than being left out. */
    strict?: boolean;
    /** The document's type, for the handle. Never set. */
    readonly __type?: T;
}

type DeclarationFields = Omit<CollectionDeclaration, 'schema' | '__type'>;

/** A collection declared by the code, typed by its zod schema. */
export function defineCollection<S extends z.ZodType>(declaration: DeclarationFields & { schema: S }): CollectionDeclaration<z.output<S>>;
export function defineCollection<T = Document>(declaration: DeclarationFields): CollectionDeclaration<T>;
export function defineCollection(declaration: CollectionDeclaration): CollectionDeclaration {
    if (!declaration.name || declaration.name.startsWith('system.')) throw new LedgerError('invalid', `A collection can't be named ${JSON.stringify(declaration.name)}`);
    if (declaration.version !== undefined && (!isCount(declaration.version) || !declaration.schema)) throw new LedgerError('invalid', `${declaration.name}: a version is a count, and needs a schema`);
    return declaration;
}

/** A collection at run time. */
export interface Col {
    n: number;
    name: string;
    /** As the file has it. */
    stored: CollectionRecord;
    kind: SchemaKind;
    declared: boolean;
    /** What checks a record: the declaration's zod schema, or one made from the file's JSON Schema. */
    schema: z.ZodType | null;
    /** The schema version records are written and read at. */
    version: number;
    /** The schema has an `_id` field: it is given the document's `_id` on encode and decode. One without (a strict object) is given none. */
    idField: boolean;
    migrations: Record<number, Migration>;
    /** False for a collection declared by code whose code isn't here: old versions are read as they were stored. */
    migrates: boolean;
    history: HistoryRule;
    load: LoadRule;
    parent: ParentRule | null;
    keptBy: KeptBy | null;
    strict: boolean;
    /** The current records, decoded, for a collection loaded at start; `null` for one loaded on demand. */
    current: Map<number, unknown> | null;
}

/**
 * The record collection 0 keeps for a declaration. With the file's record (`stored`): a rule by age declared, and one by
 * age in the file, the file's stands (it was set at run time).
 */
export function recordOf(declaration: CollectionDeclaration, stored?: CollectionRecord): CollectionRecord {
    const schema = declaration.schema;
    const declared = declaration.history ?? 'forever';
    const record: CollectionRecord = {
        name: declaration.name,
        kind: schema ? 'code' : 'none',
        history: stored && historyDays(declared) !== null && historyDays(stored.history) !== null ? stored.history : declared,
        load: declaration.load ?? 'start',
        parent: declaration.parent ?? null,
        version: schema ? (declaration.version ?? 1) : 0,
        schema: schema ? jsonSchemaOf(schema, declaration.name) : null
    };
    if (declaration.keptBy) record.keptBy = { ...declaration.keptBy };
    return record;
}

/**
 * A schema's stored shape as JSON Schema: what `encode` gives (a codec's date is its ISO string). One that can't be
 * converted is refused: stored as `{}`, the file's copy would accept anything, and `check` and a collection kept in the
 * file go by it.
 */
export function jsonSchemaOf(schema: z.ZodType, name: string): unknown {
    try {
        return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
    } catch (error) {
        throw new LedgerError('invalid', `${name}: its schema can't be stored as JSON Schema: ${message(error)}`, { cause: error });
    }
}

/** A zod schema from JSON Schema: for a collection kept in the file. */
export function schemaFromJson(json: unknown, name: string): z.ZodType {
    try {
        return z.fromJSONSchema(json as Parameters<typeof z.fromJSONSchema>[0]);
    } catch (error) {
        throw new LedgerError('invalid', `${name}: its JSON Schema can't be used: ${message(error)}`, { cause: error });
    }
}

/** A collection at run time, from its record in the file and the code's declaration of it, if any. */
export function colOf(n: number, stored: CollectionRecord, declaration: CollectionDeclaration | undefined): Col {
    if (declaration) {
        const wanted = recordOf(declaration, stored);
        if (stored.kind === 'code' && wanted.kind === 'code' && stored.version > wanted.version)
            throw new LedgerError(
                'newer',
                `${stored.name} is at schema version ${stored.version}, newer than this code's ${wanted.version}: run the newer release, or restore the backup made before it`
            );
        return {
            n,
            name: stored.name,
            stored,
            kind: wanted.kind,
            declared: true,
            schema: declaration.schema ?? null,
            version: wanted.version,
            idField: hasIdField(wanted.schema),
            migrations: declaration.migrations ?? {},
            migrates: true,
            history: wanted.history,
            load: wanted.load,
            parent: wanted.parent,
            keptBy: wanted.keptBy ?? null,
            strict: declaration.strict ?? false,
            current: wanted.load === 'start' ? new Map() : null
        };
    }
    const kept = stored.kind === 'file';
    return {
        n,
        name: stored.name,
        stored,
        kind: stored.kind,
        declared: false,
        schema: kept ? schemaFromJson(stored.schema, stored.name) : null,
        version: stored.version,
        idField: kept && hasIdField(stored.schema),
        migrations: kept ? stepsOf(stored.migrations ?? {}) : {},
        migrates: kept,
        history: stored.history,
        load: stored.load,
        parent: stored.parent,
        keptBy: stored.keptBy ?? null,
        strict: false,
        current: stored.load === 'start' ? new Map() : null
    };
}

/** Whether a JSON Schema names an `_id` property. */
function hasIdField(json: unknown): boolean {
    return isPlain(json) && isPlain(json.properties) && Object.prototype.hasOwnProperty.call(json.properties, '_id');
}

/** A file's migration steps as functions. */
function stepsOf(migrations: Record<string, MigrationStep[]>): Record<number, Migration> {
    const out: Record<number, Migration> = {};
    for (const [version, steps] of Object.entries(migrations)) out[Number(version)] = (json) => applySteps(json, steps);
    return out;
}

export function applySteps(json: Record<string, unknown>, steps: MigrationStep[]): Record<string, unknown> {
    const out = { ...json };
    for (const step of steps) {
        if ('rename' in step) {
            const [from, to] = step.rename;
            if (from in out) {
                out[to] = out[from];
                delete out[from];
            }
        } else if ('add' in step) {
            if (!(step.add.field in out)) out[step.add.field] = fromTyped(step.add.value);
        } else delete out[step.drop];
    }
    return out;
}

export function checkSteps(steps: unknown): MigrationStep[] {
    const ok =
        Array.isArray(steps) &&
        steps.every(
            (step) =>
                isPlain(step) &&
                Object.keys(step).length === 1 &&
                ((Array.isArray(step.rename) && step.rename.length === 2 && step.rename.every((field: unknown) => typeof field === 'string')) ||
                    (isPlain(step.add) && typeof step.add.field === 'string') ||
                    typeof step.drop === 'string')
        );
    if (!ok) throw new LedgerError('invalid', 'A migration is a list of steps: { rename: [from, to] }, { add: { field, value } } or { drop: field }');
    return (steps as MigrationStep[]).map((step) => ('add' in step ? { add: { field: step.add.field, value: toTyped(step.add.value) } } : step));
}

// ─── Records in and out ──────────────────────────────────────────────────────────────────────────────────────────────

export interface Encoded {
    t: BodyType;
    body: Buffer;
    /** As the next start will read it. */
    held: unknown;
    p: number | null;
}

/** A document for the file: checked, encoded, its `_id` taken out, as typed JSON (or bytes). Throws `invalid`. */
export function encodeDoc(col: Col, id: number, value: unknown): Encoded {
    if (value instanceof Uint8Array) {
        if (col.schema) throw new LedgerError('invalid', `${col.name} ${id}: bytes go only in a collection with no schema`);
        if (col.parent) throw new LedgerError('invalid', `${col.name} ${id}: bytes can't name a parent`);
        return { t: 'bytes', body: Buffer.from(value), held: new Uint8Array(value), p: null };
    }
    if (!isPlain(value)) throw new LedgerError('invalid', `${col.name} ${id}: a document is a plain object`);
    if (value._id !== undefined && value._id !== id) throw new LedgerError('invalid', `${col.name} ${id}: its _id can't be changed (${String(value._id)})`);
    let stored: Record<string, unknown>;
    if (col.schema) {
        let encoded: unknown;
        try {
            const { _id: _ignored, ...fields } = value;
            encoded = col.schema.encode(col.idField ? { ...fields, _id: id } : fields);
        } catch (error) {
            throw new LedgerError('invalid', `${col.name} ${id} is not valid: ${issues(error)}`, { cause: error });
        }
        if (!isPlain(encoded)) throw new LedgerError('invalid', `${col.name} ${id}: its schema doesn't encode it to an object`);
        // zod drops fields it doesn't know without a word: a misspelt one would look saved and be lost.
        const { _id: _given, ...fields } = value; // `_id` is the header's, whether the schema has it or not
        const dropped = droppedFields(fields, encoded);
        if (dropped.length) throw new LedgerError('invalid', `${col.name} ${id}: its schema has no ${dropped.length === 1 ? 'field' : 'fields'} ${dropped.join(', ')}`);
        stored = { ...encoded };
    } else stored = { ...value };
    delete stored._id;
    let body: Buffer;
    try {
        body = typedBytes(stored);
    } catch (error) {
        throw new LedgerError('invalid', `${col.name} ${id}: ${message(error)}`, { cause: error });
    }
    const held = decodeDoc(col, id, parseTyped(body), col.version);
    return { t: 'json', body, held, p: parentOf(col, id, held) };
}

/** The fields given (as `a.b` paths) that the schema left out; one given as `undefined` is no field. */
function droppedFields(given: unknown, kept: unknown, at = ''): string[] {
    if (Array.isArray(given) && Array.isArray(kept) && given.length === kept.length) return given.flatMap((item, k) => droppedFields(item, kept[k], `${at}${k}.`));
    if (!isPlain(given) || !isPlain(kept)) return [];
    return Object.entries(given).flatMap(([key, value]) => {
        if (value === undefined) return [];
        if (!Object.prototype.hasOwnProperty.call(kept, key)) return [`${at}${key}`];
        return droppedFields(value, kept[key], `${at}${key}.`);
    });
}

/** Stored JSON (typed, without `_id`) at schema version `s`, migrated to the collection's version and decoded. */
export function decodeDoc(col: Col, id: number, json: unknown, s: number): unknown {
    if (json instanceof Uint8Array) return json;
    if (!isPlain(json)) throw new LedgerError('invalid', `${col.name} ${id}: not a document`);
    let doc: Record<string, unknown> = { _id: id, ...json };
    if (s > col.version && col.migrates) throw new LedgerError('newer', `${col.name}: written at schema version ${s}, newer than ${col.version}`);
    if (col.migrates)
        for (let v = s + 1; v <= col.version; v++) {
            const step = col.migrations[v];
            // No step: the shape only grew (a field with a default, an optional one), so the record goes on as it is
            // and the schema below decides; one that needed a step fails there, and is left out as any record it refuses.
            if (!step) continue;
            doc = step(doc);
            if (!isPlain(doc)) throw new LedgerError('invalid', `${col.name} ${id}: the migration to version ${v} didn't give an object`);
        }
    if (!col.schema) return doc;
    let decoded: unknown;
    try {
        const { _id: _ignored, ...fields } = doc;
        decoded = col.schema.decode(col.idField ? doc : fields);
    } catch (error) {
        throw new LedgerError('invalid', issues(error), { cause: error });
    }
    // A schema without `_id` strips it: the document is given it back, as every document has one.
    return isPlain(decoded) && decoded._id !== id ? { ...decoded, _id: id } : decoded;
}

export function parentOf(col: Col, id: number, doc: unknown): number | null {
    if (!col.parent || !isPlain(doc)) return null;
    const parent = doc[col.parent.field];
    if (parent === undefined || parent === null) return null;
    if (!isCount(parent)) throw new LedgerError('parent', `${col.name} ${id}: ${col.parent.field} is not an id`);
    return parent;
}

function issues(error: unknown): string {
    if (error instanceof z.ZodError) return error.issues.map((issue) => `${issue.path.join('.') || 'the record'}: ${issue.message}`).join('; ');
    return message(error);
}

// ─── Filters ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Fields that must be equal (a `Date` by its time, an object by its JSON), or a function of the document. */
export type Filter<T> = Partial<Record<keyof T & string, unknown>> | ((doc: T) => boolean);
export type Sort<T> = Partial<Record<keyof T & string, 1 | -1>>;

export function matches<T>(doc: T, filter: Filter<T> | undefined): boolean {
    if (!filter) return true;
    if (typeof filter === 'function') return filter(doc);
    if (!isPlain(doc)) return false;
    return Object.entries(filter).every(([field, value]) => same(doc[field], value));
}

export function same(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    try {
        return JSON.stringify(toTyped(a)) === JSON.stringify(toTyped(b));
    } catch {
        return false;
    }
}

export function sorter<T>(sort: Sort<T>): (a: T, b: T) => number {
    const fields = Object.entries(sort) as [string, 1 | -1][];
    return (a, b) => {
        for (const [field, direction] of fields) {
            const order = compare((a as any)?.[field], (b as any)?.[field]);
            if (order) return order * direction;
        }
        return 0;
    };
}

/**
 * One order for any two values, the same every time: missing (`undefined`), then `null`, then `NaN` (and a date that
 * isn't one), then numbers (and bigints and dates, by value), strings, booleans, and anything else by its text.
 */
function compare(a: unknown, b: unknown): number {
    const x = a instanceof Date ? a.getTime() : a;
    const y = b instanceof Date ? b.getTime() : b;
    const rank = sortRank(x) - sortRank(y);
    if (rank) return rank;
    if (x === y || sortRank(x) < 3) return 0;
    if (typeof x === 'object' || typeof x === 'function' || typeof x === 'symbol') return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
    return (x as number) < (y as number) ? -1 : (x as number) > (y as number) ? 1 : 0;
}

function sortRank(value: unknown): number {
    if (value === undefined) return 0;
    if (value === null) return 1;
    if (typeof value === 'number' && Number.isNaN(value)) return 2;
    if (typeof value === 'number' || typeof value === 'bigint') return 3;
    if (typeof value === 'string') return 4;
    if (typeof value === 'boolean') return 5;
    return 6;
}

// ─── Ids ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How far ahead of now an `_id` the caller gives may be: one made on a computer whose clock is set wrong still fits. */
export const ID_AHEAD_MS = 12 * 60 * 60 * 1000;

/** The first id the package's id maker gives at `ms` (milliseconds since 1970). */
export function idAt(ms: number): number {
    return (ms - ID_EPOCH) * 1024;
}

/** The package's id maker: milliseconds since 2020 and a 10-bit counter, so ids sort by when they were made, below 2^53. */
export function idMaker(): () => number {
    let lastMs = 0;
    let counter = 0;
    return () => {
        const ms = Math.max(Date.now() - ID_EPOCH, lastMs);
        if (ms !== lastMs) {
            lastMs = ms;
            counter = 0;
        } else if (++counter > 1023) {
            lastMs = ms + 1;
            counter = 0;
        }
        return idAt(lastMs + ID_EPOCH) + counter;
    };
}
