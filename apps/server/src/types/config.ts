import z from 'zod';

import type { Setting } from '../config.ts';
import { MAX_CONFIG_TEXT, type ConfigIssue } from '../utility/config-editor.ts';

export type { Setting, ConfigIssue };

/** The config file's text, as the editor sends it. */
const ConfigText = z.string().max(MAX_CONFIG_TEXT);

/** `POST /system/config/validate`: the text to check. */
export const ConfigValidateSchema = z.object({ text: ConfigText });

/** `PUT /system/config`: the new text, and the version it was edited from (what `GET /system/config` returned). */
export const ConfigSaveSchema = z.object({
    text: ConfigText,
    version: z.string().min(1).max(128)
});

export type ConfigSave = z.infer<typeof ConfigSaveSchema>;

/** What `GET /system/config` returns: the server's config file, and what the editor draws its form from. */
export interface ConfigView {
    /** The config file (absolute). */
    file: string;
    /** Its text, as it is on disk. */
    text: string;
    /** Its version (a hash of the text): a save must name it, so it never replaces a file changed since. */
    version: string;
    /** Every setting, from the schema. */
    settings: Setting[];
    /** config.example.jsonc: every setting with its default. */
    example: string;
}

/** What `PUT /system/config` returns. */
export interface ConfigSaved {
    /** The new version. */
    version: string;
    /** The copy of the file as it was, in the backup folder; null when the text didn't change (nothing was written). */
    backup: string | null;
    /** The warnings left in the file (unknown keys). */
    issues: ConfigIssue[];
}
