import { parse as parseJsonc, printParseErrorCode, type ParseError } from 'jsonc-parser';

import type z from 'zod';

import { ConfigFileSchema, checkAgainst, describeSettings, formatPath, hasReference, type Setting } from '../config.ts';

// The config editor's pure parts (docs/config-editor.md): checking a file's text against the schema, and writing
// config.example.jsonc. Nothing here reads or writes a file, or resolves a ${NAME} reference. Ported from JustWash v4.

/** The largest config text the editor takes, in characters. */
export const MAX_CONFIG_TEXT = 100_000;

/** One problem with a config file, by the setting's path (`''`: the whole file). */
export interface ConfigIssue {
    path: string;
    message: string;
    level: 'error' | 'warning';
}

/** Parses JSONC text, with the parse errors by line. */
function parseText(text: string): { value: unknown; errors: string[] } {
    const errors: ParseError[] = [];
    const value: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
    return { value, errors: errors.map((error) => `Line ${text.slice(0, error.offset).split('\n').length}: ${printParseErrorCode(error.error)}`) };
}

/** Whether `value` is a plain object (not an array, not null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value != null && typeof value === 'object' && !Array.isArray(value);
}

/** The paths of every string that's a ${NAME} reference: the editor doesn't check those values. */
function uncheckedPaths(value: unknown, path: (string | number)[] = [], found: (string | number)[][] = []): (string | number)[][] {
    if (typeof value === 'string' && hasReference(value)) found.push(path);
    else if (Array.isArray(value)) value.forEach((item, index) => uncheckedPaths(item, [...path, index], found));
    else if (isPlainObject(value)) for (const [key, item] of Object.entries(value)) uncheckedPaths(item, [...path, key], found);
    return found;
}

/** Whether `path` is `prefix` or inside it. */
function startsWith(path: readonly PropertyKey[], prefix: readonly PropertyKey[]): boolean {
    return prefix.length <= path.length && prefix.every((key, index) => key === path[index]);
}

/**
 * Checks a config file's text by the server's own rules, with no side effects: the JSONC parses to an object, every
 * value passes the schema, and the unknown keys (warnings: the server ignores them). A `${NAME}` reference isn't
 * resolved, so its value isn't checked: the restart check does that, with the real .env (docs/restart.md).
 */
export function checkConfigText(text: string): ConfigIssue[] {
    const { value, errors } = parseText(text);
    if (errors.length > 0) return errors.map((message) => ({ path: '', message, level: 'error' }));
    if (!isPlainObject(value)) return [{ path: '', message: 'The file must hold a JSON object: { ... }', level: 'error' }];
    return checkConfigValue(value, ConfigFileSchema);
}

/**
 * Checks settings by a schema, as `checkConfigText` does a file: every invalid value an error, except one that is a
 * `${NAME}` reference (not resolved here); every unknown key a warning.
 */
export function checkConfigValue(value: Record<string, unknown>, schema: z.ZodType): ConfigIssue[] {
    const unchecked = uncheckedPaths(value);
    const { unknown, issues } = checkAgainst(schema, value);
    const result: ConfigIssue[] = [];
    for (const issue of issues) {
        if (unchecked.some((path) => startsWith(issue.path, path))) continue;
        result.push({ path: formatPath(issue.path), message: issue.message, level: 'error' });
    }
    for (const where of unknown) result.push({ path: formatPath(where), message: 'Not a setting: the server ignores it. It was removed, or misspelled.', level: 'warning' });
    return result;
}

//////////////// config.example.jsonc ////////////////

/** The width the example's comments wrap at. */
const EXAMPLE_WIDTH = 120;

const EXAMPLE_HEADER = [
    'Generated from the schema in apps/server/src/config.ts by `node apps/server/src/cli/config-example.ts`: edit the schema, not this file.',
    'Copy to config.jsonc in the data folder and set its path in JARVIS_CONFIG_FILE (.env). Every key is optional, and the value shown is the default;',
    'a setting shown commented out has no default, with an example. A string may refer to an environment variable as ${NAME}, read from .env:',
    'keep secrets there, never in this file. See docs/config.md; Admin → Configuration edits the server’s own file (docs/config-editor.md).'
];

/** `text` as `//` comment lines at `indent`, wrapped. */
function commentLines(text: string, indent: string): string[] {
    const width = EXAMPLE_WIDTH - indent.length - 3;
    const lines: string[] = [];
    let line = '';
    for (const word of text.split(/\s+/)) {
        if (line !== '' && line.length + 1 + word.length > width) {
            lines.push(line);
            line = word;
        } else line = line === '' ? word : `${line} ${word}`;
    }
    if (line !== '') lines.push(line);
    return lines.map((item) => `${indent}// ${item}`);
}

/** A value as JSON at `indent`: on one line when short, else indented by four spaces. */
function jsonLines(value: unknown, indent: string): string[] {
    const short = Array.isArray(value) && value.every((item) => typeof item !== 'object' || item === null) ? `[${value.map((item) => JSON.stringify(item)).join(', ')}]` : JSON.stringify(value);
    if (short.length <= 80) return [short];
    return JSON.stringify(value, null, 4)
        .split('\n')
        .map((line, index) => (index === 0 ? line : `${indent}${line}`));
}

/** The value an example shows for a setting: its default, else its example, else an empty one. A list shows its example first: its default is empty. */
function exampleValue(field: Setting): unknown {
    if (field.kind === 'list') return field.example ?? field.default ?? [];
    return field.default ?? field.example ?? '';
}

/** A list in the example: empty, with one item as a comment to copy (every field, with its default or an example). */
function listLines(field: Setting, indent: string, comma: string): string[] {
    const item = Object.fromEntries((field.fields ?? []).map((inner) => [inner.key, exampleValue(inner)]));
    const body = JSON.stringify(item, null, 4)
        .split('\n')
        .map((line) => `${indent}    // ${line}`);
    return [`${indent}${JSON.stringify(field.key)}: [`, `${indent}    // An item, to copy and change:`, ...body, `${indent}]${comma}`];
}

/** The lines of one section's settings at `indent`. */
function sectionLines(fields: Setting[], indent: string, topLevel: boolean): string[] {
    const lines: string[] = [];
    const live = fields.map((field) => field.kind === 'section' || field.default !== undefined);
    const lastLive = live.lastIndexOf(true);
    fields.forEach((field, index) => {
        if (topLevel && field.kind === 'section' && lines.length > 0) lines.push('');
        if (field.description) lines.push(...commentLines(field.description, indent));
        const comma = index < lastLive ? ',' : '';
        if (field.kind === 'section') {
            lines.push(`${indent}${JSON.stringify(field.key)}: {`, ...sectionLines(field.fields!, `${indent}    `, false), `${indent}}${comma}`);
        } else if (field.kind === 'list') {
            lines.push(...listLines(field, indent, comma));
        } else if (field.default !== undefined) {
            const value = jsonLines(field.default, indent);
            value[value.length - 1] += comma;
            lines.push(`${indent}${JSON.stringify(field.key)}: ${value[0]}`, ...value.slice(1));
        } else {
            const example = jsonLines(field.example ?? '', '');
            lines.push(`${indent}// ${JSON.stringify(field.key)}: ${example[0]}`, ...example.slice(1).map((line) => `${indent}// ${line}`));
        }
    });
    return lines;
}

/** config.example.jsonc, written from the schema: every setting with its description, and its default or an example. */
export function writeConfigExample(): string {
    return [...commentLines(EXAMPLE_HEADER.join(' '), ''), '{', ...sectionLines(describeSettings(), '    ', true), '}', ''].join('\n');
}
