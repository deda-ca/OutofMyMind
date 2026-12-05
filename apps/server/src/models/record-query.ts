import { RECORD_OPERATORS, type RecordField, type RecordFieldKind, type RecordOperator, type RecordOperators, type RecordQuery, type RecordQueryResult, type RecordRow } from '../types/index.ts';
import { RecordDateError, localDay, resolveRelative } from './record-dates.ts';

// The query (docs/records.md, The query): one shape for records__find, a view's sources and the screen. Checked against
// the collection's fields, its dates resolved with a clock in the owner's time zone, then run over the records: matched,
// sorted, paged, or added up into one figure. Pure.

/** A figure a query asks for. */
export type RecordFigure = 'sum' | 'avg' | 'min' | 'max' | 'count';
const FIGURES: readonly RecordFigure[] = ['sum', 'avg', 'min', 'max', 'count'];

/** A query checked: each condition a test of a value, the sort, the page, the figure. */
export interface CheckedQuery {
    collection: string;
    conditions: { field: string; test: (value: unknown) => boolean }[];
    sort: { field: string; desc: boolean };
    limit: number;
    skip: number;
    figure: { op: RecordFigure; field: string | null } | null;
    /** The fields, by name, as checked. */
    fields: ReadonlyMap<string, RecordField>;
}

/** Where a query is run from: the clock, and the default and most rows (the tool's 20 and 200; a view's 1,000 and 5,000). */
export interface QueryOptions {
    now: Date;
    defaultLimit: number;
    maxLimit: number;
}

/** Which operators fit a kind. */
const OPERATORS_OF: Record<RecordFieldKind, readonly RecordOperator[]> = {
    text: ['eq', 'ne', 'in', 'contains', 'empty'],
    number: ['gt', 'gte', 'lt', 'lte', 'eq', 'ne', 'in', 'empty'],
    yesNo: ['eq', 'ne', 'empty'],
    choice: ['eq', 'ne', 'in', 'empty'],
    date: ['on', 'after', 'before', 'eq', 'ne', 'empty'],
    datetime: ['on', 'after', 'before', 'eq', 'ne', 'empty']
};

/** What an operator is for, in words. */
const OPERATOR_FOR: Partial<Record<RecordOperator, string>> = {
    contains: 'text',
    in: 'text, choices and numbers',
    gt: 'numbers',
    gte: 'numbers',
    lt: 'numbers',
    lte: 'numbers',
    on: 'dates',
    after: 'dates',
    before: 'dates'
};

const A_KIND: Record<RecordFieldKind, string> = { text: 'text', number: 'a number', yesNo: 'yes or no', choice: 'a choice', date: 'a date', datetime: 'a date and time' };

