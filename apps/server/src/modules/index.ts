import fs from 'node:fs/promises';
import path from 'node:path';
import z from 'zod';

import {
    type HostEventName,
    type ModuleAccountHooks,
    type ModuleDefinition,
    type ModuleHost,
    type ModuleInstance,
    type ModuleSecrets,
    type ModuleSocket,
    type ModuleVault,
    type ModuleVaultAccess,
    type Messenger,
    type NotificationChannel,
    type SignInWindow,
    type ToolProvider
} from '@jarvis/module';
import type { ProviderSecretView } from '../types/tool.ts';
import type { Logger } from '../utility/logger.ts';
import { MODULES } from './registry.ts';
import { DATA_PATHS } from '../utility/data-layout.ts';

export * from './registry.ts';

// The modules (docs/modules.md): each is started when its config section says `enabled`, given a host, and stopped with
// Jarvis. A section changed on save is given to the running module; a module turned on or off is started or stopped.

/** The `modules` section of the config file: one section per module, its own settings and `enabled`. */
export function modulesSchema(modules: readonly ModuleDefinition[] = MODULES) {
    const shape: Record<string, z.ZodType> = {};
    for (const module of modules) {
        const section = module.settings.extend({
            enabled: z
                .boolean()
                .default(module.enabledByDefault)
                .meta({ kind: 'bool', description: `Turn ${module.name} on or off.` })
        });
        shape[module.id] = section.prefault({}).meta({ description: module.description });
    }
    return z.object(shape).strict();
}

export const ModulesSchema = modulesSchema();

/** What the modules leave out of the backups, from the data folder (`system/modules/browser/profile`): each one's `backupExclude`, on or off. */
export function modulesBackupExclude(modules: readonly ModuleDefinition[] = MODULES): string[] {
    return modules.flatMap((module) => (module.backupExclude ?? []).map((item) => `${DATA_PATHS.modules}/${module.id}/${item}`));
}

/** The `modules` section as read: by module id, its settings with `enabled`. */
export type ModulesSettings = Record<string, Record<string, unknown> & { enabled: boolean }>;

/** What the host is made of on the server's side. */
export interface ModulesContext {
    logger: (module: ModuleDefinition) => Logger;
    /** A module's own data, in the database. */
    store: (id: string) => ModuleHost<unknown>['store'];
    ask: ModuleHost<unknown>['ask'];
    /** The model for work with no reply: a scheduled task's (the default agent's, else the default model). */
    model: ModuleHost<unknown>['model'];
    /** The modules' folder (`system/modules/` in the data folder): each module's own is `<modulesDir>/<id>/`. */
    modulesDir: string;
    notify: ModuleHost<unknown>['notify'];
    /** A module's state changed: the Tools screens load again. */
    changed: () => void;
    /** Tells the open screens something from a module. */
    publish: (module: string, name: string, data: Record<string, unknown>) => void;
    /**
     * The Vault, lent to one module (docs/vault.md): the accounts of the uses its definition declares, and their secrets
     * only for their own servers.
     */
    vault: (module: ModuleDefinition) => ModuleVault;
    /**
     * A module's own secrets in the Vault (docs/vault.md, A module's secrets): lent to it as `host.secrets`, and kept from
     * its card on the Tools screen. Never read here.
     */
    secrets: {
        lend(module: ModuleDefinition): ModuleSecrets;
        has(module: ModuleDefinition, name: string): Promise<boolean>;
        set(module: ModuleDefinition, name: string, value: string): Promise<void>;
        remove(module: ModuleDefinition, name: string): Promise<void>;
        locked(): boolean;
    };
    /** Listens to one of the host's events (the Vault's); returns what stops it. */
    events: (name: HostEventName, listener: () => void) => () => void;
    /** The notifications' channels: a running module's are added, and taken away when it stops (docs/notifications.md). */
    channels?: { add(channel: NotificationChannel): void; remove(channel: NotificationChannel): Promise<void> };
    /** The messengers (docs/messengers.md): a running module's are added, and taken away when it stops. */
    messengers?: { add(messenger: Messenger): void; remove(messenger: Messenger): Promise<void> };
    /**
     * Changes some of a module's settings, as set on its card (`host.saveSettings`): its settings record, the rest of it
     * kept, applied at once. Throws when they would be invalid. Absent: refused (tests).
     */
    saveSettings?: (id: string, change: Record<string, unknown>) => Promise<void>;
    /** The `modules` settings to start with: `setSettings` and `reload` give them again once read, and on each change. */
    settings: ModulesSettings;
    /** Its own modules instead of the registry's (tests). */
    modules?: readonly ModuleDefinition[];
}

