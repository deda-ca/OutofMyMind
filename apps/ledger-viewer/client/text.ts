/**
 * The components' text (docs/ledger-viewer.md, Text): every component takes the host's `t(key, params)`, keys as in
 * `i18n/en.ts` (`records.next`); without one, the package's own English.
 */
import en from '../i18n/en.ts';

export type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The package's own catalog: `domain.leaf`, `{name}` filled in. */
export const ownText: Translate = (key, params) => {
    const [domain, leaf] = key.split('.');
    const found = (en as Record<string, Record<string, string>>)[domain]?.[leaf];
    if (found === undefined) return key;
    return found.replace(/\{(\w+)\}/g, (match, name: string) => (params && name in params ? String(params[name]) : match));
};

/** The host's links out (docs/ledger-viewer.md, The client part): a meta field's value, or a change; an `href`, or null for none. */
export type LinkTarget = { meta: string; value: unknown } | { change: number };
export type Linker = (target: LinkTarget) => string | null;

/** An error from the source as a sentence: the host's, or the package's word for it. */
export type Describe = (error: unknown) => string;
