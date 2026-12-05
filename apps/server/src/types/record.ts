import z from 'zod';

import { IdSchema } from './common.ts';

// Records (docs/records.md): collections the owner keeps by talking, `user.<name>` in the ledger, each with its fields
// (kept as JSON Schema in its record in collection 0, with its words in `info`), and one query for the tools and the
// views. Plain interfaces of the same shapes are in `apps/api`.

/** The prefix of every collection Records keeps, and of nothing else. */
export const USER_COLLECTION_PREFIX = 'user.';

/** The limits (docs/records.md, Limits and safety): each one constant. */
export const RECORD_LIMITS = {
    /** Collections in all. */
    collections: 100,
    /** Fields in a collection. */
    fields: 30,
    /** Records in one collection, and in all. */
    records: 100_000,
    recordsInAll: 250_000,
    /** A record as stored, in bytes. */
    recordBytes: 32 * 1024,
    /** A text field's most characters: unless set, and at most. */
    text: 1000,
    textMax: 20_000,
    /** A choice's options, and each one's characters. */
    options: 50,
    option: 60,
    /** A collection's or a field's name. */
    name: 40,
    /** A collection's description, a field's. */
    description: 300,
    fieldDescription: 200,
    /** A unit's characters, an icon's. */
    unit: 20,
    icon: 16,
    /** Records in one add, change or delete. */
    perCall: 50,
    /** Rows in one query: the tool's most and its default; a view's most and its default. */
    toolRows: 200,
    toolRowsDefault: 20,
    viewRows: 5000,
    viewRowsDefault: 1000,
    /** Values in an `in`. */
    inValues: 50
} as const;

/** A collection's or a field's name: a letter, then letters and digits, camelCase, as a key in code. */
export const RECORD_NAME_PATTERN = /^[a-z][a-zA-Z0-9]{0,39}$/;
export const RecordNameSchema = z.string().regex(RECORD_NAME_PATTERN, 'a name is a letter, then letters and digits, at most 40, camelCase: "oilChange"');

/** A collection's whole name: `user.` and a name (`user.meal`). */
export const UserCollectionNameSchema = z.string().regex(/^user\.[a-z][a-zA-Z0-9]{0,39}$/, 'a collection is user. and a name: "user.meal"');

/** What a field holds. */
export const RECORD_FIELD_KINDS = ['text', 'number', 'yesNo', 'choice', 'date', 'datetime'] as const;
export type RecordFieldKind = (typeof RECORD_FIELD_KINDS)[number];

/** A value of a field: a date is a string (`"2026-12-05"`, or an instant in UTC). */
export type RecordValue = string | number | boolean;
const RecordDefaultSchema = z.union([z.string().max(RECORD_LIMITS.textMax), z.number(), z.boolean()]);

/** A field as given to make a collection or add to one. */
export const RecordFieldInputSchema = z
    .object({
        name: RecordNameSchema,
        kind: z.enum(RECORD_FIELD_KINDS),
        required: z.boolean().optional(),
        description: z.string().trim().max(RECORD_LIMITS.fieldDescription).optional(),
        /** A value of its kind, used when a record is added without one: `"now"` for a datetime, `"today"` for a date. */
        default: RecordDefaultSchema.optional(),
        /** A label, shown and said, never converted: `"kcal"`. A number's. */
        unit: z.string().trim().min(1).max(RECORD_LIMITS.unit).optional(),
        /** A choice's. */
        options: z.array(z.string().trim().min(1).max(RECORD_LIMITS.option)).min(1).max(RECORD_LIMITS.options).optional(),
        /** A number's least and most; a text's most characters (`max`). */
        min: z.number().optional(),
        max: z.number().optional(),
        /** A number's: whole. */
        integer: z.boolean().optional()
    })
    .strict();
export type RecordFieldInput = z.output<typeof RecordFieldInputSchema>;

/** A field as Records reads it from the stored schema and info. */
export interface RecordField {
    name: string;
    kind: RecordFieldKind;
    required: boolean;
    description?: string;
    default?: RecordValue;
    unit?: string;
    options?: string[];
    min?: number;
    max?: number;
    integer?: boolean;
}

/** `[one, many]`: what a record is called ("meal", "meals"). */
const NounSchema = z.tuple([z.string().trim().min(1).max(RECORD_LIMITS.name), z.string().trim().min(1).max(RECORD_LIMITS.name)]);

