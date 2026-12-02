import { applyEdits, findNodeAtLocation, modify, parse, parseTree, printParseErrorCode, stripComments, type ParseError } from 'jsonc-parser';
import type { ConfigIssue, ConfigSetting } from '@jarvis/api';

/**
 * The Configuration page's logic (docs/config-editor.md): reading the file's text, changing one setting in it without
 * losing the comments, and turning values into the form's inputs and back. Pure, so it's tested without the page.
 * Ported from JustWash v4.
 */

/** A setting's path: keys, and indexes into a list. */
export type SettingPath = (string | number)[];

/** The text parsed: the object, or the parse errors by line. */
export function parseConfig(text: string): { value: Record<string, unknown> | null; errors: string[] } {
    const errors: ParseError[] = [];
    const value: unknown = parse(text, errors, { allowTrailingComma: true });
    if (errors.length > 0) return { value: null, errors: errors.map((error) => `Line ${text.slice(0, error.offset).split('\n').length}: ${printParseErrorCode(error.error)}`) };
    if (value == null || typeof value !== 'object' || Array.isArray(value)) return { value: null, errors: ['The file must hold a JSON object: { ... }'] };
    return { value: value as Record<string, unknown>, errors: [] };
}

/** The value at a path, or undefined. */
export function valueAt(value: unknown, path: SettingPath): unknown {
    let node = value;
    for (const key of path) {
        if (node == null || typeof node !== 'object') return undefined;
        node = (node as Record<string | number, unknown>)[key];
    }
    return node;
}

/** The text with one setting set, or removed when `value` is undefined. Comments and formatting elsewhere are kept. */
export function setSetting(text: string, path: SettingPath, value: unknown): string {
    const source = text.trim() === '' ? '{}' : text;
    return applyEdits(source, modify(source, path, value, { formattingOptions: { insertSpaces: true, tabSize: 4, eol: '\n' } }));
}

/** Whether a value refers to an environment variable, `${NAME}`. */
export function isReference(value: unknown): boolean {
    return typeof value === 'string' && /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(value.replace(/\$\$/g, ''));
}

/** A setting's path as the server writes it in an issue: `auth.token.issuer`, `list[0].name`. */
export function formatPath(path: SettingPath): string {
    return path.reduce<string>((text, part) => (typeof part === 'number' ? `${text}[${part}]` : text === '' ? part : `${text}.${part}`), '');
}

/** The issues of one setting (exactly its path). */
export function issuesAt(issues: ConfigIssue[], path: SettingPath): ConfigIssue[] {
    const where = formatPath(path);
    return issues.filter((issue) => issue.path === where);
}

/** A value as the form's text input shows it: lists comma-separated, other non-strings as JSON. */
export function toInput(setting: ConfigSetting, value: unknown): string {
    if (value === undefined) return '';
    if (setting.kind === 'strings' && Array.isArray(value)) return value.join(', ');
    if (typeof value === 'string') return value;
    return JSON.stringify(value);
}

/**
 * The value to write for the form's text input; undefined (remove the setting) when it's empty. Numbers and JSON
 * that don't parse stay as text, so the check reports them.
 */
export function fromInput(setting: ConfigSetting, input: string): unknown {
    const text = input.trim();
    if (text === '') return undefined;
    if (isReference(text)) return text;
    switch (setting.kind) {
        case 'int':
            return /^-?\d+$/.test(text) ? Number(text) : text;
        case 'number':
            return /^-?(\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : text;
        case 'strings':
            return text
                .split(',')
                .map((item) => item.trim())
                .filter((item) => item !== '');
        case 'json':
            try {
                return JSON.parse(text) as unknown;
            } catch {
                return text;
            }
        default:
            return text;
    }
}

/** A default as the form's placeholder shows it; an example as `e.g. …` when there is no default. */
export function defaultText(setting: ConfigSetting): string {
    if (setting.default === undefined) return setting.example === undefined || typeof setting.example === 'object' ? '' : `e.g. ${toInput(setting, setting.example)}`;
    return toInput(setting, setting.default);
}

/** A new item for a list: its fields with an example or a default left out, so the check asks for the required ones. */
export function newListItem(setting: ConfigSetting, items: unknown[]): Record<string, unknown> {
    const item: Record<string, unknown> = {};
    for (const field of setting.fields ?? []) {
        if (!field.required) continue;
        if (field.key === '_id') item._id = items.reduce<number>((max, entry) => Math.max(max, Number((entry as { _id?: unknown })?._id) || 0), 0) + 1;
        else if (field.kind === 'enum') item[field.key] = field.options?.[0] ?? '';
        else item[field.key] = '';
    }
    return item;
}

/**
 * How many settings in `fields` (sections inside them too) are set to something other than their default, in the parsed
 * file `root`: present in the file with a value that differs from the default, or with no default at all. A `${NAME}`
 * reference always counts (it is never the default), and so does a list with items. `base` is the path of the section.
 */
export function changedCount(fields: ConfigSetting[], root: unknown, base: SettingPath = []): number {
    let count = 0;
    for (const field of fields) {
        const path = [...base, field.key];
        if (field.kind === 'section') {
            count += changedCount(field.fields ?? [], root, path);
            continue;
        }
        const value = valueAt(root, path);
        if (value === undefined) continue;
        if (field.kind === 'list') count += Array.isArray(value) && value.length === 0 ? 0 : 1;
        else if (isReference(value) || field.default === undefined || JSON.stringify(value) !== JSON.stringify(field.default)) count++;
    }
    return count;
}

/** The counts of errors and warnings. */
export function issueCounts(issues: ConfigIssue[]): { errors: number; warnings: number } {
    return { errors: issues.filter((issue) => issue.level === 'error').length, warnings: issues.filter((issue) => issue.level === 'warning').length };
}

//////////////// The Source tab's cleanups ////////////////

/** A line that's only a `//` comment. */
const COMMENT_LINE = /^\s*\/\//;
/** A commented-out setting: `// "key": value`. */
const COMMENTED_SETTING = /^\s*\/\/\s*"[^"]*"\s*:/;
/** A comment line that's part of a commented-out value (`// "x": ...`, `// ]`, `// {`), not a description. */
const COMMENTED_VALUE = /^\s*\/\/\s*["[\]{}]/;

/** How many brackets a line opens, less those it closes, strings left out. */
function bracketDepth(line: string): number {
    let depth = 0;
    for (const char of line.replace(/"(?:[^"\\]|\\.)*"/g, '')) {
        if (char === '[' || char === '{') depth++;
        else if (char === ']' || char === '}') depth--;
    }
    return depth;
}

