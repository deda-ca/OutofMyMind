import fs from 'node:fs/promises';
import path from 'node:path';
import z from 'zod';

import {
    type HostEventName,
    type PluginAccountHooks,
    type PluginDefinition,
    type PluginHost,
    type PluginInstance,
    type PluginSecrets,
    type PluginSocket,
    type PluginVault,
    type PluginVaultAccess,
    type Messenger,
    type NotificationChannel,
    type SignInWindow,
    type ToolProvider
} from '@jarvis/plugin';
import type { ProviderSecretView } from '../types/tool.ts';
import type { Logger } from '../utility/logger.ts';
import { PLUGINS } from './registry.ts';
import { PLUGIN_DATA, pluginDataPath } from '../utility/data-layout.ts';

export * from './registry.ts';

// The plugins (docs/plugins.md): each is started when its config section says `enabled`, given a host, and stopped with
// Jarvis. A section changed on save is given to the running plugin; a plugin turned on or off is started or stopped.

/** The `plugins` section of the config file: one section per plugin, its own settings and `enabled`. */
export function pluginsSchema(plugins: readonly PluginDefinition[] = PLUGINS) {
    const shape: Record<string, z.ZodType> = {};
    for (const plugin of plugins) {
        const section = plugin.settings.extend({
            enabled: z
                .boolean()
                .default(plugin.enabledByDefault)
                .meta({ kind: 'bool', description: `Turn ${plugin.name} on or off.` })
        });
        shape[plugin.id] = section.prefault({}).meta({ description: plugin.description, ...(plugin.setup ? { setup: plugin.setup } : {}) });
    }
    return z.object(shape).strict();
}

export const PluginsSchema = pluginsSchema();

/** What the plugins leave out of the backups, from the data folder (`system/plugins/browser/data/profile`): each one's `backupExclude`, on or off. */
export function pluginsBackupExclude(plugins: readonly PluginDefinition[] = PLUGINS): string[] {
    return plugins.flatMap((plugin) => (plugin.backupExclude ?? []).map((item) => `${pluginDataPath(plugin.id)}/${item}`));
}

/** The `plugins` section as read: by plugin id, its settings with `enabled`. */
export type PluginsSettings = Record<string, Record<string, unknown> & { enabled: boolean }>;

/** The plugins the settings turn on (or leave on by default): their ids. Whether they started is another matter. */
export function pluginsOn(settings: PluginsSettings, plugins: readonly PluginDefinition[] = PLUGINS): Set<string> {
    return new Set(plugins.filter((plugin) => settings[plugin.id]?.enabled ?? plugin.enabledByDefault).map((plugin) => plugin.id));
}