/** Text compared without case or accents: "Café" is "cafe". */
export function folded(text: string): string {
    return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '';

/**
 * A query checked against a collection's fields, its dates resolved: the checked query, or the problems in words the
 * model can act on ("where.calories: contains is for text; calories is a number (use gt, gte, lt, lte, eq, ne, in, empty)").
 */
export function checkQuery(query: RecordQuery, fields: readonly RecordField[], options: QueryOptions): { query: CheckedQuery } | { issues: string[] } {
    const issues: string[] = [];
    const byName = new Map(fields.map((field) => [field.name, field]));
    const names = fields.map((field) => field.name).join(', ');
    const fieldOf = (name: string, where: string): RecordField | null => {
        const field = byName.get(name);
        if (!field) issues.push(`${where}: ${query.collection} has no field '${name}' (fields: ${names})`);
        return field ?? null;
    };

    const conditions: CheckedQuery['conditions'] = [];
    for (const [name, wanted] of Object.entries(query.where ?? {})) {
        const field = fieldOf(name, `where.${name}`);
        if (!field) continue;
        const operators: RecordOperators = wanted !== null && typeof wanted === 'object' ? wanted : { eq: wanted };
        const given = Object.keys(operators) as RecordOperator[];
        if (!given.length) issues.push(`where.${name}: give an operator (${OPERATORS_OF[field.kind].join(', ')})`);
        for (const op of given) {
            if (!(RECORD_OPERATORS as readonly string[]).includes(op)) {
                issues.push(`where.${name}: ${op} isn't an operator (${RECORD_OPERATORS.join(', ')})`);
                continue;
            }
            if (!OPERATORS_OF[field.kind].includes(op)) {
                issues.push(`where.${name}: ${op} is for ${OPERATOR_FOR[op] ?? 'other fields'}; ${name} is ${A_KIND[field.kind]} (use ${OPERATORS_OF[field.kind].join(', ')})`);
                continue;
            }
            const test = testOf(field, op, operators[op], options.now, (problem) => issues.push(`where.${name}.${op}: ${problem}`));
            if (test) conditions.push({ field: name, test });
        }
    }

    let sort: CheckedQuery['sort'];
    if (query.sort) {
        const [name, direction] = query.sort;
        if (name !== '_id') fieldOf(name, 'sort');
        sort = { field: name, desc: direction === 'desc' };
    } else {
        const dated = fields.find((field) => field.kind === 'datetime' || field.kind === 'date');
        sort = { field: dated?.name ?? '_id', desc: true };
    }

    const asked = FIGURES.filter((op) => query[op] !== undefined);
    let figure: CheckedQuery['figure'] = null;
    if (asked.length > 1) issues.push(`Ask for one figure at a time: ${asked.join(' and ')} were given (one of sum, avg, min, max, count).`);
    else if (asked.length === 1) {
        const op = asked[0]!;
        const target = query[op];
        if (op === 'count' && target === true) figure = { op, field: null };
        else if (typeof target === 'string') {
            const field = fieldOf(target, op);
            if (field) {
                if ((op === 'sum' || op === 'avg') && field.kind !== 'number')
                    issues.push(`${op}: ${op} is of a number; ${target} is ${A_KIND[field.kind]}${field.kind === 'date' || field.kind === 'datetime' ? ' (min and max take dates)' : ''}`);
                else if ((op === 'min' || op === 'max') && !['number', 'date', 'datetime'].includes(field.kind))
                    issues.push(`${op}: ${op} is of a number or a date; ${target} is ${A_KIND[field.kind]}`);
                else figure = { op, field: target };
            }
        } else issues.push(`${op}: give a field${op === 'count' ? ', or true to count the records' : ''}`);
    }

    if (issues.length) return { issues };
    return {
        query: {
            collection: query.collection,
            conditions,
            sort,
            limit: Math.min(query.limit ?? options.defaultLimit, options.maxLimit),
            skip: query.skip ?? 0,
            figure,
            fields: byName
        }
    };
}

/** A test of a field's value for one operator, or null after telling what is wrong. */
function testOf(field: RecordField, op: RecordOperator, operand: unknown, now: Date, problem: (words: string) => void): ((value: unknown) => boolean) | null {
    if (op === 'empty') {
        if (typeof operand !== 'boolean') {
            problem('is true (has no value) or false (has one)');
            return null;
        }
        return (value) => isEmpty(value) === operand;
    }
    if (op === 'in') {
        const list = operand as unknown[];
        const values: unknown[] = [];
        for (const item of list) {
            const value = operandOf(field, item, problem);
            if (value === undefined) return null;
            values.push(value);
        }
        return (value) => !isEmpty(value) && values.some((item) => same(field, value, item));
    }
    if (op === 'contains') {
        const words = folded(String(operand)).split(/\s+/).filter(Boolean);
        return (value) => typeof value === 'string' && words.every((word) => folded(value).includes(word));
    }
    if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
        if (typeof operand !== 'number') {
            problem(`takes a number (got ${JSON.stringify(operand)})`);
            return null;
        }
        const n = operand;
        return (value) => typeof value === 'number' && (op === 'gt' ? value > n : op === 'gte' ? value >= n : op === 'lt' ? value < n : value <= n);
    }
    // The dates: on, after, before; and eq, ne on a date, which mean on and not on.
    if (field.kind === 'date' || field.kind === 'datetime') {
        if (typeof operand !== 'string') {
            problem(`takes a date: "today", "-7d", "startOfMonth", "2026-12-04" (got ${JSON.stringify(operand)})`);
            return null;
        }
        let moment: Date;
        try {
            moment = resolveRelative(operand, now);
        } catch (error) {
            if (error instanceof RecordDateError) {
                problem(error.message);
                return null;
            }
            throw error;
        }
        const day = localDay(moment);
        const onDay = field.kind === 'date' ? (value: unknown) => value === day : (value: unknown) => typeof value === 'string' && localDay(new Date(value)) === day;
        switch (op) {
            case 'on':
            case 'eq':
                return onDay;
            case 'ne':
                return (value) => isEmpty(value) || !onDay(value);
            case 'after':
                // At or after; on a date, by day: the day of the moment, or later.
                return field.kind === 'date' ? (value) => typeof value === 'string' && value >= day : (value) => typeof value === 'string' && Date.parse(value) >= moment.getTime();
            case 'before':
                return field.kind === 'date' ? (value) => typeof value === 'string' && value < day : (value) => typeof value === 'string' && Date.parse(value) < moment.getTime();
        }
    }
    const value = operandOf(field, operand, problem);
    if (value === undefined) return null;
    if (op === 'eq') return (stored) => !isEmpty(stored) && same(field, stored, value);
    return (stored) => isEmpty(stored) || !same(field, stored, value);
}