/** A module, as the Tools screen lists it: its definition, whether its section says on, and why it didn't start (on, but not running). */
export interface ModuleState {
    definition: ModuleDefinition;
    on: boolean;
    running: boolean;
    error: string | null;
}

interface Running {
    definition: ModuleDefinition;
    instance: ModuleInstance;
    /** Its subscriptions to the host's events, ended when it stops. */
    unsubscribe: (() => void)[];
}

/** The modules that are on, running, and their settings as the config file says now. */
export class Modules {
    private readonly ctx: ModulesContext;
    private readonly definitions: readonly ModuleDefinition[];
    private settings: ModulesSettings;
    private running: Running[] = [];
    /** Why a module that is on didn't start, by id; cleared when it starts or is turned off. */
    private readonly failed = new Map<string, string>();
    /** The start, reload or stop going on: one at a time, so two reloads close together never start a module twice. */
    private queue: Promise<void> = Promise.resolve();

    constructor(ctx: ModulesContext) {
        this.ctx = ctx;
        this.definitions = ctx.modules ?? MODULES;
        this.settings = ctx.settings;
    }

    /** Starts the modules that are on. A module that fails to start is logged and left out; the others start. */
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

    /** Every module of the registry, in its order: on or off, running or not (the Tools screen shows them all). */
    public list(): ModuleState[] {
        return this.definitions.map((definition) => ({
            definition,
            on: this.isOn(definition),
            running: this.running.some((item) => item.definition.id === definition.id),
            error: this.failed.get(definition.id) ?? null
        }));
    }

    /** Whether there is a module with this id, on or off. */
    public has(id: string): boolean {
        return this.definitions.some((definition) => definition.id === id);
    }

    /** The modules' own definitions: the `modules` section is checked with them. */
    public get modules(): readonly ModuleDefinition[] {
        return this.definitions;
    }

    /** What takes a screen's socket to a running module, or null when it is off or has no socket. */
    public socket(id: string): ((socket: ModuleSocket) => void) | null {
        const instance = this.running.find((item) => item.definition.id === id)?.instance;
        return instance?.socket ? (socket) => instance.socket!(socket) : null;
    }

    /** A running module's secrets, as its card shows them: each one it declares, and whether it is set. None for another provider. */
    public async secrets(id: string): Promise<ProviderSecretView[]> {
        const definition = this.running.find((item) => item.definition.id === id)?.definition;
        if (!definition?.secrets) return [];
        return Promise.all(definition.secrets.map(async (secret) => ({ name: secret.name, label: secret.label, hint: secret.hint ?? null, set: await this.ctx.secrets.has(definition, secret.name) })));
    }

    /**
     * Keeps a running module's secret, typed on its card, or removes it (`null`); the module hears a `vault.changed`.
     * Done, or why not: no such secret (or module running), or the Vault is locked.
     */
    public async setSecret(id: string, name: string, value: string | null): Promise<{ done: true } | { done: false; why: 'notFound' | 'locked'; module: string }> {
        const definition = this.running.find((item) => item.definition.id === id)?.definition;
        if (!definition?.secrets?.some((secret) => secret.name === name)) return { done: false, why: 'notFound', module: definition?.name ?? id };
        if (this.ctx.secrets.locked()) return { done: false, why: 'locked', module: definition.name };
        if (value === null) await this.ctx.secrets.remove(definition, name);
        else await this.ctx.secrets.set(definition, name, value);
        return { done: true };
    }

