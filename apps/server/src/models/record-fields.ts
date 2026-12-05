import { RECORD_LIMITS, RECORD_NAME_PATTERN, type RecordField, type RecordFieldInput, type RecordFieldKind, type RecordInfo, type RecordInput, type RecordValue } from '../types/index.ts';
import { RecordDateError, isDay, parseSaidDay, parseSaidMoment } from './record-dates.ts';

// A collection's fields (docs/records.md, Fields): to the stored JSON Schema (what the ledger checks) and `info` (what only
// people and the model read), and back; and a record as a caller gives it, made into what is stored: its defaults, its
// empty values taken out, a one-item list taken as a choice, dates as said worked out. Pure: the clock is passed in.

/** A JSON Schema object, as kept in a collection's record. */
export type JsonSchema = Record<string, unknown>;

/** What makes a collection, besides its fields. */
export interface RecordCollectionWords {
    description: string;
    noun?: [string, string] | undefined;
    /** The field that names a record. */
    title?: string | null | undefined;
    icon?: string | undefined;
}

/** What a collection's record keeps: the checks, and the words. */
export interface StoredFields {
    schema: JsonSchema;
    info: RecordInfo;
}

/** The kind in words, as the tools say it. */
export const KIND_WORDS: Record<RecordFieldKind, string> = {
    text: 'text',
    number: 'number',
    yesNo: 'yes or no',
    choice: 'choice',
    date: 'date',
    datetime: 'date and time'
};

function isPlain(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A field as given, made plain: `required` set, an option that isn't its kind's left out. */
export function normalizeField(input: RecordFieldInput): RecordField {
    const field: RecordField = { name: input.name, kind: input.kind, required: input.required ?? false };
    if (input.description) field.description = input.description;
    if (input.default !== undefined && input.default !== '') field.default = input.default;
    if (input.kind === 'number') {
        if (input.unit) field.unit = input.unit;
        if (input.min !== undefined) field.min = input.min;
        if (input.max !== undefined) field.max = input.max;
        if (input.integer) field.integer = true;
    }
    if (input.kind === 'text' && input.max !== undefined && input.max !== RECORD_LIMITS.text) field.max = input.max;
    if (input.kind === 'choice' && input.options) field.options = [...input.options];
    return field;
}

/** What is wrong with a collection's fields, in words the model can act on (none: they are fine). */
export function checkFields(fields: readonly (RecordFieldInput | RecordField)[]): string[] {
    const issues: string[] = [];
    if (fields.length < 1) issues.push('A collection needs at least one field.');
    if (fields.length > RECORD_LIMITS.fields) issues.push(`A collection has at most ${RECORD_LIMITS.fields} fields (got ${fields.length}).`);
    const seen = new Set<string>();
    for (const field of fields) {
        const name = field.name;
        const at = `Field ${name}`;
        if (!RECORD_NAME_PATTERN.test(name)) issues.push(`Field "${name}": a name is a letter, then letters and digits, at most 40, camelCase ("bodyFat").`);
        if (seen.has(name.toLowerCase())) issues.push(`${at}: there is another field by that name.`);
        seen.add(name.toLowerCase());
        const { kind } = field;
        if (field.unit !== undefined && kind !== 'number') issues.push(`${at}: only a number has a unit.`);
        if (field.integer !== undefined && field.integer && kind !== 'number') issues.push(`${at}: only a number can be whole (integer).`);
        if (field.min !== undefined && kind !== 'number') issues.push(`${at}: only a number has a min.`);
        if (field.max !== undefined && kind !== 'number' && kind !== 'text') issues.push(`${at}: only a number has a max (a text's max is its characters).`);
        if (field.options !== undefined && kind !== 'choice') issues.push(`${at}: only a choice has options.`);
        if (kind === 'choice') {
            const options = field.options ?? [];
            if (!options.length) issues.push(`${at}: a choice needs its options (1 to ${RECORD_LIMITS.options}).`);
            if (options.length > RECORD_LIMITS.options) issues.push(`${at}: at most ${RECORD_LIMITS.options} options.`);
            const lower = options.map((option) => option.toLowerCase());
            if (new Set(lower).size !== lower.length) issues.push(`${at}: two options are alike.`);
            for (const option of options) if (!option.trim() || option.length > RECORD_LIMITS.option) issues.push(`${at}: an option is 1 to ${RECORD_LIMITS.option} characters ("${option}").`);
        }
        if (kind === 'text' && field.max !== undefined && (!Number.isInteger(field.max) || field.max < 1 || field.max > RECORD_LIMITS.textMax))
            issues.push(`${at}: a text's max is 1 to ${RECORD_LIMITS.textMax} characters.`);
        if (kind === 'number' && field.min !== undefined && field.max !== undefined && field.min > field.max) issues.push(`${at}: its min is more than its max.`);
        if (field.description !== undefined && field.description.length > RECORD_LIMITS.fieldDescription) issues.push(`${at}: a description is at most ${RECORD_LIMITS.fieldDescription} characters.`);
        if (field.default !== undefined) {
            const problem = defaultProblem({ ...normalizeField({ ...field, required: field.required ?? false } as RecordFieldInput), default: undefined }, field.default);
            if (problem) issues.push(`${at}: its default ${problem}.`);
        }
    }
    return issues;
}

/** Why a default doesn't fit its field, or null. */
function defaultProblem(field: RecordField, value: RecordValue): string | null {
    switch (field.kind) {
        case 'datetime':
            return value === 'now' ? null : 'of a date and time is "now"';
        case 'date':
            return value === 'today' || (typeof value === 'string' && isDay(value)) ? null : 'of a date is "today" or a day ("2026-12-05")';
        default:
            return valueProblem(field, value);
    }
}

/** Why a value doesn't fit its field as stored, or null: the checks the stored schema makes, in words. */
export function valueProblem(field: RecordField, value: unknown): string | null {
    switch (field.kind) {
        case 'text':
            if (typeof value !== 'string') return `must be text (got ${shown(value)})`;
            if (!value) return 'is empty';
            if (value.length > (field.max ?? RECORD_LIMITS.text)) return `is at most ${field.max ?? RECORD_LIMITS.text} characters (got ${value.length})`;
            return null;
        case 'number':
            if (typeof value !== 'number' || !Number.isFinite(value)) return `must be a number (got ${shown(value)})`;
            if (field.integer && !Number.isInteger(value)) return `must be a whole number (got ${value})`;
            if (field.min !== undefined && value < field.min) return `is at least ${field.min} (got ${value})`;
            if (field.max !== undefined && value > field.max) return `is at most ${field.max} (got ${value})`;
            return null;
        case 'yesNo':
            return typeof value === 'boolean' ? null : `must be yes or no (got ${shown(value)})`;
        case 'choice':
            return typeof value === 'string' && (field.options ?? []).includes(value) ? null : `must be one of ${(field.options ?? []).join(', ')} (got ${shown(value)})`;
        case 'date':
            return typeof value === 'string' && isDay(value) ? null : `must be a day, "2026-12-05" (got ${shown(value)})`;
        case 'datetime':
            return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) && !Number.isNaN(Date.parse(value))
                ? null
                : `must be a date and time (got ${shown(value)})`;
    }
}

