import type { PluginDefinition } from '@jarvis/plugin';
import basalt from '@jarvis/plugin-basalt';
import browser from '@jarvis/plugin-browser';
import calendar from '@jarvis/plugin-calendar';
import contacts from '@jarvis/plugin-contacts';
import mail from '@jarvis/plugin-mail';
import telegram from '@jarvis/plugin-telegram';
import weather from '@jarvis/plugin-weather';
import web from '@jarvis/plugin-web';

// The plugins this Jarvis has (docs/plugins.md), in the order the Tools screen shows them. A plugin is a workspace in
// `plugins/`; add it to the server's dependencies and here. Only its light definition is imported: the rest when it is on.

export const PLUGINS: readonly PluginDefinition[] = [
    web as unknown as PluginDefinition,
    browser as unknown as PluginDefinition,
    weather as unknown as PluginDefinition,
    mail as unknown as PluginDefinition,
    calendar as unknown as PluginDefinition,
    contacts as unknown as PluginDefinition,
    telegram as unknown as PluginDefinition,
    basalt as unknown as PluginDefinition
];

/** The plugins' ids: their config sections, and provider ids no MCP server can take. */
export const PLUGIN_IDS: readonly string[] = PLUGINS.map((plugin) => plugin.id);
