// The basic catalog's functions, run where the renderer runs them (docs/a2ui.md, Actions and functions), and the dynamic
// values that use them: a literal, a binding (`{ "@path": … }`) or a call (`{ "@call": …, "args": … }`). `openUrl` is
// left out (nothing outside is opened). The same code runs in the browser and, for checks, on the server.

import { ROOT, getAt, resolvePath, type Scope } from './data.ts';
import type { DataBinding, FunctionCall, ValidationResult } from './types.ts';

/** What a value is worked out against: the data model, where relative paths start, and how to write numbers and dates. */
export interface EvalContext {
    data: Record<string, unknown>;
    scope?: Scope;
    /** BCP 47; default `en`. */
    locale?: string;
    /** IANA; default the machine's. */
    timeZone?: string;
}

/** A function the renderer runs: its arguments, resolved, and the context. */
export type RendererFunction = (args: Record<string, unknown>, context: EvalContext) => unknown;

/** The basic catalog's functions this package runs, by name. */
export const BASIC_FUNCTION_NAMES = ['required', 'regex', 'length', 'numeric', 'email', 'formatString', 'formatNumber', 'formatCurrency', 'formatDate', 'pluralize', 'and', 'or', 'not'] as const;
/** Those that return a `ValidationResult`. */
export const CHECK_FUNCTION_NAMES = ['required', 'regex', 'length', 'numeric', 'email'] as const;
/** The functions declared without an implementation here: sent to the agent (`callAgentFunction`), on a click only. */
export const RECORD_FUNCTION_NAMES = ['addRecord', 'changeRecord', 'deleteRecord'] as const;
/** The host's own function (opening a place in its app), run by the host on a click. */
export const HOST_FUNCTION_NAMES = ['openPlace'] as const;
/** The functions only a click may run (`requiresUserActivation`). */
export const ACTIVATION_FUNCTION_NAMES: readonly string[] = [...RECORD_FUNCTION_NAMES, ...HOST_FUNCTION_NAMES];

export function isBinding(value: unknown): value is DataBinding {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && typeof (value as Record<string, unknown>)['@path'] === 'string';
}

export function isCall(value: unknown): value is FunctionCall {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && typeof (value as Record<string, unknown>)['@call'] === 'string';
}

/** A value worked out: a binding read, a call run; a literal list or object with its items worked out in turn (`@@key` is the key `@key`). */
export function resolve(value: unknown, context: EvalContext): unknown {
    if (isBinding(value)) return getAt(context.data, resolvePath(value['@path'], context.scope ?? ROOT));
    if (isCall(value)) return callFunction(value, context);
    if (Array.isArray(value)) return value.map((item) => resolve(item, context));
    if (value !== null && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) out[key.startsWith('@@') ? key.slice(1) : key] = resolve(item, context);
        return out;
    }
    return value;
}

/** A call's arguments, resolved. */
export function resolveArgs(call: FunctionCall, context: EvalContext): Record<string, unknown> {
    return (resolve(call.args ?? {}, context) as Record<string, unknown>) ?? {};
}

/** Runs a function of the basic catalog (or `@index`). Throws for one this package doesn't run. */
export function callFunction(call: FunctionCall, context: EvalContext): unknown {
    const name = call['@call'];
    if (name === '@index') {
        const index = context.scope?.index;
        if (index === undefined) throw new Error('@index is only known inside a template.');
        const offset = Number(resolve(call.args?.offset ?? 0, context)) || 0;
        return index + offset;
    }
    const run = BASIC_FUNCTIONS[name];
    if (!run) throw new Error(`The function "${name}" isn't run by the renderer.`);
    return run(resolveArgs(call, context), context);
}

/** A boolean, or a `ValidationResult` coerced to its `valid`. */
export function truthy(value: unknown): boolean {
    if (value !== null && typeof value === 'object' && 'valid' in value) return (value as ValidationResult).valid === true;
    return value === true;
}

/** Empty for `required`: nothing, an empty string, an empty list. */
export function isEmpty(value: unknown): boolean {
    return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
}

const ok: ValidationResult = { valid: true };
const fail = (code: string, message: string): ValidationResult => ({ valid: false, code, message, severity: 'error' });

/** A string's length in code points. */
function codePoints(text: string): number {
    return [...text].length;
}

