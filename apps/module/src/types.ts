// The types a tool provider is described with, shared by the server and every module (docs/modules.md).

/** What a tool does to data (docs/tools.md, Effects). */
export type ToolEffect = 'read' | 'write' | 'destructive';

/** Where a provider comes from: built into the server, a module (docs/modules.md), or a plugin (an MCP server). */
export type ProviderSource = 'builtin' | 'module' | 'plugin';

/** Whether a provider can be used now. */
export type ProviderStatus = 'ready' | 'starting' | 'failed';

/** Something the owner can do to a provider from the Tools screen (Open, Close): a button. */
export interface ProviderAction {
    id: string;
    /** An i18n key for its label: `module.browser.open`. */
    key: string;
    /** An i18n key for its tooltip. */
    hint?: string;
}

/** Something a provider reports about itself (a search API used up, or how much it was used): an i18n key and its values. */
export interface ToolNotice {
    /** An i18n key: `module.web.searchRefused`. */
    key: string;
    params: Record<string, string | number>;
    /** `warning`: something isn't working; `info`: how it is going. */
    level: 'info' | 'warning';
    /** Since when (ISO), when it says. */
    since: string | null;
}
