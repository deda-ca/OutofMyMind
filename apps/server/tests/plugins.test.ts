import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import z from 'zod';

import { PluginProvider, definePlugin, defineTool, type PluginDefinition } from '@jarvis/plugin';
import { createLogger } from '../src/utility/logger.ts';
import { PLUGIN_IDS, Plugins, pluginsBackupExclude, pluginsSchema, type PluginsContext, type PluginsSettings } from '../src/plugins/index.ts';
import { RESERVED_PROVIDER_IDS } from '../src/types/index.ts';

/** A plugin whose tool says its setting, and that counts its starts and stops. */
function fakePlugin(id: string, enabledByDefault: boolean, counts = { started: 0, stopped: 0 }, fail = false): PluginDefinition {
    return definePlugin({
        id,
        name: `Fake ${id}`,
        icon: '🧪',
        description: 'A plugin for tests.',
        enabledByDefault,
        settings: z.object({ word: z.string().default('hello') }).strict(),
        create(host) {
            if (fail) throw new Error('it broke');
            counts.started++;
            class Provider extends PluginProvider {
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
    }) as unknown as PluginDefinition;
}

function plugins(definitions: PluginDefinition[], settings: PluginsSettings = {}, overrides: Partial<PluginsContext> = {}): Plugins {
    const values = new Map<string, unknown>();
    return new Plugins({
        logger: () => createLogger({ console: false }),
        store: () => ({ get: async (key) => values.get(key), set: async (key, value) => void values.set(key, value) }),
        ask: async () => '',
        model: async () => null,
        pluginsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-plugins-')),
        notify: async () => undefined,
        changed: () => undefined,
        publish: () => undefined,
        vault: () => ({ accounts: async () => [], locked: () => false, password: async () => '', token: async () => '' }),
        secrets: { lend: () => ({ get: async () => null, set: async () => undefined }), has: async () => false, set: async () => undefined, remove: async () => undefined, locked: () => false },
        events: () => () => undefined,
        settings,
        plugins: definitions,
        ...overrides
    });
}

const say = async (running: Plugins, id: string) =>
    (
        await running
            .providers()
            .find((provider) => provider.id === id)!
            .tools()[0]!
            .run({}, { signal: new AbortController().signal })
    ).text;

describe('Plugins', () => {
    it('starts the plugins that are on (by default or by their section), with their settings', async () => {
        const running = plugins([fakePlugin('alpha', true), fakePlugin('beta', false), fakePlugin('gamma', false)], { gamma: { enabled: true, word: 'hi' } });
        await running.start();
        expect(running.providers().map((provider) => [provider.id, provider.source])).toEqual([
            ['alpha', 'plugin'],
            ['gamma', 'plugin']
        ]);
        expect(await say(running, 'alpha')).toBe('hello');
        expect(await say(running, 'gamma')).toBe('hi');
    });

    it('on reload, gives a running plugin its new settings, starts one turned on and stops one turned off', async () => {
        const alpha = { started: 0, stopped: 0 };
        const beta = { started: 0, stopped: 0 };
        const running = plugins([fakePlugin('alpha', true, alpha), fakePlugin('beta', false, beta)]);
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

    it('tells a running plugin that has reload when its section changed, and only then', async () => {
        let reloads = 0;
        const definition = definePlugin({
            id: 'alpha',
            name: 'Alpha',
            icon: '🧪',
            description: '',
            enabledByDefault: true,
            settings: z.object({ word: z.string().default('hello') }).strict(),
            create(host) {
                class Provider extends PluginProvider {
                    readonly id = 'alpha';
                    readonly name = 'Alpha';
                    readonly icon = '🧪';
                    readonly description = '';
                    readonly instructions = '';
                    protected makeTools() {
                        return [];
                    }
                }
                return { provider: new Provider(), reload: () => void (reloads += host.settings().word === 'changed' ? 1 : 100) };
            }
        }) as unknown as PluginDefinition;
        const running = plugins([definition], { alpha: { enabled: true, word: 'hello' } });
        await running.start();
        await running.reload({ alpha: { enabled: true, word: 'hello' } });
        expect(reloads).toBe(0);
        await running.reload({ alpha: { enabled: true, word: 'changed' } });
        expect(reloads).toBe(1);
        await running.stop();
    });

    it('leaves out a plugin that fails to start; the others start', async () => {
        const running = plugins([fakePlugin('alpha', true, undefined, true), fakePlugin('beta', true)]);
        await running.start();
        expect(running.providers().map((provider) => provider.id)).toEqual(['beta']);
    });

    it('lists every plugin, on or off, with why one that is on didn’t start; and says when one started or stopped', async () => {
        let changed = 0;
        const running = plugins([fakePlugin('alpha', true, undefined, true), fakePlugin('beta', true), fakePlugin('gamma', false)], {}, { changed: () => void changed++ });
        await running.start();
        const list = () => running.list().map((item) => [item.definition.id, item.on, item.running, item.error]);
        expect(list()).toEqual([
            ['alpha', true, false, 'it broke'],
            ['beta', true, true, null],
            ['gamma', false, false, null]
        ]);
        expect(running.has('gamma')).toBe(true);
        expect(running.has('omega')).toBe(false);
        await running.reload({ alpha: { enabled: false, word: 'x' }, beta: { enabled: true, word: 'x' }, gamma: { enabled: true, word: 'x' } });
        expect(list()).toEqual([
            ['alpha', false, false, null],
            ['beta', true, true, null],
            ['gamma', true, true, null]
        ]);
        expect(changed).toBe(1);
        await running.reload({ alpha: { enabled: false, word: 'x' }, beta: { enabled: true, word: 'y' }, gamma: { enabled: true, word: 'x' } });
        expect(changed).toBe(1);
        await running.stop();
    });

    it('starts a plugin once when two reloads come together', async () => {
        const beta = { started: 0, stopped: 0 };
        const running = plugins([fakePlugin('beta', false, beta)]);
        await running.start();
        const on = { beta: { enabled: true, word: 'x' } };
        await Promise.all([running.reload(on), running.reload(on)]);
        expect(beta).toEqual({ started: 1, stopped: 0 });
        expect(running.providers().map((provider) => provider.id)).toEqual(['beta']);
        await running.stop();
    });

    it('checks each plugin’s section with its schema, `enabled` added', () => {
        const schema = pluginsSchema([fakePlugin('alpha', true)]);
        expect(schema.parse({})).toEqual({ alpha: { enabled: true, word: 'hello' } });
        expect(schema.safeParse({ alpha: { word: 3 } }).success).toBe(false);
        expect(schema.safeParse({ alpha: { other: 1 } }).success).toBe(false);
        expect(schema.safeParse({ omega: {} }).success).toBe(false);
    });

    it('gives each plugin a data folder of its own, and asks the running ones to get ready before a backup', async () => {
        const seen: { dataDir?: string; backups: number; sockets: number } = { backups: 0, sockets: 0 };
        const definition = definePlugin({
            id: 'keeper',
            name: 'Keeper',
            icon: '🧪',
            description: '',
            enabledByDefault: true,
            settings: z.object({}).strict(),
            backupExclude: ['cache', 'big/file'],
            create(host) {
                seen.dataDir = host.dataDir;
                class Provider extends PluginProvider {
                    readonly id = 'keeper';
                    readonly name = 'Keeper';
                    readonly icon = '🧪';
                    readonly description = '';
                    readonly instructions = '';
                    protected makeTools() {
                        return [];
                    }
                }
                return {
                    provider: new Provider(),
                    socket: () => void seen.sockets++,
                    beforeBackup: async () => {
                        seen.backups++;
                        throw new Error('a failure is only logged');
                    }
                };
            }
        }) as unknown as PluginDefinition;
        const running = plugins([definition]);
        await running.start();
        expect(seen.dataDir!.split(path.sep).slice(-2)).toEqual(['keeper', 'data']);
        expect(fs.statSync(seen.dataDir!).isDirectory()).toBe(true);
        await running.beforeBackup();
        expect(seen.backups).toBe(1);
        // Its socket: a screen's is given to it; none for a plugin that isn't running.
        running.socket('keeper')!({ send: () => undefined, close: () => undefined, onMessage: () => undefined, onClose: () => undefined, buffered: 0 });
        expect(seen.sockets).toBe(1);
        expect(running.socket('nope')).toBeNull();
        expect(running.ids()).toEqual(['keeper']);
        expect(pluginsBackupExclude([definition])).toEqual(['system/plugins/keeper/data/cache', 'system/plugins/keeper/data/big/file']);
        await running.stop();
    });

    it('lends the Vault scoped to what a plugin declares: its events and account hooks only with a declaration', async () => {
        const lent: string[] = [];
        const heard: string[] = [];
        const hooked = (id: string, vault?: PluginDefinition['vault']) =>
            definePlugin({
                id,
                name: id,
                icon: '🧪',
                description: '',
                enabledByDefault: true,
                settings: z.object({}).strict(),
                ...(vault ? { vault } : {}),
                create(host) {
                    host.events.on('vault.changed', () => void heard.push(id));
                    class Provider extends PluginProvider {
                        readonly id = id;
                        readonly name = id;
                        readonly icon = '🧪';
                        readonly description = '';
                        readonly instructions = '';
                        protected makeTools() {
                            return [];
                        }
                    }
                    return { provider: new Provider(), accounts: { choices: async () => [] } };
                }
            }) as unknown as PluginDefinition;
        const listeners: (() => void)[] = [];
        const running = plugins(
            [hooked('mail', { uses: ['mail'], scopes: ['mail'] }), hooked('other')],
            {},
            {
                vault: (plugin) => {
                    lent.push(`${plugin.id}:${plugin.vault?.uses.join(',') ?? 'none'}`);
                    return { accounts: async () => [], locked: () => false, password: async () => '', token: async () => '' };
                },
                events: (_name, listener) => {
                    listeners.push(listener);
                    return () => undefined;
                }
            }
        );
        await running.start();
        expect(lent).toEqual(['mail:mail', 'other:none']);
        for (const listener of listeners) listener();
        expect(heard).toEqual(['mail']);
        expect(running.accountHooks().map((item) => [item.plugin.id, item.access.uses])).toEqual([['mail', ['mail']]]);
        await running.stop();
    });

    it('keeps a plugin’s own secrets from its card: listed with whether each is set, only the declared ones, not while locked', async () => {
        const kept = new Map<string, string>();
        const state = { locked: false, heard: 0 };
        const listeners: (() => void)[] = [];
        const secretive = definePlugin({
            id: 'bot',
            name: 'Bot',
            icon: '🧪',
            description: '',
            enabledByDefault: true,
            settings: z.object({}).strict(),
            secrets: [{ name: 'bot-token', label: 'plugin.bot.token', hint: 'plugin.bot.tokenHint' }],
            create(host) {
                host.events.on('vault.changed', () => void state.heard++);
                class Provider extends PluginProvider {
                    readonly id = 'bot';
                    readonly name = 'Bot';
                    readonly icon = '🧪';
                    readonly description = '';
                    readonly instructions = '';
                    protected makeTools() {
                        return [];
                    }
                }
                return { provider: new Provider() };
            }
        }) as unknown as PluginDefinition;
        const running = plugins(
            [secretive, fakePlugin('plain', true)],
            {},
            {
                secrets: {
                    lend: () => ({ get: async () => null, set: async () => undefined }),
                    has: async (plugin, name) => kept.has(`${plugin.id}/${name}`),
                    set: async (plugin, name, value) => void kept.set(`${plugin.id}/${name}`, value),
                    remove: async (plugin, name) => void kept.delete(`${plugin.id}/${name}`),
                    locked: () => state.locked
                },
                events: (_name, listener) => {
                    listeners.push(listener);
                    return () => undefined;
                }
            }
        );
        await running.start();
        expect(await running.secrets('bot')).toEqual([{ name: 'bot-token', label: 'plugin.bot.token', hint: 'plugin.bot.tokenHint', set: false }]);
        expect(await running.secrets('plain')).toEqual([]);
        expect(await running.setSecret('bot', 'bot-token', 'secret-1')).toEqual({ done: true });
        expect(kept.get('bot/bot-token')).toBe('secret-1');
        expect((await running.secrets('bot'))[0]?.set).toBe(true);
        expect(await running.setSecret('bot', 'other', 'x')).toMatchObject({ done: false, why: 'notFound' });
        expect(await running.setSecret('plain', 'bot-token', 'x')).toMatchObject({ done: false, why: 'notFound' });
        state.locked = true;
        expect(await running.setSecret('bot', 'bot-token', null)).toMatchObject({ done: false, why: 'locked', plugin: 'Bot' });
        state.locked = false;
        expect(await running.setSecret('bot', 'bot-token', null)).toEqual({ done: true });
        expect(kept.size).toBe(0);
        // Declaring secrets is enough to hear the Vault's events; the plain plugin subscribed to none.
        expect(listeners).toHaveLength(1);
        await running.stop();
    });

    it('reserves the plugins’ ids, so no MCP server takes one', () => {
        expect(PLUGIN_IDS).toContain('web');
        expect(RESERVED_PROVIDER_IDS).toContain('web');
    });
});
