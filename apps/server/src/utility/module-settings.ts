import { applyEdits, modify, parse as parseJsonc, type FormattingOptions, type ParseError } from 'jsonc-parser';

// Turning a module on or off on Assistant → Tools (docs/modules.md, Settings): the config file's text with
// `modules.<id>.enabled` set, made with jsonc-parser's edits. Pure: the tool model saves the text through the config
// editor's save. Every other part of the file, its comments included, is left as it was.

/** How a field written here is laid out: as the rest of the file (four spaces). */
const FORMAT: FormattingOptions = { insertSpaces: true, tabSize: 4, eol: '\n' };

/**
 * The config text with `modules.<id>.enabled` set (the `modules` section and the module's made when missing); null when
 * the text isn't a JSON object, or `modules` or the module's section isn't one.
 */
export function setModuleEnabled(text: string, id: string, enabled: boolean): string | null {
    const errors: ParseError[] = [];
    const root: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
    if (errors.length > 0 || !isObject(root)) return null;
    const modules = root.modules;
    if (modules !== undefined && !isObject(modules)) return null;
    const section = modules?.[id];
    if (section !== undefined && !isObject(section)) return null;
    if (section?.enabled === enabled) return text;
    return applyEdits(text, modify(text, ['modules', id, 'enabled'], enabled, { formattingOptions: FORMAT }));
}

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