/** A value to compare a field with, checked to fit it; undefined after telling what is wrong. */
function operandOf(field: RecordField, operand: unknown, problem: (words: string) => void): unknown {
    switch (field.kind) {
        case 'text':
            if (typeof operand === 'string' || typeof operand === 'number') return String(operand);
            break;
        case 'number':
            if (typeof operand === 'number') return operand;
            if (typeof operand === 'string' && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(operand.trim())) return Number(operand);
            break;
        case 'yesNo':
            if (typeof operand === 'boolean') return operand;
            break;
        case 'choice': {
            const found = typeof operand === 'string' ? (field.options ?? []).find((option) => option === operand || folded(option) === folded(operand)) : undefined;
            if (found) return found;
            problem(`${JSON.stringify(operand)} isn't one of ${field.name}'s options (${(field.options ?? []).join(', ')})`);
            return undefined;
        }
    }
    problem(`${field.name} is ${A_KIND[field.kind]} (got ${JSON.stringify(operand)})`);
    return undefined;
}

/** Whether a stored value is the one given: text without case or accents, a choice exactly. */
function same(field: RecordField, stored: unknown, value: unknown): boolean {
    if (field.kind === 'text') return typeof stored === 'string' && folded(stored) === folded(String(value));
    return stored === value;
}

/** Two values of a field in order: by their kind (a choice by its options' order), none last whatever the direction. */
function compare(field: RecordField | undefined, a: unknown, b: unknown): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
    if (field?.kind === 'choice' && typeof a === 'string' && typeof b === 'string') return (field.options ?? []).indexOf(a) - (field.options ?? []).indexOf(b);
    if (field?.kind === 'text' && typeof a === 'string' && typeof b === 'string') return folded(a) < folded(b) ? -1 : folded(a) > folded(b) ? 1 : 0;
    const x = String(a);
    const y = String(b);
    return x < y ? -1 : x > y ? 1 : 0;
}

/** A query run over the records it may see: the rows that match, sorted (empties last, ties by `_id`) and paged; or one figure. */
export function runQuery(records: readonly RecordRow[], query: CheckedQuery): RecordQueryResult {
    const matched = records.filter((record) => query.conditions.every(({ field, test }) => test(record[field])));
    if (query.figure) return figureOf(matched, query.figure, query.fields);
    const { field, desc } = query.sort;
    const sortField = query.fields.get(field);
    const sorted = [...matched].sort((a, b) => {
        const x = a[field];
        const y = b[field];
        if (isEmpty(x) !== isEmpty(y)) return isEmpty(x) ? 1 : -1;
        const order = isEmpty(x) ? 0 : compare(sortField, x, y);
        const tie = order || a._id - b._id;
        return desc ? -tie : tie;
    });
    return { kind: 'rows', rows: sorted.slice(query.skip, query.skip + query.limit).map((row) => ({ ...row })), total: matched.length };
}

function figureOf(records: readonly RecordRow[], figure: NonNullable<CheckedQuery['figure']>, fields: ReadonlyMap<string, RecordField>): RecordQueryResult {
    if (figure.field === null) return { kind: 'figure', value: records.length, count: records.length };
    const name = figure.field;
    const values = records.map((record) => record[name]).filter((value) => !isEmpty(value));
    if (figure.op === 'count') return { kind: 'figure', value: values.length, count: values.length };
    if (!values.length) return { kind: 'figure', value: null, count: 0 };
    if (figure.op === 'sum' || figure.op === 'avg') {
        const sum = (values as number[]).reduce((total, value) => total + value, 0);
        return { kind: 'figure', value: rounded(figure.op === 'sum' ? sum : sum / values.length), count: values.length };
    }
    const field = fields.get(name);
    const best = values.reduce((a, b) => (compare(field, a, b) * (figure.op === 'min' ? 1 : -1) <= 0 ? a : b));
    return { kind: 'figure', value: best as number | string, count: values.length };
}

/** A sum of decimals without the float's tail: 0.1 + 0.2 is 0.3. */
function rounded(value: number): number {
    return Math.round(value * 1e9) / 1e9;
}
