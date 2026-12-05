import z from 'zod';
import type { PluginDefinition } from '@jarvis/plugin';

import {
    AiSchema,
    SettingsSchema,
    checkAgainst,
    describeSettings,
    formatPath,
    resolveReferences,
    settingsValues,
    type Setting,
    type Settings,
    type SettingsData,
    type SettingsInput
} from '../config.ts';
import { EngineSettings, PluginSettings, SETTING_SECTIONS, SettingSections, type SettingSection } from '../db/collections.ts';
import type { Database, JsonObject, StoredSettings } from '../db/index.ts';
import { EngineEntrySchema } from '../types/engine.ts';
import { PLUGINS, pluginsSchema } from '../plugins/index.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { checkConfigValue, type ConfigIssue } from '../utility/config-editor.ts';
import type { SettingChange } from '../utility/settings-diff.ts';

/** A part of the settings a model listens to: a section, or the plugins. */
export type SettingsPart = keyof Settings;

/** Told the part's new value: at load, then after each change to it. */
export type SettingsListener<P extends SettingsPart> = (value: Settings[P]) => void | Promise<void>;

/** What the settings model receives. */
export interface SettingsContext {
    db: Database;
    logger: Logger;
    /** The environment the server runs as: `ai.stopOnExit`'s default depends on it. */
    mode: 'development' | 'production' | 'test';
    /** `safeMode` in the config file: every plugin off, and no MCP server. */
    safeMode?: boolean;
    /** Where `${NAME}` is read from. */
    env?: NodeJS.ProcessEnv;
    /** Its own plugins instead of the registry's (tests). */
    plugins?: readonly PluginDefinition[];
}

/** One setting a change by path makes (`SettingsModel.apply`): as written before and after, and what it is. */
export interface AppliedSetting {
    /** The path as given, tidied: `listen.pause`, `plugins.weather.home`, `ai.engines.llama.enabled`. */
    path: string;
    /** Where it is: a section (`listen`), a plugin (`plugins.weather`) or an engine (`ai.engines.llama`). */
    part: string;
    /** The path within its part (`pause`, `autoSleep.after`); empty when the part itself was set whole. */
    field: string;
    /** As written before and after; `undefined`: not written (its default). */
    before: unknown;
    after: unknown;
    /** What the schema says of it: its description, kind, default, limits. */
    setting: Setting;
}