/** `records__create_collection`. */
export const RecordCollectionCreateSchema = z
    .object({
        /** With or without `user.`. */
        name: z
            .string()
            .trim()
            .min(1)
            .max(RECORD_LIMITS.name + USER_COLLECTION_PREFIX.length),
        description: z.string().trim().min(1).max(RECORD_LIMITS.description),
        fields: z.array(RecordFieldInputSchema).min(1).max(RECORD_LIMITS.fields),
        noun: NounSchema.optional(),
        /** The field that names a record. */
        title: RecordNameSchema.optional(),
        icon: z.string().trim().max(RECORD_LIMITS.icon).optional()
    })
    .strict();
export type RecordCollectionCreate = z.output<typeof RecordCollectionCreateSchema>;

/** A field's options changed (`records__change_collection`'s `change`): `null` takes one off. Its kind can't change. */
export const RecordFieldChangeSchema = z
    .object({
        name: RecordNameSchema,
        /** Only to be refused in words: a kind isn't changed in v1. */
        kind: z.enum(RECORD_FIELD_KINDS).optional(),
        required: z.boolean().optional(),
        description: z.string().trim().max(RECORD_LIMITS.fieldDescription).nullable().optional(),
        default: RecordDefaultSchema.nullable().optional(),
        unit: z.string().trim().min(1).max(RECORD_LIMITS.unit).nullable().optional(),
        options: z.array(z.string().trim().min(1).max(RECORD_LIMITS.option)).min(1).max(RECORD_LIMITS.options).optional(),
        min: z.number().nullable().optional(),
        max: z.number().nullable().optional(),
        integer: z.boolean().optional(),
        /** Made required: the value given to the records that have none. */
        fill: RecordDefaultSchema.optional()
    })
    .strict();
export type RecordFieldChange = z.output<typeof RecordFieldChangeSchema>;

/** `records__change_collection`: a rename alone, or any of the rest, in one change. */
export const RecordCollectionChangeSchema = z
    .object({
        /** The collection's new name, with or without `user.`: a call of its own. */
        rename: z
            .string()
            .trim()
            .min(1)
            .max(RECORD_LIMITS.name + USER_COLLECTION_PREFIX.length)
            .optional(),
        description: z.string().trim().min(1).max(RECORD_LIMITS.description).optional(),
        noun: NounSchema.optional(),
        title: RecordNameSchema.nullable().optional(),
        icon: z.string().trim().max(RECORD_LIMITS.icon).optional(),
        /** Fields added, at the end; a required one with `fill`, the value for the records already there. */
        add: z
            .array(RecordFieldInputSchema.extend({ fill: RecordDefaultSchema.optional() }))
            .max(RECORD_LIMITS.fields)
            .optional(),
        /** `[from, to]`. */
        renameFields: z
            .array(z.tuple([RecordNameSchema, RecordNameSchema]))
            .max(RECORD_LIMITS.fields)
            .optional(),
        drop: z.array(RecordNameSchema).max(RECORD_LIMITS.fields).optional(),
        change: z.array(RecordFieldChangeSchema).max(RECORD_LIMITS.fields).optional()
    })
    .strict();
export type RecordCollectionChange = z.output<typeof RecordCollectionChangeSchema>;

/** A value as a caller gives it: `null` or `""` is none; a one-item list is a choice (A2UI's `ChoicePicker`). */
export const RecordInputValueSchema = z.union([z.string().max(RECORD_LIMITS.textMax), z.number(), z.boolean(), z.null(), z.array(z.string().max(RECORD_LIMITS.textMax)).max(5)]);
export const RecordInputSchema = z.record(z.string().max(RECORD_LIMITS.name), RecordInputValueSchema);
export type RecordInput = z.output<typeof RecordInputSchema>;

/** `POST /assistant/record/:collection`. */
export const RecordAddSchema = z.object({ records: z.array(RecordInputSchema).min(1).max(RECORD_LIMITS.perCall) }).strict();
export type RecordAdd = z.output<typeof RecordAddSchema>;

/** `PATCH /assistant/record/:collection`: `null` empties a field. */
export const RecordChangeSchema = z
    .object({
        changes: z
            .array(z.object({ id: IdSchema, fields: RecordInputSchema }).strict())
            .min(1)
            .max(RECORD_LIMITS.perCall)
    })
    .strict();
export type RecordChange = z.output<typeof RecordChangeSchema>;

/** `POST /assistant/record/:collection/delete`. */
export const RecordDeleteSchema = z.object({ ids: z.array(IdSchema).min(1).max(RECORD_LIMITS.perCall) }).strict();

/** `POST /assistant/record/:collection/purge`: the collection's whole name, typed. */
export const RecordPurgeSchema = z.object({ confirm: z.string().max(80) }).strict();

