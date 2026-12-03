import type z from 'zod';

import type { ToolNotice } from './types.ts';
import type { ToolProvider } from './tool.ts';

// What a module is, and what Jarvis gives it (docs/modules.md). A module imports this package and nothing of the server:
// everything it needs comes through `ModuleHost`. The host is built only from what modules use; add to it when one needs
// more, not before.

/** The log a module writes to: a child of Jarvis's, with the module's name on every record. */
export interface ModuleLogger {
    trace(msg?: string | object, ...args: unknown[]): void;
    debug(msg?: string | object, ...args: unknown[]): void;
    info(msg?: string | object, ...args: unknown[]): void;
    warn(msg?: string | object, ...args: unknown[]): void;
    error(msg?: string | object, ...args: unknown[]): void;
    child(bindings: Record<string, unknown>): ModuleLogger;
}

/**
 * A module's own data, kept by Jarvis in its database: values by key, JSON. `get` returns a copy, or undefined when the
 * key was never set; `set` writes nothing when the value is the same. The module checks what it reads (a schema).
 */
export interface ModuleStore {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
}

/** What Jarvis gives a module when it starts it. */
export interface ModuleHost<Settings> {
    logger: ModuleLogger;
    /** Its section of the config file, checked by its schema, as the file says now (read again when the file is saved). */
    settings(): Settings;
    store: ModuleStore;
    /**
     * Asks a model (`<engine>/<model>`) once, without tools, and returns its answer's text. Tools get the model replying
     * in `ToolContext.model`.
     */
    ask(model: string, system: string, user: string, signal: AbortSignal): Promise<string>;
}

/** A module running: its tools (a provider), and how to stop it. */
export interface ModuleInstance {
    provider: ToolProvider;
    stop?(): Promise<void>;
}

/** A module, as Jarvis knows it before starting it. Keep this light: `create` imports the rest when the module is on. */
export interface ModuleDefinition<Schema extends z.ZodObject = z.ZodObject> {
    /** A slug: its config section (`modules.<id>`), its tools' names (`<id>__…`), its text (`module.<id>.…`). */
    id: string;
    name: string;
    icon: string;
    /** For the config file and the Tools screen. */
    description: string;
    /** Whether it is on when the config file doesn't say. */
    enabledByDefault: boolean;
    /** Its settings, without `enabled` (the host adds it). Every field needs a default, so an empty section is valid. */
    settings: Schema;
    create(host: ModuleHost<z.infer<Schema>>): Promise<ModuleInstance> | ModuleInstance;
}

/** Defines a module (docs/modules.md): what `modules/<id>/index.ts` exports as its default. */
export function defineModule<Schema extends z.ZodObject>(definition: ModuleDefinition<Schema>): ModuleDefinition<Schema> {
    return definition;
}

/** Notices a provider shows on the Tools screen (re-exported so a module needs only this package). */
export type { ToolNotice };