function shown(value: unknown): string {
    if (typeof value === 'string') return `'${value.length > 40 ? `${value.slice(0, 39)}…` : value}'`;
    return JSON.stringify(value) ?? String(value);
}

/** A field's JSON Schema: what the ledger checks. */
function fieldSchema(field: RecordField): JsonSchema {
    switch (field.kind) {
        case 'text':
            return { type: 'string', minLength: 1, maxLength: field.max ?? RECORD_LIMITS.text };
        case 'number':
            return { type: field.integer ? 'integer' : 'number', ...(field.min !== undefined ? { minimum: field.min } : {}), ...(field.max !== undefined ? { maximum: field.max } : {}) };
        case 'yesNo':
            return { type: 'boolean' };
        case 'choice':
            return { type: 'string', enum: [...(field.options ?? [])] };
        case 'date':
            return { type: 'string', format: 'date' };
        case 'datetime':
            return { type: 'string', format: 'date-time' };
    }
}

/** A collection's fields and words as its record keeps them: `schema` (checked) and `info` (words only). */
export function fieldsToStored(fields: readonly RecordField[], words: RecordCollectionWords): StoredFields {
    const properties: Record<string, JsonSchema> = {};
    const notes: NonNullable<RecordInfo['fields']> = {};
    for (const field of fields) {
        properties[field.name] = fieldSchema(field);
        const note: { description?: string; unit?: string; default?: RecordValue } = {};
        if (field.description) note.description = field.description;
        if (field.unit) note.unit = field.unit;
        if (field.default !== undefined) note.default = field.default;
        if (Object.keys(note).length) notes[field.name] = note;
    }
    const required = fields.filter((field) => field.required).map((field) => field.name);
    const schema: JsonSchema = { type: 'object', properties, required, additionalProperties: false };
    const info: RecordInfo = { description: words.description };
    if (words.noun) info.noun = [words.noun[0], words.noun[1]];
    if (words.title) info.title = words.title;
    if (words.icon) info.icon = words.icon;
    if (Object.keys(notes).length) info.fields = notes;
    return { schema, info };
}