/** What the host is made of on the server's side. */
export interface PluginsContext {
    logger: (plugin: PluginDefinition) => Logger;
    /** A plugin's own data, in the database. */
    store: (id: string) => PluginHost<unknown>['store'];
    ask: PluginHost<unknown>['ask'];
    /** The model for work with no reply: a scheduled task's (the default agent's, else the default model). */
    model: PluginHost<unknown>['model'];
    /** The plugins' folder (`system/plugins/` in the data folder): each plugin's data is `<pluginsDir>/<id>/data/`. */
    pluginsDir: string;
    notify: PluginHost<unknown>['notify'];
    /** A plugin's state changed: the Tools screens load again. */
    changed: () => void;
    /** Tells the open screens something from a plugin. */
    publish: (plugin: string, name: string, data: Record<string, unknown>) => void;
    /**
     * The Vault, lent to one plugin (docs/vault.md): the accounts of the uses its definition declares, and their secrets
     * only for their own servers.
     */
    vault: (plugin: PluginDefinition) => PluginVault;
    /**
     * A plugin's own secrets in the Vault (docs/vault.md, A plugin's secrets): lent to it as `host.secrets`, and kept from
     * its card on the Tools screen. Never read here.
     */
    secrets: {
        lend(plugin: PluginDefinition): PluginSecrets;
        has(plugin: PluginDefinition, name: string): Promise<boolean>;
        set(plugin: PluginDefinition, name: string, value: string): Promise<void>;
        remove(plugin: PluginDefinition, name: string): Promise<void>;
        locked(): boolean;
    };
    /** Listens to one of the host's events (the Vault's); returns what stops it. */
    events: (name: HostEventName, listener: () => void) => () => void;
    /** The notifications' channels: a running plugin's are added, and taken away when it stops (docs/notifications.md). */
    channels?: { add(channel: NotificationChannel): void; remove(channel: NotificationChannel): Promise<void> };
    /** The messengers (docs/messengers.md): a running plugin's are added, and taken away when it stops. */
    messengers?: { add(messenger: Messenger): void; remove(messenger: Messenger): Promise<void> };
    /**
     * Changes some of a plugin's settings, as set on its card (`host.saveSettings`): its settings record, the rest of it
     * kept, applied at once. Throws when they would be invalid. Absent: refused (tests).
     */
    saveSettings?: (id: string, change: Record<string, unknown>) => Promise<void>;
    /** The `plugins` settings to start with: `setSettings` and `reload` give them again once read, and on each change. */
    settings: PluginsSettings;
    /** Its own plugins instead of the registry's (tests). */
    plugins?: readonly PluginDefinition[];
}

/** A plugin, as the Tools screen lists it: its definition, whether its section says on, and why it didn't start (on, but not running). */
export interface PluginState {
    definition: PluginDefinition;
    on: boolean;
    running: boolean;
    error: string | null;
}

interface Running {
    definition: PluginDefinition;
    instance: PluginInstance;
    /** Its subscriptions to the host's events, ended when it stops. */
    unsubscribe: (() => void)[];
}

/** The plugins that are on, running, and their settings as the config file says now. */
export class Plugins {
    private readonly ctx: PluginsContext;
    private readonly definitions: readonly PluginDefinition[];
    private settings: PluginsSettings;
    private running: Running[] = [];
    /** Why a plugin that is on didn't start, by id; cleared when it starts or is turned off. */
    private readonly failed = new Map<string, string>();
    /** The start, reload or stop going on: one at a time, so two reloads close together never start a plugin twice. */
    private queue: Promise<void> = Promise.resolve();

    constructor(ctx: PluginsContext) {
        this.ctx = ctx;
        this.definitions = ctx.plugins ?? PLUGINS;
        this.settings = ctx.settings;
    }

    /** Starts the plugins that are on. A plugin that fails to start is logged and left out; the others start. */
    public start(): Promise<void> {
        return this.serial(() => this.apply());
    }

    public stop(): Promise<void> {
        return this.serial(async () => {
            const running = this.running;
            this.running = [];
            await Promise.all(running.map((item) => this.stopOne(item)));
        });
    }

    /** Every plugin of the registry, in its order: on or off, running or not (the Tools screen shows them all). */
    public list(): PluginState[] {
        return this.definitions.map((definition) => ({
            definition,
            on: this.isOn(definition),
            running: this.running.some((item) => item.definition.id === definition.id),
            error: this.failed.get(definition.id) ?? null
        }));
    }

    /** Whether there is a plugin with this id, on or off. */
    public has(id: string): boolean {
        return this.definitions.some((definition) => definition.id === id);
    }

    /** The plugins' own definitions: the `plugins` section is checked with them. */
    public get plugins(): readonly PluginDefinition[] {
        return this.definitions;
    }

    /** What takes a screen's socket to a running plugin, or null when it is off or has no socket. */
    public socket(id: string): ((socket: PluginSocket) => void) | null {
        const instance = this.running.find((item) => item.definition.id === id)?.instance;
        return instance?.socket ? (socket) => instance.socket!(socket) : null;
    }

