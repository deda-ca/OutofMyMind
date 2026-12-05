import { has, t, type TranslationKey } from '../../../i18n/index.ts';
import type en from '../../../i18n/en.ts';

// The models dialog's words (docs/engine-plugins.md, The dialog): one dialog for every kind that sets up its models as rows,
// each word in `ai.models`, and a kind's own word where it has one: llama.cpp's in `ai.llama`, a plugin kind's in its
// plugin's text under the same name (`plugin.basalt.sharedHint`).

/** A word of the models dialog. */
export type ModelsLeaf = keyof typeof en.ai.models;

/** The models dialog's words for one kind. */
export type ModelsText = (leaf: ModelsLeaf, vars?: Record<string, string | number>) => string;

/** Where a kind's own words are, if it has any: llama.cpp's, else its plugin's. */
function overrides(kind: string, plugin: string | null | undefined): string | null {
    if (kind === 'llamacpp') return 'ai.llama';
    return plugin ? `plugin.${plugin}` : null;
}

/** The models dialog's words for a kind, its own where it has them. */
export function modelsText(kind: string, plugin?: string | null): ModelsText {
    const prefix = overrides(kind, plugin);
    return (leaf, vars) => {
        const own = prefix ? `${prefix}.${leaf}` : null;
        return t(own && has(own) ? own : (`ai.models.${leaf}` as TranslationKey), vars);
    };
}
