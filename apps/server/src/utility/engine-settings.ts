// Adding and editing engines on AI → Engines (docs/engines.md): an engine's settings as written, set field by field. Pure:
// the engine model keeps them as a settings record (docs/settings.md).

/** The fields of an engine block the screen edits. Any other field in the block (`apiKey`, a hand-added one) is left alone, except as `setEngineBlock` says. */
export const ENGINE_FORM_FIELDS = ['id', 'name', 'kind', 'url', 'command', 'args', 'cwd', 'modelDir', 'env', 'apis', 'enabled', 'gateway', 'preset', 'autoStart', 'startTimeout'] as const;

/** The order a new block's fields are written in: the form's, then the key's. */
const NEW_BLOCK_ORDER = [...ENGINE_FORM_FIELDS, 'apiKey', 'vaultKey'];

/** The defaults: a field set to one of these is removed from the block, so the default applies. */
const DEFAULTS: Record<string, unknown> = { enabled: true, gateway: true, preset: false, autoStart: false };

/** An engine's fields as written: `undefined` means "not there". */
export type EngineBlock = Record<string, unknown>;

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

/**
 * An engine's settings with the dialog's fields set: each of `managed` (the fields the screen owns) is set to its value
 * in `fields`, or removed when it isn't set there; its other fields stay as they are.
 */
export function mergeBlock(before: EngineBlock, fields: EngineBlock, managed: readonly string[] = ENGINE_FORM_FIELDS): EngineBlock {
    const clean = cleanBlock(fields);
    const out: EngineBlock = { ...before };
    for (const key of managed) {
        if (clean[key] === undefined) delete out[key];
        else out[key] = clean[key];
    }
    return out;
}