    /** A running plugin's secrets, as its card shows them: each one it declares, and whether it is set. None for another provider. */
    public async secrets(id: string): Promise<ProviderSecretView[]> {
        const definition = this.running.find((item) => item.definition.id === id)?.definition;
        if (!definition?.secrets) return [];
        return Promise.all(definition.secrets.map(async (secret) => ({ name: secret.name, label: secret.label, hint: secret.hint ?? null, set: await this.ctx.secrets.has(definition, secret.name) })));
    }

    /**
     * Keeps a running plugin's secret, typed on its card, or removes it (`null`); the plugin hears a `vault.changed`.
     * Done, or why not: no such secret (or plugin running), or the Vault is locked.
     */
    public async setSecret(id: string, name: string, value: string | null): Promise<{ done: true } | { done: false; why: 'notFound' | 'locked'; plugin: string }> {
        const definition = this.running.find((item) => item.definition.id === id)?.definition;
        if (!definition?.secrets?.some((secret) => secret.name === name)) return { done: false, why: 'notFound', plugin: definition?.name ?? id };
        if (this.ctx.secrets.locked()) return { done: false, why: 'locked', plugin: definition.name };
        if (value === null) await this.ctx.secrets.remove(definition, name);
        else await this.ctx.secrets.set(definition, name, value);
        return { done: true };
    }

    /** The running plugins' ids: the client shows their screens (the Browser). */
    public ids(): string[] {
        return this.running.map((item) => item.definition.id);
    }

    /**
     * The running plugins' hooks for the Vault's accounts (trying one, their choices for it): Mail's, Calendar's. Only a
     * plugin that declares Vault uses (`vault`) has them, with what it declares: they are called only for its uses' accounts.
     */
    public accountHooks(): { plugin: { id: string; name: string; icon: string }; access: PluginVaultAccess; hooks: PluginAccountHooks }[] {
        return this.running.flatMap((item) => {
            const access = item.definition.vault;
            if (!item.instance.accounts || !access?.uses.length) return [];
            return [{ plugin: { id: item.definition.id, name: item.definition.name, icon: item.definition.icon }, access, hooks: item.instance.accounts }];
        });
    }

    /** What opens a sign-in page for the owner: the first running plugin offering it (the Browser), or null. */
    public signInPage(): ((url: string) => Promise<SignInWindow | null>) | null {
        const instance = this.running.find((item) => item.instance.signInPage)?.instance;
        return instance ? (url) => instance.signInPage!(url) : null;
    }

    /** The running plugins' providers, in the registry's order. */
    public providers(): ToolProvider[] {
        return this.running.map((item) => item.instance.provider);
    }

    /** Before a backup: each running plugin writes what should be in it. A failure is logged; the backup goes on. */
    public async beforeBackup(): Promise<void> {
        for (const item of this.running) {
            try {
                await item.instance.beforeBackup?.();
            } catch (error) {
                this.ctx.logger(item.definition).warn({ error }, `${item.definition.name} couldn’t get ready for the backup: ${(error as Error).message}`);
            }
        }
    }

    /** The `plugins` settings before the plugins start (read once the database is open). */
    public setSettings(settings: PluginsSettings): void {
        this.settings = settings;
    }

    /** The `plugins` settings changed (docs/settings.md): starts those turned on, stops those turned off. */
    public reload(settings: PluginsSettings): Promise<void> {
        return this.serial(() => this.reloadNow(settings));
    }

    private async reloadNow(settings: PluginsSettings): Promise<void> {
        const before = this.settings;
        const ids = this.ids().join();
        this.settings = settings;
        await this.apply();
        // One started or stopped: the open screens load the plugins and the Tools screen again.
        if (this.ids().join() !== ids) this.ctx.changed();
        // A running plugin whose section changed is told, once its settings() gives the new ones.
        for (const item of this.running) {
            const id = item.definition.id;
            if (!item.instance.reload || JSON.stringify(before[id]) === JSON.stringify(settings[id])) continue;
            try {
                await item.instance.reload();
            } catch (error) {
                this.ctx.logger(item.definition).warn({ error }, `${item.definition.name} couldn’t apply its new settings: ${(error as Error).message}`);
            }
        }
    }

