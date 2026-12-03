import z from 'zod';

import type { ModuleDefinition, ModuleHost, ModuleInstance, ToolProvider } from '@jarvis/module';
import type { Logger } from '../utility/logger.ts';
import { MODULES } from './registry.ts';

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

/** The `modules` section as read: by module id, its settings with `enabled`. */
export type ModulesSettings = Record<string, Record<string, unknown> & { enabled: boolean }>;

/** What the host is made of on the server's side. */
export interface ModulesContext {
    logger: (module: ModuleDefinition) => Logger;
    /** A module's own data, in the database. */
    store: (id: string) => ModuleHost<unknown>['store'];
    ask: ModuleHost<unknown>['ask'];
    /** The `modules` section as the config file said at start. */
    settings: ModulesSettings;
    /** Its own modules instead of the registry's (tests). */
    modules?: readonly ModuleDefinition[];
}

interface Running {
    definition: ModuleDefinition;
    instance: ModuleInstance;
}

/** The modules that are on, running, and their settings as the config file says now. */
export class Modules {
    private readonly ctx: ModulesContext;
    private readonly definitions: readonly ModuleDefinition[];
    private settings: ModulesSettings;
    private running: Running[] = [];

    constructor(ctx: ModulesContext) {
        this.ctx = ctx;
        this.definitions = ctx.modules ?? MODULES;
        this.settings = ctx.settings;
    }

    /** Starts the modules that are on. A module that fails to start is logged and left out; the others start. */
    public async start(): Promise<void> {
        await this.apply();
    }

    public async stop(): Promise<void> {
        const running = this.running;
        this.running = [];
        await Promise.all(running.map((item) => this.stopOne(item)));
    }

    /** The running modules' providers, in the registry's order. */
    public providers(): ToolProvider[] {
        return this.running.map((item) => item.instance.provider);
    }

    /** The `modules` section changed (the config file was saved): starts those turned on, stops those turned off. */
    public async reload(settings: ModulesSettings): Promise<void> {
        this.settings = settings;
        await this.apply();
    }

    private async apply(): Promise<void> {
        const next: Running[] = [];
        for (const definition of this.definitions) {
            const on = this.settings[definition.id]?.enabled ?? definition.enabledByDefault;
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
        const host: ModuleHost<unknown> = {
            logger,
            // Read on every use, so a saved config file reaches a running module.
            settings: () => sectionOf(this.settings, definition),
            store: this.ctx.store(definition.id),
            ask: this.ctx.ask
        };
        try {
            const instance = await definition.create(host as ModuleHost<never>);
            if (instance.provider.id !== definition.id) throw new Error(`its provider's id is "${instance.provider.id}", not "${definition.id}"`);
            logger.info(`${definition.name} started.`);
            return { definition, instance };
        } catch (error) {
            logger.error({ error }, `${definition.name} couldn’t start: ${(error as Error).message}`);
            return null;
        }
    }

    private async stopOne(item: Running): Promise<void> {
        try {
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
