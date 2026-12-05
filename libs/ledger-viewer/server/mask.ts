/**
 * Masking (docs/ledger-viewer.md, Masking: the mask file): which collections and fields are secret is the host's, in a
 * JSON file of glob patterns, read and checked once at start. A value that is masked leaves as its shape only: every key
 * kept, each value replaced by its type (a string by its length too).
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const Pattern = z.string().trim().min(1).max(200);

export const MaskSchema = z.strictObject({
    /** Collection names whose records are masked whole, but for `_id`. */
    collections: z.array(Pattern).default([]),
    /** Field names masked in any collection, at any depth. */
    fields: z.array(Pattern).default([])
});

export type MaskFile = z.output<typeof MaskSchema>;

/** A mask, ready to test names against. */
export interface Mask {
    readonly file: MaskFile;
    collection(name: string): boolean;
    field(name: string): boolean;
}

/** A glob (`*` any run of characters), case ignored, as a test of a whole name. */
function glob(pattern: string): RegExp {
    return new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
}

export function makeMask(file: MaskFile): Mask {
    const collections = file.collections.map(glob);
    const fields = file.fields.map(glob);
    return {
        file,
        collection: (name) => collections.some((pattern) => pattern.test(name)),
        field: (name) => fields.some((pattern) => pattern.test(name))
    };
}

/** A mask file's text, checked: a file that isn't one is refused, so a mistake stops the start rather than showing everything. */
export function parseMask(text: string, where = 'the mask file'): Mask {
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch (error) {
        throw new Error(`${where} is not JSON: ${(error as Error).message}`, { cause: error });
    }
    const parsed = MaskSchema.safeParse(json);
    if (!parsed.success) throw new Error(`${where} is not a mask file: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || '(top)'}: ${issue.message}`).join('; ')}`);
    return makeMask(parsed.data);
}

/** Reads a mask file. Throws when it can't be read or isn't one. */
export function loadMask(path: string): Mask {
    return parseMask(fs.readFileSync(path, 'utf8'), path);
}

/** The package's own mask, used when the host gives none: the common secret field names. */
export function defaultMask(): Mask {
    return loadMask(fileURLToPath(new URL('../mask.default.json', import.meta.url)));
}
