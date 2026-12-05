import type z from 'zod';

import type { ToolNotice } from './types.ts';
import type { ToolProvider } from './tool.ts';
import type { NotificationChannel } from './notification.ts';
import type { Messenger } from './messenger.ts';
import type { EngineKindDefinition } from './engine.ts';
import type { PluginAccountHooks, PluginSecretDefinition, PluginSecrets, PluginVault, PluginVaultAccess, SignInWindow } from './vault.ts';

// What a plugin is, and what Jarvis gives it (docs/plugins.md). A plugin imports this package and nothing of the server:
// everything it needs comes through `PluginHost`. The host is built only from what plugins use; add to it when one needs
// more, not before.

/** The log a plugin writes to: a child of Jarvis's, with the plugin's name on every record. */
export interface PluginLogger {
    trace(msg?: string | object, ...args: unknown[]): void;
    debug(msg?: string | object, ...args: unknown[]): void;
    info(msg?: string | object, ...args: unknown[]): void;
    warn(msg?: string | object, ...args: unknown[]): void;
    error(msg?: string | object, ...args: unknown[]): void;
    child(bindings: Record<string, unknown>): PluginLogger;
}

/**
 * A plugin's own data, kept by Jarvis in its database: values by key, JSON. `get` returns a copy, or undefined when the
 * key was never set; `set` writes nothing when the value is the same. The plugin checks what it reads (a schema).
 */
export interface PluginStore {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
}

/**
 * A WebSocket from a Jarvis screen (signed in) to a plugin: `/api/v1/plugin/<id>/socket` (docs/plugins.md, Its socket).
 * Text messages are JSON the plugin defines; binary ones are its own (the browser's frames).
 */
export interface PluginSocket {
    send(data: string | Uint8Array): void;
    close(): void;
    onMessage(listener: (data: string | Uint8Array, binary: boolean) => void): void;
    onClose(listener: () => void): void;
    /** Bytes queued and not yet sent: a slow screen is sent less (the browser skips frames). */
    readonly buffered: number;
}

/**
 * What the host tells the plugins (docs/plugins.md, Events). The Vault's for now: unlocked, locked, and an account added,
 * changed or deleted. Named `<area>.<what>`, so more can join it as Jarvis's event bus.
 */
export type HostEventName = 'vault.unlocked' | 'vault.locked' | 'vault.changed';

/** A plugin's subscriptions to the host's events: ended by what `on` returns, or when the plugin stops. */
export interface PluginEvents {
    on(name: HostEventName, listener: () => void): () => void;
}

/** What Jarvis gives a plugin when it starts it. */
export interface PluginHost<Settings> {
    logger: PluginLogger;
    /** Its section of the config file, checked by its schema, as the file says now (read again when the file is saved). */
    settings(): Settings;
    /**
     * Changes some of its settings, set on its card (Telegram's voice replies): its settings record, by the owner, applied
     * at once (`reload` is called). Throws an `Error` in words when they would be invalid. Absent where settings can't be
     * saved (a test's host).
     */
    saveSettings?(change: Partial<Settings>): Promise<void>;
    store: PluginStore;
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
    /** Its own folder in the data folder, `<dataDir>/system/plugins/<id>/data/`, made before `create`. Backed up, but for `backupExclude`. */
    dataDir: string;
    /** Sends the owner a notification (the Jarvis screens, the phones, and the plugins' channels), as `notify__send` does. */
    notify(text: string, title?: string): Promise<void>;
    /** Its state changed (a download's progress, the browser opened): the Tools screen showing it loads it again. */
    changed(): void;
    /** Tells the open Jarvis screens something (`handoff`: the browser panel opens), as a `plugin` event. */
    publish(name: string, data?: Record<string, unknown>): void;
    /** The Vault (docs/vault.md): the accounts of the uses it declares (`vault`), and their secrets only for their own servers. */
    vault: PluginVault;
    /** Its own secrets in the Vault, the ones it declares (`secrets`): read each time, as the owner may change them. */
    secrets: PluginSecrets;
    /**
     * The host's events: `vault.unlocked`, `vault.locked`, `vault.changed` (the Vault's only for a plugin that declares
     * `vault` or `secrets`). A secret typed on the Tools screen is a `vault.changed`.
     */
    events: PluginEvents;
}

