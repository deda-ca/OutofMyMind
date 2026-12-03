import type z from 'zod';

import type { ToolNotice } from './types.ts';
import type { ToolProvider } from './tool.ts';
import type { AccountScope, ModuleAccounts, SignInWindow } from './account.ts';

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

/**
 * A WebSocket from a Jarvis screen (signed in) to a module: `/api/v1/module/<id>/socket` (docs/modules.md, Its socket).
 * Text messages are JSON the module defines; binary ones are its own (the browser's frames).
 */
export interface ModuleSocket {
    send(data: string | Uint8Array): void;
    close(): void;
    onMessage(listener: (data: string | Uint8Array, binary: boolean) => void): void;
    onClose(listener: () => void): void;
    /** Bytes queued and not yet sent: a slow screen is sent less (the browser skips frames). */
    readonly buffered: number;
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
    /**
     * The model for work no reply is waiting on (Mail's triage of new mail): the one a scheduled task with no agent uses,
     * the default agent's model, else the default model (docs/schedules.md). Null when none is set up. Asked each time:
     * the owner may change it.
     */
    model(): Promise<string | null>;
    /** Its own folder in the data folder, `<dataDir>/<id>/`, made before `create`. Backed up, but for `backupExclude`. */
    dataDir: string;
    /** Sends the owner a notification (the Jarvis screens, and Telegram when set up), as `notify__send` does. */
    notify(text: string, title?: string): Promise<void>;
    /** Its state changed (a download's progress, the browser opened): the Tools screen showing it loads it again. */
    changed(): void;
    /** Tells the open Jarvis screens something (`handoff`: the browser panel opens), as a `module` event. */
    publish(name: string, data?: Record<string, unknown>): void;
    /** The connected accounts (docs/accounts.md): one by id, and an access token for a scope. */
    accounts: ModuleAccounts;
}

/** A module running: its tools (a provider), and how to stop it. */
export interface ModuleInstance {
    provider: ToolProvider;
    stop?(): Promise<void>;
    /** Its settings changed (the config file was saved): `settings()` gives the new ones now (Mail watches the accounts added). */
    reload?(): void | Promise<void>;
    /** Called before each backup of the data folder, to write what should be in it (the browser's sign-ins). */
    beforeBackup?(): Promise<void>;
    /** Takes a screen's socket (the browser's panel). Without it, the module has none: a socket to it is refused. */
    socket?(socket: ModuleSocket): void;
    /**
     * Opens a page for the owner to sign in on (the Browser's Sign in window, docs/accounts.md): Google's consent page,
     * when an account is connected. Null when it can't (no screen); the host then gives the address to the screen.
     */
    signInPage?(url: string): Promise<SignInWindow | null>;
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
    /** What in its data folder is left out of the backups (relative paths; a folder leaves out what is in it). */
    backupExclude?: readonly string[];
    /** The account scopes it asks for (`['mail']`): Connect on System → Accounts asks for those of the modules that are on. */
    need?: readonly AccountScope[];
    create(host: ModuleHost<z.infer<Schema>>): Promise<ModuleInstance> | ModuleInstance;
}

/** Defines a module (docs/modules.md): what `modules/<id>/index.ts` exports as its default. */
export function defineModule<Schema extends z.ZodObject>(definition: ModuleDefinition<Schema>): ModuleDefinition<Schema> {
    return definition;
}

/** Notices a provider shows on the Tools screen (re-exported so a module needs only this package). */
export type { ToolNotice };