/** `/assistant/record/:collection`. */
export const RecordCollectionParamsSchema = z.object({ collection: UserCollectionNameSchema });

// ─── The query ───────────────────────────────────────────────────────────────────────────────────────────────────────

const ScalarSchema = z.union([z.string().max(RECORD_LIMITS.textMax), z.number(), z.boolean()]);

/** What a field must be: every operator given must hold. */
export const RecordOperatorsSchema = z
    .object({
        eq: ScalarSchema,
        ne: ScalarSchema,
        in: z
            .array(z.union([z.string().max(RECORD_LIMITS.textMax), z.number()]))
            .min(1)
            .max(RECORD_LIMITS.inValues),
        contains: z.string().trim().min(1).max(200),
        gt: z.number(),
        gte: z.number(),
        lt: z.number(),
        lte: z.number(),
        on: z.string().max(40),
        after: z.string().max(40),
        before: z.string().max(40),
        empty: z.boolean()
    })
    .partial()
    .strict();
export type RecordOperators = z.output<typeof RecordOperatorsSchema>;
export const RECORD_OPERATORS = ['eq', 'ne', 'in', 'contains', 'gt', 'gte', 'lt', 'lte', 'on', 'after', 'before', 'empty'] as const;
export type RecordOperator = (typeof RECORD_OPERATORS)[number];

const QueryFieldsSchema = z.object({
    /** Fields and what they must be, all of them: a plain value is "equal". */
    where: z.record(z.string().max(RECORD_LIMITS.name), z.union([ScalarSchema, RecordOperatorsSchema])).optional(),
    /** `[field or _id, "asc" | "desc"]`. */
    sort: z.tuple([z.string().max(RECORD_LIMITS.name), z.enum(['asc', 'desc'])]).optional(),
    limit: z.int().min(1).max(RECORD_LIMITS.viewRows).optional(),
    skip: z.int().min(0).max(RECORD_LIMITS.records).optional(),
    /** One figure, over every record that matches: at most one of these. */
    sum: z.string().max(RECORD_LIMITS.name).optional(),
    avg: z.string().max(RECORD_LIMITS.name).optional(),
    min: z.string().max(RECORD_LIMITS.name).optional(),
    max: z.string().max(RECORD_LIMITS.name).optional(),
    /** `true`: how many match; a field: how many match and have a value in it. */
    count: z.union([z.literal(true), z.string().max(RECORD_LIMITS.name)]).optional()
});

/** A query (docs/records.md, The query): the tool's, a view's source, the screen's. Checked against the fields by `RecordModel`. */
export const RecordQuerySchema = QueryFieldsSchema.extend({ collection: UserCollectionNameSchema }).strict();
export type RecordQuery = z.output<typeof RecordQuerySchema>;

/** `POST /assistant/record/:collection/find`: a query, less its collection (the path's). */
export const RecordFindSchema = QueryFieldsSchema.strict();
export type RecordFind = z.output<typeof RecordFindSchema>;

/** A record as a query gives it: `_id` and its fields, a `datetime` as its ISO string, a `date` as `"2026-12-05"`. */
export type RecordRow = { _id: number } & { [field: string]: RecordValue };

/** Rows, with how many matched; or one figure (a `min` or `max` of a date: its string), with the records it is over. */
export type RecordQueryResult = { kind: 'rows'; rows: RecordRow[]; total: number } | { kind: 'figure'; value: number | string | null; count: number };

/** A collection as the routes and the tools give it. */
export interface RecordCollectionView {
    /** `user.meal`. */
    name: string;
    description: string;
    noun: [string, string];
    /** The field naming a record. */
    title: string | null;
    icon: string;
    fields: RecordField[];
    count: number;
    /** When the newest record was added (ISO). */
    last: string | null;
    /** The views that may change it or read it in a source (docs/a2ui.md, Saved views). */
    views: { id: number; name: string }[];
    /** The skills naming it: empty until skills have `collections`. */
    skills: { id: number; name: string }[];
}

/** A collection's words, as kept in its record's `info` (docs/records.md, Where the fields are kept). Read leniently. */
export const RecordInfoSchema = z.object({
    description: z.string().catch(''),
    noun: NounSchema.optional().catch(undefined),
    title: z.string().optional().catch(undefined),
    icon: z.string().optional().catch(undefined),
    fields: z
        .record(z.string(), z.object({ description: z.string().optional(), unit: z.string().optional(), default: RecordDefaultSchema.optional() }).catch({}))
        .optional()
        .catch(undefined)
});
export type RecordInfo = z.output<typeof RecordInfoSchema>;