/** A collection's fields from its record: the kind read from the schema, the words from `info`. */
export function storedToFields(schema: unknown, info: RecordInfo | undefined): RecordField[] {
    if (!isPlain(schema) || !isPlain(schema.properties)) return [];
    const required = new Set(Array.isArray(schema.required) ? schema.required.filter((name): name is string => typeof name === 'string') : []);
    const fields: RecordField[] = [];
    for (const [name, property] of Object.entries(schema.properties)) {
        if (!isPlain(property)) continue;
        const kind = kindOf(property);
        const field: RecordField = { name, kind, required: required.has(name) };
        const note = info?.fields?.[name];
        if (note?.description) field.description = note.description;
        if (note?.default !== undefined) field.default = note.default;
        if (kind === 'number') {
            if (note?.unit) field.unit = note.unit;
            if (typeof property.minimum === 'number') field.min = property.minimum;
            if (typeof property.maximum === 'number') field.max = property.maximum;
            if (property.type === 'integer') field.integer = true;
        }
        if (kind === 'text' && typeof property.maxLength === 'number' && property.maxLength !== RECORD_LIMITS.text) field.max = property.maxLength;
        if (kind === 'choice') field.options = (property.enum as unknown[]).filter((option): option is string => typeof option === 'string');
        fields.push(field);
    }
    return fields;
}

/** A field's kind from its JSON Schema. */
function kindOf(property: Record<string, unknown>): RecordFieldKind {
    if (Array.isArray(property.enum)) return 'choice';
    if (property.type === 'boolean') return 'yesNo';
    if (property.type === 'number' || property.type === 'integer') return 'number';
    if (property.format === 'date') return 'date';
    if (property.format === 'date-time') return 'datetime';
    return 'text';
}

/** What a record is called, made from the collection's name: `oilChange` → "oil change", "oil changes". */
export function nounFromName(name: string): [string, string] {
    const one = name
        .replace(/^user\./, '')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase();
    const many = /(s|x|z|ch|sh)$/.test(one) ? `${one}es` : /[^aeiou]y$/.test(one) ? `${one.slice(0, -1)}ies` : `${one}s`;
    return [one, many];
}