    /** The running modules' ids: the client shows their screens (the Browser). */
    public ids(): string[] {
        return this.running.map((item) => item.definition.id);
    }

    /**
     * The running modules' hooks for the Vault's accounts (trying one, their choices for it): Mail's, Calendar's. Only a
     * module that declares Vault uses (`vault`) has them, with what it declares: they are called only for its uses' accounts.
     */
    public accountHooks(): { module: { id: string; name: string; icon: string }; access: ModuleVaultAccess; hooks: ModuleAccountHooks }[] {
        return this.running.flatMap((item) => {
            const access = item.definition.vault;
            if (!item.instance.accounts || !access?.uses.length) return [];
            return [{ module: { id: item.definition.id, name: item.definition.name, icon: item.definition.icon }, access, hooks: item.instance.accounts }];
        });
    }

    /** What opens a sign-in page for the owner: the first running module offering it (the Browser), or null. */
    public signInPage(): ((url: string) => Promise<SignInWindow | null>) | null {
        const instance = this.running.find((item) => item.instance.signInPage)?.instance;
        return instance ? (url) => instance.signInPage!(url) : null;
    }

    /** The running modules' providers, in the registry's order. */
    public providers(): ToolProvider[] {
        return this.running.map((item) => item.instance.provider);
    }

    /** Before a backup: each running module writes what should be in it. A failure is logged; the backup goes on. */
    public async beforeBackup(): Promise<void> {
        for (const item of this.running) {
            try {
                await item.instance.beforeBackup?.();
            } catch (error) {
                this.ctx.logger(item.definition).warn({ error }, `${item.definition.name} couldn’t get ready for the backup: ${(error as Error).message}`);
            }
        }
    }

    /** The `modules` settings before the modules start (read once the database is open). */
    public setSettings(settings: ModulesSettings): void {
        this.settings = settings;
    }

    /** The `modules` settings changed (docs/settings.md): starts those turned on, stops those turned off. */
    public reload(settings: ModulesSettings): Promise<void> {
        return this.serial(() => this.reloadNow(settings));
    }

    private async reloadNow(settings: ModulesSettings): Promise<void> {
        const before = this.settings;
        const ids = this.ids().join();
        this.settings = settings;
        await this.apply();
        // One started or stopped: the open screens load the modules and the Tools screen again.
        if (this.ids().join() !== ids) this.ctx.changed();
        // A running module whose section changed is told, once its settings() gives the new ones.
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

    private isOn(definition: ModuleDefinition): boolean {
        return this.settings[definition.id]?.enabled ?? definition.enabledByDefault;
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

    private async startOne(definition: ModuleDefinition): Promise<Running | null> {
        const logger = this.ctx.logger(definition);
        const dataDir = path.join(this.ctx.modulesDir, definition.id);
        const unsubscribe: (() => void)[] = [];
        const host: ModuleHost<unknown> = {
            logger,
            // Read on every use, so a saved config file reaches a running module.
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
                    // The Vault's events only for a module that declares what it uses of it, or secrets of its own.
                    if (name.startsWith('vault.') && !definition.vault && !definition.secrets?.length) return () => undefined;
                    const stop = this.ctx.events(name, listener);
                    unsubscribe.push(stop);
                    return stop;
                }
            }
        };
        try {
            await fs.mkdir(dataDir, { recursive: true });
            const instance = await definition.create(host as ModuleHost<never>);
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

/** A module's settings, without `enabled`: what its schema describes. Its defaults when the section is missing. */
function sectionOf(settings: ModulesSettings, definition: ModuleDefinition): unknown {
    const section = settings[definition.id] ?? definition.settings.parse({});
    const { enabled: _enabled, ...rest } = section as Record<string, unknown>;
    return rest;
}
