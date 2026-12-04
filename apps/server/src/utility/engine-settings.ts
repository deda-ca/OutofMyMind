import { applyEdits, modify, parse as parseJsonc, type FormattingOptions, type ParseError } from 'jsonc-parser';

// Adding and editing engines on AI → Engines (docs/engines.md, How the file is written): the engine blocks of the config
// file's text, read as written (no `${NAME}` resolved), and the text with one block set, field by field, or removed. Pure:
// the config model checks and writes the text. Every other part of the file, its comments included, is left as it was.

/** How a field written here is laid out: as the rest of the file (four spaces). */
const FORMAT: FormattingOptions = { insertSpaces: true, tabSize: 4, eol: '\n' };

/** The fields of an engine block the screen edits. Any other field in the block (`apiKey`, a hand-added one) is left alone, except as `setEngineBlock` says. */
export const ENGINE_FORM_FIELDS = ['id', 'name', 'kind', 'url', 'command', 'args', 'cwd', 'modelDir', 'env', 'apis', 'enabled', 'gateway', 'preset', 'autoStart', 'startTimeout'] as const;

/** The order a new block's fields are written in: the form's, then the key's. */
const NEW_BLOCK_ORDER = [...ENGINE_FORM_FIELDS, 'apiKey', 'vaultKey'];

/** The defaults: a field set to one of these is removed from the block, so the default applies. */
const DEFAULTS: Record<string, unknown> = { enabled: true, gateway: true, preset: false, autoStart: false };

/** A block's fields as written: `undefined` means "not in the block". */
export type EngineBlock = Record<string, unknown>;

/** The config text as an object (JSONC, trailing commas allowed); null when it doesn't parse to one. */
function parsed(text: string): Record<string, unknown> | null {
    const errors: ParseError[] = [];
    const value: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
    if (errors.length > 0 || value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

/** The engine blocks in the config text, as written; null when the text isn't a JSON object or `ai.engines` isn't a list. */
export function engineBlocks(text: string): EngineBlock[] | null {
    const root = parsed(text);
    if (!root) return null;
    const ai = root.ai;
    if (ai === undefined) return [];
    if (ai === null || typeof ai !== 'object' || Array.isArray(ai)) return null;
    const engines = (ai as Record<string, unknown>).engines;
    if (engines === undefined) return [];
    if (!Array.isArray(engines)) return null;
    return engines.map((block) => (block !== null && typeof block === 'object' && !Array.isArray(block) ? { ...(block as EngineBlock) } : {}));
}

/** The index of the block with this id; -1 when there is none. */
export function engineIndex(blocks: readonly EngineBlock[], id: string): number {
    return blocks.findIndex((block) => block.id === id);
}

/** Whether a value means "not set": nothing, an empty text, list or object, or the field's default. */
function unset(key: string, value: unknown): boolean {
    if (value === undefined || value === null) return true;
    if (typeof value === 'string' && value.trim() === '') return true;
    if (Array.isArray(value) && value.length === 0) return true;
    if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return true;
    return key in DEFAULTS && DEFAULTS[key] === value;
}

/** A block's fields with what is not set left out, in the order a new block is written. */
export function cleanBlock(fields: EngineBlock): EngineBlock {
    const keys = [...NEW_BLOCK_ORDER.filter((key) => key in fields), ...Object.keys(fields).filter((key) => !NEW_BLOCK_ORDER.includes(key))];
    const out: EngineBlock = {};
    for (const key of keys) if (!unset(key, fields[key])) out[key] = fields[key];
    return out;
}

/** Whether two values are the same as JSON (the order of an object's keys aside). */
function same(a: unknown, b: unknown): boolean {
    const canonical = (value: unknown): unknown =>
        Array.isArray(value)
            ? value.map(canonical)
            : value !== null && typeof value === 'object'
              ? Object.fromEntries(
                    Object.entries(value)
                        .sort(([x], [y]) => x.localeCompare(y))
                        .map(([key, item]) => [key, canonical(item)])
                )
              : value;
    return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * The config text with one engine block set. `index` null adds a block at the end of `ai.engines` (making the list, and the
 * `ai` section, when there are none). Otherwise the block at `index` is changed **field by field**: each of `managed`
 * (the fields the screen owns) is set to its value in `fields`, or removed when it isn't set there; a field whose value
 * doesn't change isn't touched, so it keeps its place and its comments; and the block's other fields stay as they are.
 */
export function setEngineBlock(text: string, index: number | null, fields: EngineBlock, managed: readonly string[] = ENGINE_FORM_FIELDS): string {
    const blocks = engineBlocks(text);
    if (blocks === null) throw new Error('The config file has no engine list to change: it doesn’t parse, or ai.engines isn’t a list.');
    const clean = cleanBlock(fields);
    if (index === null) {
        const root = parsed(text)!;
        if (root.ai === undefined || (root.ai as Record<string, unknown>).engines === undefined) {
            return applyEdits(text, modify(text, ['ai', 'engines'], [clean], { formattingOptions: FORMAT }));
        }
        return applyEdits(text, modify(text, ['ai', 'engines', blocks.length], clean, { formattingOptions: FORMAT, isArrayInsertion: true }));
    }
    const before = blocks[index];
    if (!before) throw new Error(`There is no engine at ai.engines[${index}].`);
    let out = text;
    for (const key of managed) {
        const value = clean[key];
        if (value === undefined) {
            if (key in before) out = applyEdits(out, modify(out, ['ai', 'engines', index, key], undefined, { formattingOptions: FORMAT }));
        } else if (!(key in before) || !same(before[key], value)) {
            out = applyEdits(out, modify(out, ['ai', 'engines', index, key], value, { formattingOptions: FORMAT }));
        }
    }
    return out;
}

/** The config text with the engine block at `index` removed. */
export function removeEngineBlock(text: string, index: number): string {
    const blocks = engineBlocks(text);
    if (blocks === null || !blocks[index]) throw new Error(`There is no engine at ai.engines[${index}].`);
    return applyEdits(text, modify(text, ['ai', 'engines', index], undefined, { formattingOptions: FORMAT }));
}