/** A name made into words for a person: `bodyFat` → "Body fat". */
export function nameWords(name: string): string {
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The field that names a record: the one given, else the first required text, the first text, the first date, or none. */
export function titleFieldOf(fields: readonly RecordField[], title: string | undefined | null): string | null {
    if (title && fields.some((field) => field.name === title)) return title;
    return (
        fields.find((field) => field.kind === 'text' && field.required)?.name ??
        fields.find((field) => field.kind === 'text')?.name ??
        fields.find((field) => field.kind === 'date' || field.kind === 'datetime')?.name ??
        null
    );
}

/** A field in words for the model: "on: date, required, default today", "cost: number ($)", "meal: one of Lunch, Dinner". */
export function fieldWords(field: RecordField): string {
    const kind =
        field.kind === 'choice'
            ? `one of ${(field.options ?? []).join(', ')}`
            : field.kind === 'number'
              ? `${field.integer ? 'whole number' : 'number'}${field.unit ? ` (${field.unit})` : ''}${field.min !== undefined ? `, at least ${field.min}` : ''}${field.max !== undefined ? `, at most ${field.max}` : ''}`
              : field.kind === 'text' && field.max !== undefined
                ? `text, at most ${field.max} characters`
                : KIND_WORDS[field.kind];
    const parts = [kind];
    if (field.required) parts.push('required');
    if (field.default !== undefined) parts.push(`default ${String(field.default)}`);
    if (field.description) parts.push(field.description.replace(/\.$/, ''));
    return `${field.name}: ${parts.join(', ')}`;
}

/** A record made ready to store, and what is wrong with it. */
export interface PreparedRecord {
    record: Record<string, RecordValue>;
    issues: string[];
}

/**
 * A record as a caller gave it, made into what is stored (docs/records.md, Records): an unknown field refused; `null`,
 * `""` and an empty list are none (on a change: the field taken off); a one-item list is a choice; text, numbers, yes or
 * no taken from words where they plainly are ("79", "yes"); dates as said worked out in the owner's time zone. With
 * `current` (a change): merged over it. Without (an add): the defaults filled in. Then each value and `required` checked.
 */
export function prepareRecord(fields: readonly RecordField[], input: RecordInput, options: { now: Date; current?: Record<string, unknown> }): PreparedRecord {
    const issues: string[] = [];
    const byName = new Map(fields.map((field) => [field.name, field]));
    const record: Record<string, RecordValue> = {};
    /** Fields whose value was refused: not said again to be missing. */
    const refused = new Set<string>();
    if (options.current) for (const [key, value] of Object.entries(options.current)) if (key !== '_id' && byName.has(key)) record[key] = value as RecordValue;
    for (const [key, raw] of Object.entries(input)) {
        if (key === '_id') continue;
        const field = byName.get(key) ?? fields.find((item) => item.name.toLowerCase() === key.toLowerCase());
        if (!field) {
            issues.push(`has no field '${key}' (fields: ${fields.map((item) => item.name).join(', ')})`);
            continue;
        }
        const value = valueOf(field, raw, options.now);
        if (value === undefined) delete record[field.name];
        else if (typeof value === 'object') {
            refused.add(field.name);
            issues.push(value.problem.startsWith(':') ? `${field.name}${value.problem}` : `${field.name} ${value.problem}`);
        } else record[field.name] = value;
    }
    if (!options.current)
        for (const field of fields) {
            if (record[field.name] !== undefined || field.default === undefined || Object.prototype.hasOwnProperty.call(input, field.name)) continue;
            if (field.kind === 'datetime' && field.default === 'now') record[field.name] = options.now.toISOString();
            else if (field.kind === 'date' && field.default === 'today') record[field.name] = parseSaidDay('today', options.now);
            else record[field.name] = field.default;
        }
    for (const field of fields) {
        const value = record[field.name];
        if (value === undefined) {
            if (field.required && !refused.has(field.name)) issues.push(`${field.name} is required`);
            continue;
        }
        const problem = valueProblem(field, value);
        if (problem) issues.push(`${field.name} ${problem}`);
    }
    // In the fields' order, as the schema lists them.
    const ordered: Record<string, RecordValue> = {};
    for (const field of fields) if (record[field.name] !== undefined) ordered[field.name] = record[field.name]!;
    return { record: ordered, issues };
}

/** One value as given, as stored: `undefined` for none, or what is wrong with it. */
function valueOf(field: RecordField, raw: unknown, now: Date): RecordValue | undefined | { problem: string } {
    let value = raw;
    if (Array.isArray(value)) {
        if (value.length === 0) return undefined;
        if (value.length > 1 || field.kind !== 'choice') return { problem: `takes one value (got a list of ${value.length})` };
        value = value[0];
    }
    if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return undefined;
    switch (field.kind) {
        case 'text':
            return typeof value === 'number' || typeof value === 'boolean' ? String(value) : (value as string);
        case 'number': {
            if (typeof value === 'string') {
                const text = value.trim().replace(/,/g, '');
                if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return Number(text);
            }
            return value as RecordValue;
        }
        case 'yesNo':
            if (typeof value === 'string') {
                const text = value.trim().toLowerCase();
                if (['yes', 'true', 'y'].includes(text)) return true;
                if (['no', 'false', 'n'].includes(text)) return false;
            }
            return value as RecordValue;
        case 'choice': {
            if (typeof value !== 'string') return value as RecordValue;
            const exact = field.options?.find((option) => option === value) ?? field.options?.find((option) => option.toLowerCase() === value.trim().toLowerCase());
            return exact ?? value;
        }
        case 'date':
            if (typeof value !== 'string') return { problem: `must be a day (got ${shown(value)})` };
            try {
                return parseSaidDay(value, now);
            } catch (error) {
                if (error instanceof RecordDateError) return { problem: `: ${error.message}` };
                throw error;
            }
        case 'datetime':
            if (typeof value !== 'string') return { problem: `must be a date and time (got ${shown(value)})` };
            try {
                return parseSaidMoment(value, now).toISOString();
            } catch (error) {
                if (error instanceof RecordDateError) return { problem: `: ${error.message}` };
                throw error;
            }
    }
}