/** A plugin running: its tools (a provider), and how to stop it. */
export interface PluginInstance {
    provider: ToolProvider;
    /**
     * Its ways to reach the owner (Telegram): added to the notifications' channels while it runs, sent on with the
     * others, and taken away when it stops. Started and stopped by the notifications, not by the plugin.
     */
    channels?: NotificationChannel[];
    /**
     * Its messaging apps the owner talks to Jarvis through (Telegram, docs/messengers.md): added to the messengers while it
     * runs, and taken away when it stops. Started and stopped by the core, which answers what they hand over.
     */
    messengers?: Messenger[];
    stop?(): Promise<void>;
    /** Its settings changed (the config file was saved): `settings()` gives the new ones now (Mail watches the accounts added). */
    reload?(): void | Promise<void>;
    /** Called before each backup of the data folder, to write what should be in it (the browser's sign-ins). */
    beforeBackup?(): Promise<void>;
    /** Takes a screen's socket (the browser's panel). Without it, the plugin has none: a socket to it is refused. */
    socket?(socket: PluginSocket): void;
    /**
     * Opens a page for the owner to sign in on (the Browser's Sign in window): Google's consent page, when an account
     * signs in with Google (docs/vault.md). Null when it can't (no screen); the host then gives the address to the screen.
     */
    signInPage?(url: string): Promise<SignInWindow | null>;
    /** For the Vault's accounts (docs/vault.md): trying one for this plugin, and its choices for each. */
    accounts?: PluginAccountHooks;
}

/** One of a plugin's settings on its card: a text box, or a choice for an enum. Checked by its schema when saved. */
export interface PluginCardSetting {
    /** The setting: a top-level key of the plugin's `settings`. */
    key: string;
    /** An i18n key for its label: `plugin.weather.home`. */
    label: string;
    /** An i18n key for the line under it. */
    hint?: string;
}

/** A plugin, as Jarvis knows it before starting it. Keep this light: `create` imports the rest when the plugin is on. */
export interface PluginDefinition<Schema extends z.ZodObject = z.ZodObject> {
    /** A slug: its config section (`plugins.<id>`), its tools' names (`<id>__…`), its text (`plugin.<id>.…`). */
    id: string;
    name: string;
    icon: string;
    /** For the config file and the Tools screen. */
    description: string;
    /**
     * How it is set up, for the model (docs/setup-by-talking.md, Setup notes): what to ask, in what order, and how to see it
     * works. English, a few lines; optional, when its settings' descriptions say enough.
     */
    setup?: string;
    /** Whether it is on when the config file doesn't say. */
    enabledByDefault: boolean;
    /** Its settings, without `enabled` (the host adds it). Every field needs a default, so an empty section is valid. */
    settings: Schema;
    /** What in its data folder is left out of the backups (relative paths; a folder leaves out what is in it). */
    backupExclude?: readonly string[];
    /** What of the Vault it uses (docs/vault.md): its uses and Google scopes. Without it, `host.vault` refuses everything. */
    vault?: PluginVaultAccess;
    /** Its own secrets (Telegram's bot token), kept in the Vault, typed on its card on the Tools screen: `host.secrets`. */
    secrets?: readonly PluginSecretDefinition[];
    /** Its settings shown on its card on the Tools screen, to set there (Weather's home): each a top-level key of `settings`. */
    card?: readonly PluginCardSetting[];
    /**
     * An engine kind it brings (docs/engine-plugins.md): engines of this `kind` on AI → Engines. They are used only while
     * the plugin is on; turned off, they are kept but held back, as an engine turned off is.
     */
    engine?: EngineKindDefinition;
    create(host: PluginHost<z.infer<Schema>>): Promise<PluginInstance> | PluginInstance;
}

/** Defines a plugin (docs/plugins.md): what `plugins/<id>/index.ts` exports as its default. */
export function definePlugin<Schema extends z.ZodObject>(definition: PluginDefinition<Schema>): PluginDefinition<Schema> {
    return definition;
}

/** Notices a provider shows on the Tools screen (re-exported so a plugin needs only this package). */
export type { ToolNotice };
