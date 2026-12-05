import { describe, expect, it } from 'vitest';

import basalt from '../index.ts';
import { BASALT_MODELS } from '../src/models.ts';

// The Basalt plugin: the engine kind it brings, and a provider with no tools.

describe('the Basalt plugin', () => {
    it('brings the basalt kind: both APIs, chat, its health check, its usual port, and its models’ file', () => {
        expect(basalt.engine).toEqual({
            kind: 'basalt',
            apis: ['openai', 'anthropic'],
            task: 'chat',
            healthPath: '/health',
            preset: { url: 'http://127.0.0.1:5554', args: ['--port', '5554'] },
            models: BASALT_MODELS
        });
        expect(basalt.enabledByDefault).toBe(true);
        expect(basalt.settings.parse({})).toEqual({});
    });

    it('has no tools', async () => {
        const instance = await basalt.create({} as Parameters<typeof basalt.create>[0]);
        expect(instance.provider.id).toBe('basalt');
        expect(instance.provider.tools()).toEqual([]);
    });
});
