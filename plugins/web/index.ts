import { definePlugin } from '@jarvis/plugin';

import { WebSettingsSchema } from './src/types.ts';

// 🌐 Web (docs/web.md), a plugin (docs/plugins.md). This file stays light: the search and page code, and their packages,
// are imported only when the plugin is on.

export default definePlugin({
    id: 'web',
    name: 'Web',
    icon: '🌐',
    description: 'Searching the web through the search APIs set up, taking turns within their free searches (DuckDuckGo’s page as the fallback), and reading web pages and PDFs as text (docs/web.md).',
    enabledByDefault: true,
    settings: WebSettingsSchema,
    async create(host) {
        const { WebProvider } = await import('./src/provider.ts');
        const { usageStore } = await import('./src/usage.ts');
        return { provider: new WebProvider({ logger: host.logger, settings: host.settings, ask: host.ask, usage: usageStore(host.store) }) };
    }
});
