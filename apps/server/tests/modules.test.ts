import { describe, expect, it } from 'vitest';
import z from 'zod';

import { ModuleProvider, defineModule, defineTool, type ModuleDefinition } from '@jarvis/module';
import { createLogger } from '../src/utility/logger.ts';
import { MODULE_IDS, Modules, modulesSchema, type ModulesSettings } from '../src/modules/index.ts';
import { RESERVED_PROVIDER_IDS } from '../src/types/index.ts';

/** A module whose tool says its setting, and that counts its starts and stops. */
function fakeModule(id: string, enabledByDefault: boolean, counts = { started: 0, stopped: 0 }, fail = false): ModuleDefinition {
    return defineModule({
        id,
        name: `Fake ${id}`,
        icon: '🧪',
        description: 'A module for tests.',
        enabledByDefault,
        settings: z.object({ word: z.string().default('hello') }).strict(),
        create(host) {
            if (fail) throw new Error('it broke');
            counts.started++;
            class Provider extends ModuleProvider {
                readonly id = id;
                readonly name = `Fake ${id}`;
                readonly icon = '🧪';
                readonly description = '';
                readonly instructions = '';
                protected makeTools() {
                    return [defineTool({ name: 'say', description: 'Says the word.', effect: 'read', args: z.object({}), run: async () => host.settings().word })];
                }
            }
            return { provider: new Provider(), stop: async () => void counts.stopped++ };
        }
    }) as unknown as ModuleDefinition;
}

function modules(definitions: ModuleDefinition[], settings: ModulesSettings = {}): Modules {
    const values = new Map<string, unknown>();
    return new Modules({
        logger: () => createLogger({ console: false }),
        store: () => ({ get: async (key) => values.get(key), set: async (key, value) => void values.set(key, value) }),
        ask: async () => '',
        settings,
        modules: definitions
    });
}

const say = async (running: Modules, id: string) =>
    (
        await running
            .providers()
            .find((provider) => provider.id === id)!
            .tools()[0]!
            .run({}, { signal: new AbortController().signal })
    ).text;

describe('Modules', () => {
    it('starts the modules that are on (by default or by their section), with their settings', async () => {
        const running = modules([fakeModule('alpha', true), fakeModule('beta', false), fakeModule('gamma', false)], { gamma: { enabled: true, word: 'hi' } });
        await running.start();
        expect(running.providers().map((provider) => [provider.id, provider.source])).toEqual([
            ['alpha', 'module'],
            ['gamma', 'module']
        ]);
        expect(await say(running, 'alpha')).toBe('hello');
        expect(await say(running, 'gamma')).toBe('hi');
    });

    it('on reload, gives a running module its new settings, starts one turned on and stops one turned off', async () => {
        const alpha = { started: 0, stopped: 0 };
        const beta = { started: 0, stopped: 0 };
        const running = modules([fakeModule('alpha', true, alpha), fakeModule('beta', false, beta)]);
        await running.start();
        await running.reload({ alpha: { enabled: true, word: 'changed' }, beta: { enabled: true, word: 'b' } });
        expect(await say(running, 'alpha')).toBe('changed');
        expect(running.providers().map((provider) => provider.id)).toEqual(['alpha', 'beta']);
        expect(alpha).toEqual({ started: 1, stopped: 0 });
        await running.reload({ alpha: { enabled: false, word: 'x' }, beta: { enabled: true, word: 'b' } });
        expect(running.providers().map((provider) => provider.id)).toEqual(['beta']);
        expect(alpha).toEqual({ started: 1, stopped: 1 });
        await running.stop();
        expect(beta).toEqual({ started: 1, stopped: 1 });
        expect(running.providers()).toEqual([]);
    });

    it('leaves out a module that fails to start; the others start', async () => {
        const running = modules([fakeModule('alpha', true, undefined, true), fakeModule('beta', true)]);
        await running.start();
        expect(running.providers().map((provider) => provider.id)).toEqual(['beta']);
    });

    it('checks each module’s section with its schema, `enabled` added', () => {
        const schema = modulesSchema([fakeModule('alpha', true)]);
        expect(schema.parse({})).toEqual({ alpha: { enabled: true, word: 'hello' } });
        expect(schema.safeParse({ alpha: { word: 3 } }).success).toBe(false);
        expect(schema.safeParse({ alpha: { other: 1 } }).success).toBe(false);
        expect(schema.safeParse({ omega: {} }).success).toBe(false);
    });

    it('reserves the modules’ ids, so no plugin takes one', () => {
        expect(MODULE_IDS).toContain('web');
        expect(RESERVED_PROVIDER_IDS).toContain('web');
    });
});