    /** Runs one start, reload or stop after the one going on. */
    private serial(work: () => Promise<void>): Promise<void> {
        const run = this.queue.then(work);
        this.queue = run.catch(() => undefined);
        return run;
    }

    private isOn(definition: PluginDefinition): boolean {
        return pluginsOn(this.settings, [definition]).has(definition.id);
    }

    private async apply(): Promise<void> {
        const next: Running[] = [];
        for (const definition of this.definitions) {
            const on = this.isOn(definition);
            if (!on) this.failed.delete(definition.id);
            const current = this.running.find((item) => item.definition.id === definition.id);
            if (on && current) next.push(current);
            else if (on) {
                const started = await this.startOne(definition);
                if (started) next.push(started);
            } else if (current) await this.stopOne(current);
        }
        this.running = next;
    }

    private async startOne(definition: PluginDefinition): Promise<Running | null> {
        const logger = this.ctx.logger(definition);
        const dataDir = path.join(this.ctx.pluginsDir, definition.id, PLUGIN_DATA);
        const unsubscribe: (() => void)[] = [];
        const host: PluginHost<unknown> = {
            logger,
            // Read on every use, so a saved config file reaches a running plugin.
            settings: () => sectionOf(this.settings, definition),
            saveSettings: async (change) => {
                if (!this.ctx.saveSettings) throw new Error('Settings can’t be saved here.');
                await this.ctx.saveSettings(definition.id, change as Record<string, unknown>);
            },
            store: this.ctx.store(definition.id),
            ask: this.ctx.ask,
            model: this.ctx.model,
            dataDir,
            notify: this.ctx.notify,
            changed: this.ctx.changed,
            publish: (name, data = {}) => this.ctx.publish(definition.id, name, data),
            vault: this.ctx.vault(definition),
            secrets: this.ctx.secrets.lend(definition),
            events: {
                on: (name, listener) => {
                    // The Vault's events only for a plugin that declares what it uses of it, or secrets of its own.
                    if (name.startsWith('vault.') && !definition.vault && !definition.secrets?.length) return () => undefined;
                    const stop = this.ctx.events(name, listener);
                    unsubscribe.push(stop);
                    return stop;
                }
            }
        };
        try {
            await fs.mkdir(dataDir, { recursive: true });
            const instance = await definition.create(host as PluginHost<never>);
            if (instance.provider.id !== definition.id) throw new Error(`its provider's id is "${instance.provider.id}", not "${definition.id}"`);
            for (const channel of instance.channels ?? []) this.ctx.channels?.add(channel);
            for (const messenger of instance.messengers ?? []) this.ctx.messengers?.add(messenger);
            this.failed.delete(definition.id);
            logger.info(`${definition.name} started.`);
            return { definition, instance, unsubscribe };
        } catch (error) {
            for (const stop of unsubscribe) stop();
            this.failed.set(definition.id, (error as Error).message);
            logger.error({ error }, `${definition.name} couldn’t start: ${(error as Error).message}`);
            return null;
        }
    }

    private async stopOne(item: Running): Promise<void> {
        for (const stop of item.unsubscribe) stop();
        try {
            for (const channel of item.instance.channels ?? []) await this.ctx.channels?.remove(channel);
            for (const messenger of item.instance.messengers ?? []) await this.ctx.messengers?.remove(messenger);
            await item.instance.stop?.();
        } catch (error) {
            this.ctx.logger(item.definition).warn({ error }, `${item.definition.name} didn’t stop cleanly.`);
        }
    }
}

/** A plugin's settings, without `enabled`: what its schema describes. Its defaults when the section is missing. */
function sectionOf(settings: PluginsSettings, definition: PluginDefinition): unknown {
    const section = settings[definition.id] ?? definition.settings.parse({});
    const { enabled: _enabled, ...rest } = section as Record<string, unknown>;
    return rest;
}
export * from './text.ts';