/** The lines tidied: no trailing spaces, one blank line at most, none just inside a bracket, one newline at the end. */
function tidy(text: string): string {
    const out: string[] = [];
    for (const raw of text.split('\n')) {
        const line = raw.replace(/\s+$/, '');
        const last = out.at(-1);
        if (line === '' && (last === undefined || last === '' || /[{[]$/.test(last))) continue;
        if (/^\s*[}\]]/.test(line) && last === '') out.pop();
        out.push(line);
    }
    while (out.at(-1) === '') out.pop();
    return `${out.join('\n')}\n`;
}

/** The text with every comment removed: line and block comments, and the commented-out settings with them. */
export function removeComments(text: string): string {
    const kept = text
        .split('\n')
        .filter((line) => !COMMENT_LINE.test(line))
        .join('\n');
    return tidy(stripComments(kept));
}

/** The text without its commented-out settings (`// "key": value`, over several lines too), and the description above each. */
function removeCommentedOut(text: string): string {
    const out: string[] = [];
    let group: string[] = [];
    // A run of comment lines: every part that ends in a commented-out setting goes; what follows the last one stays
    // (the description of the next setting).
    const flush = () => {
        let kept: string[] = [];
        for (let index = 0; index < group.length;) {
            if (!COMMENTED_SETTING.test(group[index])) {
                kept.push(group[index++]);
                continue;
            }
            let depth = bracketDepth(group[index++]);
            while (depth > 0 && index < group.length) depth += bracketDepth(group[index++]);
            kept = [];
        }
        out.push(...kept);
        group = [];
    };
    for (const line of text.split('\n')) {
        if (COMMENT_LINE.test(line)) group.push(line);
        else {
            flush();
            out.push(line);
        }
    }
    flush();
    return out.join('\n');
}

/** The first setting at its default (or section left empty), by path. */
function firstUnused(value: unknown, fields: ConfigSetting[], base: SettingPath): SettingPath | null {
    if (value == null || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    for (const field of fields) {
        if (!(field.key in record)) continue;
        const path = [...base, field.key];
        const item = record[field.key];
        if (field.kind === 'section') {
            if (item != null && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length === 0) return path;
            const inner = firstUnused(item, field.fields ?? [], path);
            if (inner) return inner;
        } else if (field.default !== undefined && JSON.stringify(item) === JSON.stringify(field.default)) return path;
        else if (field.kind === 'list' && Array.isArray(item)) {
            for (let index = 0; index < item.length; index++) {
                const inner = firstUnused(item[index], field.fields ?? [], [...path, index]);
                if (inner) return inner;
            }
        }
    }
    return null;
}

/**
 * The text without one setting: its whole lines when it has them to itself, with the description comment just above it,
 * and the comma before it when it was the last in its section. Everything else keeps its lines.
 */
function removeSetting(text: string, path: SettingPath): string {
    const property = findNodeAtLocation(parseTree(text) ?? { type: 'null', offset: 0, length: 0 }, path)?.parent;
    if (property?.type !== 'property') return text;

    let start = property.offset;
    let end = property.offset + property.length;
    while (text[end] === ' ' || text[end] === '\t') end++;
    if (text[end] === ',') end++;
    while (text[end] === ' ' || text[end] === '\t') end++;

    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    if (text.slice(lineStart, start).trim() === '' && (text[end] === '\n' || end === text.length)) {
        // Its own lines: those, and the description comment just above (not a commented-out value).
        start = lineStart;
        end = Math.min(end + 1, text.length);
        for (;;) {
            if (start === 0) break;
            const previous = text.lastIndexOf('\n', start - 2) + 1;
            const line = text.slice(previous, start - 1);
            if (!COMMENT_LINE.test(line) || COMMENTED_VALUE.test(line)) break;
            start = previous;
        }
    }
    let result = text.slice(0, start) + text.slice(end);

    // The last in its section: the comma before it goes too.
    if (/^\s*[}\]]/.test(result.slice(start))) {
        let before = start - 1;
        while (before >= 0 && /\s/.test(result[before])) before--;
        if (result[before] === ',') result = result.slice(0, before) + result.slice(before + 1);
    }
    return result;
}

/**
 * The text without what changes nothing: the commented-out settings, the settings at their default (a `${NAME}`
 * reference never is), and the sections left empty, each with its description.
 */
export function removeUnused(text: string, settings: ConfigSetting[]): string {
    let result = removeCommentedOut(text);
    for (;;) {
        const { value } = parseConfig(result);
        const path = value ? firstUnused(value, settings, []) : null;
        if (!path) break;
        const next = removeSetting(result, path);
        if (next === result) break;
        result = next;
    }
    return tidy(result);
}
