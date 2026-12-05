import { definePlugin } from '@jarvis/plugin';
import z from 'zod';

import { BASALT_MODELS } from './src/models.ts';

// 🪨 Basalt (docs/engine-plugins.md), a plugin (docs/plugins.md) that brings an engine kind: `basalt`, a Basalt server
// started through its run.sh (`basalt serve`, its Python server in front of the native engine). It has no tools. This file
// stays light, as the settings read it before any plugin starts: its models' file is a few plain functions.

export default definePlugin({
    id: 'basalt',
    name: 'Basalt',
    icon: '🪨',
    description: 'Basalt engines on AI → Engines: a Basalt server serving several models, one loaded at a time, on OpenAI’s and Anthropic’s APIs (docs/engine-plugins.md).',
    // On, so an engine of kind basalt works without anything to turn on.
    enabledByDefault: true,
    settings: z.object({}).strict(),
    engine: {
        kind: 'basalt',
        // Basalt serves OpenAI's chat completions and Anthropic's messages, and says so when it starts (`openai+anthropic`).
        apis: ['openai', 'anthropic'],
        task: 'chat',
        // Answers 200 once the HTTP server is up, before the weights load: `{ loaded, loading, percent, swap }`.
        healthPath: '/health',
        preset: { url: 'http://127.0.0.1:5554', args: ['--port', '5554'] },
        // Its models set up on AI → Engines → Models, written as its JSON config (src/models.ts): plain functions, no packages.
        models: BASALT_MODELS
    },
    async create() {
        const { BasaltProvider } = await import('./src/provider.ts');
        return { provider: new BasaltProvider() };
    }
});