/** The longest regex pattern, in code points. */
export const REGEX_MAX = 256;

/**
 * Whether a pattern is in the A2UI regex dialect (a portable subset of ECMAScript, Unicode mode, no flags) and safe to run:
 * at most 256 code points; no backreferences, lookbehind, named groups or `\p{…}`; no quantified group holding an
 * unbounded quantifier (`(a+)+`), which could backtrack for ever. Returns why not, or null.
 */
export function regexProblem(pattern: string): string | null {
    if (codePoints(pattern) > REGEX_MAX) return `the pattern is longer than ${REGEX_MAX} characters`;
    if (/\\[1-9]|\\k</.test(pattern)) return 'backreferences aren’t allowed';
    if (/\(\?<[=!]/.test(pattern)) return 'lookbehind isn’t allowed';
    if (/\(\?<[A-Za-z_]/.test(pattern)) return 'named groups aren’t allowed';
    if (/\\[pP]\{/.test(pattern)) return '\\p{…} isn’t allowed';
    try {
        new RegExp(pattern, 'u');
    } catch (error) {
        return `it isn’t a valid pattern (${(error as Error).message})`;
    }
    // Nested unbounded quantifiers: a group with + * or {n,} inside, itself followed by one.
    const stack: boolean[] = [];
    let inClass = false;
    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i]!;
        if (char === '\\') {
            i++;
            continue;
        }
        if (inClass) {
            if (char === ']') inClass = false;
            continue;
        }
        if (char === '[') inClass = true;
        else if (char === '(') stack.push(false);
        else if (char === ')') {
            const inner = stack.pop() ?? false;
            const rest = pattern.slice(i + 1);
            const quantified = /^(\*|\+|\{\d+,\})/.test(rest);
            if (inner && quantified) return 'it could take too long to match (a repeated group holding a repeat)';
            if (stack.length && (inner || quantified)) stack[stack.length - 1] = true;
        } else if ((char === '*' || char === '+' || (char === '{' && /^\{\d+,\}/.test(pattern.slice(i)))) && stack.length) stack[stack.length - 1] = true;
    }
    return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The basic catalog's functions (`openUrl` left out). Checks pass on an empty value: `required` is what asks for one. */
export const BASIC_FUNCTIONS: Record<string, RendererFunction> = {
    required: ({ value }) => (isEmpty(value) ? fail('REQUIRED', 'Required') : ok),
    regex: ({ value, pattern }) => {
        if (isEmpty(value)) return ok;
        const problem = regexProblem(String(pattern ?? ''));
        if (problem) return fail('BAD_PATTERN', `The pattern can’t be used: ${problem}.`);
        return new RegExp(String(pattern), 'u').test(String(value)) ? ok : fail('NO_MATCH', 'Not in the expected form');
    },
    length: ({ value, min, max }) => {
        if (isEmpty(value)) return ok;
        const length = codePoints(String(value));
        if (typeof min === 'number' && length < min) return fail('TOO_SHORT', `At least ${min} characters`);
        if (typeof max === 'number' && length > max) return fail('TOO_LONG', `At most ${max} characters`);
        return ok;
    },
    numeric: ({ value, min, max }) => {
        if (isEmpty(value)) return ok;
        const number = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(number)) return fail('NOT_A_NUMBER', 'A number');
        if (typeof min === 'number' && number < min) return fail('TOO_SMALL', `At least ${min}`);
        if (typeof max === 'number' && number > max) return fail('TOO_LARGE', `At most ${max}`);
        return ok;
    },
    email: ({ value }) => (isEmpty(value) || EMAIL.test(String(value)) ? ok : fail('NOT_AN_EMAIL', 'An email address')),
    formatString: ({ value }, context) => formatString(String(value ?? ''), context),
    formatNumber: ({ value, decimals, grouping }, context) => formatNumber(Number(value), context, { decimals, grouping }),
    formatCurrency: ({ value, currency, decimals, grouping }, context) => {
        const number = Number(value);
        if (!Number.isFinite(number)) return '';
        try {
            return new Intl.NumberFormat(context.locale ?? 'en', {
                style: 'currency',
                currency: String(currency ?? 'USD'),
                ...(typeof decimals === 'number' ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : {}),
                useGrouping: grouping !== false
            }).format(number);
        } catch {
            return formatNumber(number, context, { decimals, grouping });
        }
    },
    formatDate: ({ value, format }, context) => formatDate(value, String(format ?? 'yyyy-MM-dd'), context),
    pluralize: (args, context) => {
        const count = Number(args.value);
        if (count === 0 && typeof args.zero === 'string') return args.zero;
        const category = new Intl.PluralRules(context.locale ?? 'en').select(Number.isFinite(count) ? count : 0);
        const chosen = args[category];
        return typeof chosen === 'string' ? chosen : String(args.other ?? '');
    },
    and: ({ values }) => Array.isArray(values) && values.every(truthy),
    or: ({ values }) => Array.isArray(values) && values.some(truthy),
    not: ({ value }) => !truthy(value)
};

/** A number written for people: grouped, with `decimals` places when given (else up to 2). Not a number: empty. */
export function formatNumber(value: number, context: Pick<EvalContext, 'locale'>, options: { decimals?: unknown; grouping?: unknown } = {}): string {
    if (!Number.isFinite(value)) return '';
    const decimals = typeof options.decimals === 'number' && options.decimals >= 0 && options.decimals <= 20 ? options.decimals : undefined;
    return new Intl.NumberFormat(context.locale ?? 'en', {
        ...(decimals !== undefined ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : { maximumFractionDigits: 2 }),
        useGrouping: options.grouping !== false
    }).format(value);
}

/** A date from an ISO string, a time in ms, or a Date; null when it isn't one. A time alone (`14:30`) is today's. */
export function toDate(value: unknown): Date | null {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number') return Number.isFinite(value) ? new Date(value) : null;
    if (typeof value !== 'string' || !value.trim()) return null;
    const text = value.trim();
    if (/^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) {
        const [hours, minutes, seconds] = text.split(':').map(Number);
        const date = new Date();
        date.setHours(hours!, minutes!, Math.floor(seconds ?? 0), 0);
        return date;
    }
    // A date alone is that day at midnight where the reader is, not UTC's.
    const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00`) : new Date(text);
    return Number.isNaN(date.getTime()) ? null : date;
}

/** The parts of a date in a time zone. */
function partsOf(date: Date, context: Pick<EvalContext, 'locale' | 'timeZone'>): Record<string, string> {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: context.timeZone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
        weekday: 'short',
        hourCycle: 'h23'
    }).formatToParts(date);
    return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

/** A month's or a weekday's name in the locale. */
function nameOf(date: Date, context: Pick<EvalContext, 'locale' | 'timeZone'>, options: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(context.locale ?? 'en', { timeZone: context.timeZone, ...options }).format(date);
}

/**
 * A date written with a Unicode TR35 pattern (the tokens the spec lists: y, M, d, E, h, H, m, s, a; text in single
 * quotes kept). Not a date: empty.
 */
export function formatDate(value: unknown, pattern: string, context: Pick<EvalContext, 'locale' | 'timeZone'>): string {
    const date = toDate(value);
    if (!date) return '';
    const parts = partsOf(date, context);
    const hours = Number(parts.hour) % 24;
    const pad = (n: number | string, width: number) => String(n).padStart(width, '0');
    let out = '';
    for (let i = 0; i < pattern.length;) {
        const char = pattern[i]!;
        if (char === "'") {
            const end = pattern.indexOf("'", i + 1);
            const literal = end < 0 ? pattern.slice(i + 1) : pattern.slice(i + 1, end);
            out += literal === '' ? "'" : literal;
            i = end < 0 ? pattern.length : end + 1;
            continue;
        }
        if (!/[A-Za-z]/.test(char)) {
            out += char;
            i++;
            continue;
        }
        let run = 1;
        while (pattern[i + run] === char) run++;
        i += run;
        switch (char) {
            case 'y':
                out += run === 2 ? pad(Number(parts.year) % 100, 2) : parts.year;
                break;
            case 'M':
            case 'L':
                out += run >= 4 ? nameOf(date, context, { month: 'long' }) : run === 3 ? nameOf(date, context, { month: 'short' }) : pad(parts.month!, run);
                break;
            case 'd':
                out += pad(parts.day!, run);
                break;
            case 'E':
            case 'c':
                out += run >= 4 ? nameOf(date, context, { weekday: 'long' }) : nameOf(date, context, { weekday: 'short' });
                break;
            case 'H':
                out += pad(hours, run);
                break;
            case 'h':
                out += pad(hours % 12 || 12, run);
                break;
            case 'm':
                out += pad(parts.minute!, run);
                break;
            case 's':
                out += pad(parts.second!, run);
                break;
            case 'a':
                out += hours < 12 ? 'AM' : 'PM';
                break;
            default:
                out += char.repeat(run);
        }
    }
    return out;
}

/** One `${…}` expression of `formatString`: a path, or a call with named arguments. */
export type Expression = { path: string } | { call: string; args: Record<string, unknown> };

/** The parts of a `formatString` value: text, and expressions. Throws on one it can't read. */
export function parseFormatString(value: string): (string | Expression)[] {
    const parts: (string | Expression)[] = [];
    let text = '';
    let i = 0;
    while (i < value.length) {
        if (value.startsWith('\\${', i)) {
            text += '${';
            i += 3;
        } else if (value.startsWith('${', i)) {
            if (text) parts.push(text);
            text = '';
            const [expression, end] = readExpression(value, i + 2);
            parts.push(expression);
            i = end;
        } else text += value[i++];
    }
    if (text) parts.push(text);
    return parts;
}

/** Reads an expression starting at `at` (after `${`) up to its `}`; returns it and where it ended. */
function readExpression(value: string, at: number): [Expression, number] {
    const call = /^([\p{L}_][\p{L}\p{N}_]*)\s*\(/u.exec(value.slice(at));
    if (!call) {
        const end = value.indexOf('}', at);
        if (end < 0) throw new Error(`An expression isn’t closed with "}": ${value.slice(at - 2)}`);
        const path = value.slice(at, end).trim();
        if (!path) throw new Error('An expression is empty: "${}".');
        return [{ path }, end + 1];
    }
    let i = at + call[0].length;
    const args: Record<string, unknown> = {};
    const skip = () => {
        while (/\s/.test(value[i] ?? '')) i++;
    };
    skip();
    while (value[i] !== ')') {
        const name = /^([\p{L}_][\p{L}\p{N}_]*)\s*:\s*/u.exec(value.slice(i));
        if (!name) throw new Error(`A function’s arguments must be named (name:value) in "${value}".`);
        i += name[0].length;
        let argument: unknown;
        if (value[i] === "'" || value[i] === '"') {
            const quote = value[i]!;
            const end = value.indexOf(quote, i + 1);
            if (end < 0) throw new Error(`A quoted argument isn’t closed in "${value}".`);
            argument = value.slice(i + 1, end);
            i = end + 1;
        } else if (value.startsWith('${', i)) {
            const [inner, end] = readExpression(value, i + 2);
            argument = 'path' in inner ? { '@path': inner.path } : { '@call': inner.call, args: inner.args };
            i = end;
        } else {
            const literal = /^[^,)\s]+/.exec(value.slice(i));
            if (!literal) throw new Error(`An argument has no value in "${value}".`);
            const text = literal[0];
            argument = text === 'true' ? true : text === 'false' ? false : Number.isFinite(Number(text)) ? Number(text) : text;
            i += text.length;
        }
        args[name[1]!] = argument;
        skip();
        if (value[i] === ',') {
            i++;
            skip();
        } else if (value[i] !== ')') throw new Error(`Expected "," or ")" in "${value}".`);
    }
    i++;
    skip();
    if (value[i] !== '}') throw new Error(`An expression isn’t closed with "}": ${value.slice(at - 2)}`);
    return [{ call: call[1]!, args }, i + 1];
}

/** `formatString`: its text with each `${…}` worked out (a path read, a call run); a value that isn't text written as JSON. */
export function formatString(value: string, context: EvalContext): string {
    let parts: (string | Expression)[];
    try {
        parts = parseFormatString(value);
    } catch {
        return value;
    }
    return parts
        .map((part) => {
            if (typeof part === 'string') return part;
            let result: unknown;
            try {
                result = 'path' in part ? resolve({ '@path': part.path }, context) : callFunction({ '@call': part.call, args: part.args }, context);
            } catch {
                result = '';
            }
            return textOf(result);
        })
        .join('');
}

/** A value as text: nothing is empty, text as it is, the rest as JSON. */
export function textOf(value: unknown): string {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return JSON.stringify(value);
}