/** What a JSON object is, for the settings' sections. */
function isObject(value: unknown): value is JsonObject {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The settings set in the app (docs/settings.md): the engines, the plugins, the voice, hands-free, notifications and the
 * rest, kept in the database (a record per section, per engine and per plugin) instead of the config file. Read once
 * the database is open, before the models start; each change is checked by the settings' schemas, written as one change
 * (with who made it, so it can be undone), and given at once to the models that listen to its part.
 *
 * Nothing here can stop a start: a section, an engine or a plugin that can't be read is logged, listed in `issues`, and
 * its defaults used (an engine is left out, a plugin is off).
 */
export class SettingsModel {
    private readonly db: Database;
    private readonly logger: Logger;
    private readonly mode: SettingsContext['mode'];
    private readonly safeMode: boolean;
    private readonly env: NodeJS.ProcessEnv;
    private readonly definitions: readonly PluginDefinition[];
    /** The settings' schema with these plugins. */
    private readonly schema: z.ZodType;
    private stored: StoredSettings = { sections: {}, engines: [], plugins: {} };
    private values: Settings;
    private problems: ConfigIssue[] = [];
    private readonly listeners = new Map<SettingsPart, SettingsListener<SettingsPart>[]>();
    /** One change at a time, so two close together both apply. */
    private queue: Promise<unknown> = Promise.resolve();
    /** The settings described from the schema, once. */
    private described: Setting[] | null = null;

    constructor(ctx: SettingsContext) {
        this.db = ctx.db;
        this.logger = ctx.logger;
        this.mode = ctx.mode;
        this.safeMode = ctx.safeMode ?? false;
        this.env = ctx.env ?? process.env;
        this.definitions = ctx.plugins ?? PLUGINS;
        this.schema = SettingsSchema.extend({ plugins: pluginsSchema(this.definitions).prefault({}) });
        this.values = this.compute(this.stored).values;
        // An undo, a redo or a version put back changes settings records this model didn't write (docs/undo.md, When an
        // undo changes what a model holds): read again, and each part that changed told, as for its own writes.
        this.db.change.follow([SettingSections.name, EngineSettings.name, PluginSettings.name], () => this.reload());
    }

    /** Reads the settings again from the database, and tells the listeners of the parts that changed. */
    public async reload(): Promise<void> {
        await this.serial(async () => {
            this.stored = await this.db.settings.findAll();
            await this.applyStored();
        });
    }

    /** Reads the settings from the database and tells every listener. */
    public async load(): Promise<void> {
        await this.serial(async () => {
            this.stored = await this.db.settings.findAll();
            const { values, issues } = this.compute(this.stored);
            this.values = values;
            this.problems = issues;
            for (const issue of issues) this.logger.warn({ ...issue }, 'A setting could not be read; its default is used.');
            if (this.safeMode) this.logger.warn('Safe mode (safeMode in the config file): every plugin and MCP server is off.');
            await this.notify(new Set(Object.keys(values) as SettingsPart[]));
        });
    }

    /** The settings now, every default applied. */
    public get current(): Settings {
        return this.values;
    }

    /** Whether the config file's `safeMode` is on. */
    public get safe(): boolean {
        return this.safeMode;
    }

    /** What couldn't be read, and what was used instead. */
    public get issues(): ConfigIssue[] {
        return this.problems.map((issue) => ({ ...issue }));
    }

    /** Calls `listener` with the part's value at load, and each time it changes. */
    public onChange<P extends SettingsPart>(part: P, listener: SettingsListener<P>): void {
        const list = this.listeners.get(part) ?? [];
        list.push(listener as SettingsListener<SettingsPart>);
        this.listeners.set(part, list);
    }

    /** The settings as written, as one JSON document in the shape of `SettingsSchema` (the System → Configuration view, an export). */
    public document(): SettingsInput {
        return structuredClone(documentOf(this.stored)) as SettingsInput;
    }

    /** Every setting of the document, from the schema, for the form. */
    public get settingsSchema(): z.ZodType {
        return this.schema;
    }

    /** Checks a document by the settings' rules, with no side effects. A `${NAME}` reference isn't resolved; an unknown key is a warning. */
    public check(document: unknown): ConfigIssue[] {
        if (!isObject(document)) return [{ path: '', message: 'The settings must be a JSON object: { ... }', level: 'error' }];
        return checkConfigValue(document, this.schema);
    }

    /**
     * Puts a document in place of every setting, in one change (System → Configuration's save, an import): checked first,
     * `422 api.settings.invalid` with its errors. Unknown keys are dropped. Returns the warnings.
     */
    public async replace(document: unknown): Promise<ConfigIssue[]> {
        const issues = this.check(document);
        const errors = issues.filter((issue) => issue.level === 'error');
        if (errors.length > 0) throw invalid('api.settings.invalid', errors[0]!, errors.length);
        const known = this.withoutUnknown(document as JsonObject, issues);
        await this.change(splitDocument(known), (next) => this.db.settings.replaceAll(next));
        this.logger.info('The settings were replaced (System → Configuration).');
        return issues.filter((issue) => issue.level === 'warning');
    }

    /** Every setting, described from the schema with these plugins (descriptions, kinds, defaults, `ownerOnly`, `setup`). */
    public describe(): Setting[] {
        this.described ??= describeSettings(this.schema);
        return this.described;
    }

    /**
     * What setting these paths would change, without writing (setting up by talking's ask, docs/setup-by-talking.md): each
     * setting as written before and after, and the errors the whole would have (only new ones). Throws `404
     * api.settings.pathNotFound` for a path that isn't a setting.
     */
    public preview(changes: readonly SettingChange[]): { applied: AppliedSetting[]; errors: ConfigIssue[] } {
        const { next, applied } = this.resolve(this.stored, changes);
        return { applied, errors: this.newErrors(next) };
    }

    /**
     * Sets settings by their paths, as written (`"1s"`, not 1000): `listen.pause`, `plugins.weather.home`,
     * `plugins.mail.enabled`, `ai.engines.llama.enabled`; `null` puts one back to its default. A path ending in an object
     * sets it whole; a list is set whole. All of them are **one change**, checked whole as any other (`422
     * api.settings.invalid`), then applied at once (a plugin turned on is started before this resolves). Throws `404
     * api.settings.pathNotFound`. Who may set what is the caller's business: this is the owner's power too.
     */
    public async apply(changes: readonly SettingChange[]): Promise<AppliedSetting[]> {
        let applied: AppliedSetting[] = [];
        await this.change(
            (current) => {
                const resolved = this.resolve(current, changes);
                applied = resolved.applied;
                return resolved.next;
            },
            (next) => this.db.settings.replaceAll(next)
        );
        this.logger.info({ paths: applied.map((item) => item.path) }, 'Settings were changed by path.');
        return applied;
    }

    /** The settings with these changes made, in turn, and what each made. */
    private resolve(current: StoredSettings, changes: readonly SettingChange[]): { next: StoredSettings; applied: AppliedSetting[] } {
        const next: StoredSettings = structuredClone(current);
        const applied: AppliedSetting[] = [];
        for (const change of changes) {
            const parts = change.path
                .split('.')
                .map((part) => part.trim())
                .filter(Boolean);
            const setting = this.settingAt(parts, next);
            const value = change.value === null ? undefined : (structuredClone(change.value) as unknown);
            const [top, second] = parts;
            let part: string;
            let rest: string[];
            let before: unknown;
            if (top === 'plugins') {
                const id = second!;
                part = `plugins.${id}`;
                rest = parts.slice(2);
                const { result, old } = setAt(next.plugins[id], rest, value);
                before = old;
                if (result === undefined || (isObject(result) && Object.keys(result).length === 0)) delete next.plugins[id];
                else if (isObject(result)) next.plugins[id] = result;
                else throw notFound(change.path);
            } else if (top === 'ai' && second === 'engines') {
                const id = parts[2];
                if (!id) throw notFound(change.path);
                part = `ai.engines.${id}`;
                rest = parts.slice(3);
                const index = next.engines.findIndex((entry) => entry.id === id);
                const { result, old } = setAt(index < 0 ? undefined : next.engines[index], rest, value);
                before = old;
                if (result === undefined) {
                    if (index >= 0) next.engines.splice(index, 1);
                } else if (!isObject(result)) throw notFound(change.path);
                else if (index < 0) next.engines.push({ ...result, id });
                else next.engines[index] = { ...result, id };
            } else {
                const key = top as SettingSection;
                part = key;
                rest = parts.slice(1);
                const { result, old } = setAt(next.sections[key], rest, value);
                before = old;
                if (result === undefined || (isObject(result) && Object.keys(result).length === 0)) delete next.sections[key];
                else if (isObject(result)) next.sections[key] = result;
                else throw notFound(change.path);
            }
            applied.push({ path: parts.join('.'), part, field: rest.join('.'), before, after: value, setting });
        }
        return { next, applied };
    }

    /**
     * The setting a path names, from the schema: a section's key, a plugin's (`plugins.<id>…`), an engine's by its id
     * (`ai.engines.<id>…`, an engine there already unless it is set whole); a list or a JSON value ends a path.
     */
    private settingAt(parts: readonly string[], stored: StoredSettings): Setting {
        const path = parts.join('.');
        if (parts.length === 0 || (parts[0] === 'plugins' && parts.length < 2)) throw notFound(path);
        let fields = this.describe();
        let setting: Setting | undefined;
        for (let index = 0; index < parts.length; index++) {
            const key = parts[index]!;
            if (setting && setting.kind === 'list' && setting.path.join('.') === 'ai.engines') {
                // An engine by its id: the fields of one, for the rest of the path.
                if (!stored.engines.some((entry) => entry.id === key) && index < parts.length - 1) throw notFound(path);
                setting = { key, path: [...setting.path, key], kind: 'section', description: `The engine ${key}.`, fields: setting.fields ?? [] };
                fields = setting.fields!;
                continue;
            }
            if (setting && setting.kind !== 'section') throw notFound(path);
            setting = fields.find((field) => field.key === key);
            if (!setting) throw notFound(path);
            fields = setting.fields ?? [];
        }
        return setting!;
    }

    /** The errors these settings would have that the stored ones haven't. An unknown key too: the whole section would be read without it. */
    private newErrors(next: StoredSettings): ConfigIssue[] {
        const before = new Set(this.check(documentOf(this.stored)).map((issue) => `${issue.level} ${issue.path} ${issue.message}`));
        return this.check(documentOf(next)).filter((issue) => !before.has(`${issue.level} ${issue.path} ${issue.message}`));
    }

    /** A section as written; `undefined` when it isn't set (its defaults). The engines aren't in `ai`'s: see `engines()`. */
    public section(key: SettingSection): JsonObject | undefined {
        const value = this.stored.sections[key];
        return value ? structuredClone(value) : undefined;
    }

    /**
     * Sets a section as written (`null`: its defaults). Checked first: `422 invalidKey` with the first error. `write`, for
     * a caller whose change holds more than the section (the to-do stages and the to-dos they held: one change), writes
     * it in place of the settings' own query.
     */
    public async setSection(key: SettingSection, value: JsonObject | null, invalidKey = 'api.settings.invalid', write?: (section: JsonObject | null) => Promise<void>): Promise<void> {
        await this.change(
            (current) => ({ ...current, sections: withEntry(current.sections, key, value) }),
            (next) => (write ? write(next.sections[key] ?? null) : this.db.settings.setSection(key, next.sections[key] ?? null)),
            invalidKey
        );
    }

    /** The engines as written, in their order. */
    public engines(): JsonObject[] {
        return structuredClone(this.stored.engines);
    }

    /** Sets an engine by its id (a new one goes last); `null` removes it. Checked with the others first: `422 invalidKey`. */
    public async setEngine(id: string, entry: JsonObject | null, invalidKey = 'api.settings.invalid'): Promise<void> {
        await this.change(
            (current) => {
                const engines = current.engines.filter((item) => item.id !== id || entry !== null).map((item) => (item.id === id ? { ...entry!, id } : item));
                if (entry !== null && !current.engines.some((item) => item.id === id)) engines.push({ ...entry, id });
                return { ...current, engines };
            },
            () => this.db.settings.setEngine(id, entry),
            invalidKey
        );
    }

    /** A plugin's settings as written; `undefined` when none. */
    public plugin(id: string): JsonObject | undefined {
        const value = this.stored.plugins[id];
        return value ? structuredClone(value) : undefined;
    }

    /** Sets a plugin's settings (`null`: its defaults). Checked first: `422 invalidKey`. */
    public async setPlugin(id: string, value: JsonObject | null, invalidKey = 'api.settings.invalid'): Promise<void> {
        await this.change(
            (current) => ({ ...current, plugins: withEntry(current.plugins, id, value) as Record<string, JsonObject> }),
            (next) => this.db.settings.setPlugin(id, next.plugins[id] ?? null),
            invalidKey
        );
    }

    /**
     * One change: the settings as they would be, checked whole (only new errors refuse it: one already there, read
     * with its defaults, doesn't block an unrelated change), written, then given to the listeners of the parts that
     * changed.
     */
    private change(next: StoredSettings | ((current: StoredSettings) => StoredSettings), write: (next: StoredSettings) => Promise<void>, invalidKey = 'api.settings.invalid'): Promise<void> {
        return this.serial(async () => {
            const after = typeof next === 'function' ? next(this.stored) : next;
            const errors = this.newErrors(after);
            if (errors.length > 0) throw invalid(invalidKey, errors[0]!, errors.length);
            await write(after);
            this.stored = await this.db.settings.findAll();
            await this.applyStored();
        });
    }

    /** The values from what is stored now, and the listeners of the parts that changed told. */
    private async applyStored(): Promise<void> {
        const { values, issues } = this.compute(this.stored);
        const changed = new Set((Object.keys(values) as SettingsPart[]).filter((part) => JSON.stringify(values[part]) !== JSON.stringify(this.values[part])));
        this.values = values;
        this.problems = issues;
        await this.notify(changed);
    }

    /** Tells the listeners of these parts, in turn. A listener that fails is logged; the others are still told. */
    private async notify(parts: ReadonlySet<SettingsPart>): Promise<void> {
        for (const part of parts) {
            for (const listener of this.listeners.get(part) ?? []) {
                try {
                    await listener(this.values[part]);
                } catch (error) {
                    this.logger.warn({ part, err: error }, 'A change to the settings could not be applied.');
                }
            }
        }
    }

    private serial<T>(work: () => Promise<T>): Promise<T> {
        const run = this.queue.then(work, work);
        this.queue = run.catch(() => undefined);
        return run;
    }

    /** The document without the keys `check` found unknown. */
    private withoutUnknown(document: JsonObject, issues: ConfigIssue[]): JsonObject {
        const copy = structuredClone(document);
        for (const issue of issues) {
            if (issue.level !== 'warning') continue;
            const parts = issue.path.split('.');
            let target: unknown = copy;
            for (const part of parts.slice(0, -1)) target = isObject(target) ? target[part] : undefined;
            if (isObject(target)) delete target[parts[parts.length - 1]!];
        }
        return copy;
    }

    /**
     * The settings as the models use them, from what is stored, and what couldn't be read. Each section is checked on its
     * own, so one bad section, engine or plugin doesn't take the others with it.
     */
    private compute(stored: StoredSettings): { values: Settings; issues: ConfigIssue[] } {
        const issues: ConfigIssue[] = [];
        const shape = (SettingsSchema as unknown as z.ZodObject).shape as Record<string, z.ZodType>;
        /** A value checked by its schema, with `${NAME}` resolved; null when it can't be (its issues listed). */
        const read = <T>(schema: z.ZodType<T>, value: unknown, where: string): T | null => {
            const { value: resolved, missing } = resolveReferences(value, this.env);
            if (missing.length > 0) {
                for (const item of missing) issues.push({ path: where === '' ? item : `${where}.${item}`, message: 'Refers to an environment variable that is not set', level: 'error' });
                return null;
            }
            const at = (path: readonly PropertyKey[]) => (path.length ? `${where}.${formatPath(path)}` : where);
            // An unknown key is left out, with a warning, as the config file's are.
            if (isObject(resolved)) {
                const checked = checkAgainst(schema, resolved);
                for (const path of checked.unknown) issues.push({ path: at(path), message: 'Not a setting: ignored', level: 'warning' });
                if (checked.issues.length === 0) return checked.data as T;
                for (const issue of checked.issues) issues.push({ path: at(issue.path), message: issue.message, level: 'error' });
                return null;
            }
            const parsed = schema.safeParse(resolved);
            if (parsed.success) return parsed.data;
            for (const issue of parsed.error.issues) issues.push({ path: at(issue.path), message: issue.message, level: 'error' });
            return null;
        };

        const data: Record<string, unknown> = {};
        for (const key of SETTING_SECTIONS) {
            if (key === 'ai') continue;
            const schema = shape[key]!;
            data[key] = read(schema, stored.sections[key] ?? {}, key) ?? schema.parse(undefined);
        }

        // The engines one by one: one that can't be read is left out.
        const engines = stored.engines.filter((entry, index) => read(EngineEntrySchema, entry, `ai.engines[${index}]`) !== null);
        data.ai = read(AiSchema, { ...(stored.sections.ai ?? {}), engines }, 'ai') ?? read(AiSchema, { engines }, 'ai') ?? AiSchema.parse({});

        // The plugins one by one: one whose settings can't be read is off.
        const plugins = pluginsSchema(this.definitions);
        const pluginShape = plugins.shape as Record<string, z.ZodType>;
        const pluginData: Record<string, Record<string, unknown>> = {};
        for (const [id, schema] of Object.entries(pluginShape)) {
            const value = stored.plugins[id];
            const parsed = (read(schema, value ?? {}, `plugins.${id}`) ?? schema.safeParse({ enabled: false }).data ?? null) as Record<string, unknown> | null;
            if (parsed) pluginData[id] = this.safeMode ? { ...parsed, enabled: false } : parsed;
        }
        for (const id of Object.keys(stored.plugins)) {
            if (!(id in pluginShape)) issues.push({ path: `plugins.${id}`, message: 'No such plugin: ignored', level: 'warning' });
        }
        data.plugins = pluginData;
        if (this.safeMode) data.tools = { ...(data.tools as object), mcp: [] };
        return { values: settingsValues(data as SettingsData, this.mode), issues };
    }
}

/** The stored settings as one document: the engines in `ai.engines`. */
function documentOf(stored: StoredSettings): JsonObject {
    const document: JsonObject = {};
    for (const key of SETTING_SECTIONS) {
        if (key === 'ai') {
            if (stored.sections.ai || stored.engines.length > 0) document.ai = { ...(stored.sections.ai ?? {}), ...(stored.engines.length > 0 ? { engines: stored.engines } : {}) };
        } else if (stored.sections[key]) document[key] = stored.sections[key];
    }
    if (Object.keys(stored.plugins).length > 0) document.plugins = stored.plugins;
    return document;
}

/** A document as records: the engines apart from `ai`, the plugins apart from the sections. */
function splitDocument(document: JsonObject): StoredSettings {
    const stored: StoredSettings = { sections: {}, engines: [], plugins: {} };
    for (const key of SETTING_SECTIONS) {
        const value = document[key];
        if (!isObject(value)) continue;
        if (key === 'ai') {
            const { engines, ...rest } = value;
            stored.engines = Array.isArray(engines) ? engines.filter(isObject) : [];
            if (Object.keys(rest).length > 0) stored.sections.ai = rest;
        } else if (Object.keys(value).length > 0) stored.sections[key] = value;
    }
    if (isObject(document.plugins)) for (const [id, value] of Object.entries(document.plugins)) if (isObject(value) && Object.keys(value).length > 0) stored.plugins[id] = value;
    return stored;
}

/** A record with one entry set, or removed when `value` is null. */
function withEntry<K extends string>(record: Partial<Record<K, JsonObject>>, key: K, value: JsonObject | null): Partial<Record<K, JsonObject>> {
    const next = { ...record };
    if (value === null) delete next[key];
    else next[key] = value;
    return next;
}

/**
 * A value with the one at `path` set (`undefined`: removed), copied; and what was there. An empty path sets it whole. A
 * step through something that isn't an object makes one.
 */
function setAt(target: JsonObject | undefined, path: readonly string[], value: unknown): { result: unknown; old: unknown } {
    if (path.length === 0) return { result: value, old: target === undefined ? undefined : structuredClone(target) };
    const root: JsonObject = isObject(target) ? structuredClone(target) : {};
    let node: JsonObject = root;
    for (const key of path.slice(0, -1)) {
        if (!isObject(node[key])) node[key] = {};
        node = node[key] as JsonObject;
    }
    const last = path.at(-1)!;
    const old = node[last] === undefined ? undefined : structuredClone(node[last]);
    if (value === undefined) delete node[last];
    else node[last] = value as JsonObject[string];
    return { result: root, old };
}

/** `404 api.settings.pathNotFound`: no such setting. */
function notFound(path: string): AppError {
    return new AppError(StatusCode.NotFound, 'api.settings.pathNotFound', { params: { path } });
}

/** `422`, saying what is wrong first. */
function invalid(key: string, first: ConfigIssue, count: number): AppError {
    return new AppError(StatusCode.UnprocessableEntity, key, { params: { count, reason: first.path ? `${first.path}: ${first.message}` : first.message } });
}
