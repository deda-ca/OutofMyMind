import type { ToolEffect, ToolEffects, ToolListView, ToolProviderView, ToolView } from '@jarvis/api';
import type { TranslationKey } from '../../../i18n/index.ts';

// What the screens need to know about tools (docs/tools.md): whether one is offered, the shortcuts of the agent dialog,
// and the tools a skill needs that an agent lacks. No Vue here, so it can be tested on its own.

/** Each effect's name, and what it means, as text keys. */
export const EFFECT_LABEL: Record<keyof ToolEffects, TranslationKey> = {
    read: 'assistant.tool.effectRead',
    write: 'assistant.tool.effectWrite',
    destructive: 'assistant.tool.effectDestructive',
    external: 'assistant.tool.effectExternal'
};
export const EFFECT_HINT: Record<keyof ToolEffects, TranslationKey> = {
    read: 'assistant.tool.hintRead',
    write: 'assistant.tool.hintWrite',
    destructive: 'assistant.tool.hintDestructive',
    external: 'assistant.tool.hintExternal'
};

/** The pill colour of each effect (the Tools screen and the tool picker); external is `theme-info`. */
export const EFFECT_THEME: Record<ToolEffect, string> = { read: 'theme-secondary', write: 'theme-warning', destructive: 'theme-danger' };

/** Whether a tool's effect is on (and, when it is external, external too). */
export function effectAllowed(tool: Pick<ToolView, 'effect' | 'external'>, effects: ToolEffects): boolean {
    return effects[tool.effect] && (!tool.external || effects.external);
}

/** Whether a tool is offered to the agents that have it: on, with its effect on. */
export function isOffered(tool: ToolView, effects: ToolEffects): boolean {
    return tool.enabled && effectAllowed(tool, effects);
}

/** The providers a picker lists: not a plugin that is off (it has no tools to pick until it is turned on). */
export function pickerProviders(view: ToolListView | null): ToolProviderView[] {
    return (view?.providers ?? []).filter((provider) => provider.status !== 'off');
}

/** Every tool, with its provider. */
export function allTools(view: ToolListView | null): { provider: ToolProviderView; tool: ToolView }[] {
    return (view?.providers ?? []).flatMap((provider) => provider.tools.map((tool) => ({ provider, tool })));
}

/** A tool by its full name. */
export function findTool(view: ToolListView | null, name: string): { provider: ToolProviderView; tool: ToolView } | null {
    return allTools(view).find((item) => item.tool.name === name) ?? null;
}

/** The picker's shortcuts: every tool that only reads, or every tool. */
export function shortcutTools(view: ToolListView | null, which: 'read' | 'all'): string[] {
    return allTools(view)
        .filter(({ tool }) => which === 'all' || tool.effect === 'read')
        .map(({ tool }) => tool.name);
}

/** The tools a skill needs that an agent doesn't have (docs/skills.md, Tools). */
export function missingTools(needed: readonly string[], agentTools: readonly string[]): string[] {
    const has = new Set(agentTools);
    return needed.filter((name) => !has.has(name));
}

/** The tool names in a list that no provider has any more (an MCP server removed): kept, and shown as gone. */
export function goneTools(view: ToolListView | null, names: readonly string[]): string[] {
    if (!view) return [];
    const known = new Set(allTools(view).map(({ tool }) => tool.name));
    return names.filter((name) => !known.has(name));
}

/** How a tool list reads in the picker: none, every tool there is now, or some of them ("only these"). */
export type ToolsMode = 'none' | 'all' | 'only';

export function toolsMode(view: ToolListView | null, names: readonly string[]): ToolsMode {
    if (names.length === 0) return 'none';
    const chosen = new Set(names);
    const every = allTools(view);
    return every.length > 0 && every.every(({ tool }) => chosen.has(tool.name)) ? 'all' : 'only';
}
