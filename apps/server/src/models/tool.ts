import { formatPath, readConfigFile } from '../config.ts';
import type { Database } from '../db/index.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { modulesSchema, type ModuleState, type Modules, type ModulesSettings } from '../modules/index.ts';
import { setModuleEnabled } from '../utility/module-settings.ts';
import {
    McpProvider,
    ScreenProvider,
    Toolset,
    type NotifyBackend,
    type ScheduleBackend,
    type TodoBackend,
    type SkillBackend,
    type MemoryBackend,
    type PeopleBackend,
    type TranscriptBackend,
    type AttachmentBackend,
    type ScreenBackend,
    type ScriptBackend,
    builtInProviders,
    findPlugins,
    toolName,
    type ToolProvider,
    type Tool,
    type FoundPlugin
} from '../tools/index.ts';
import {
    ToolsSchema,
    type Id,
    type McpEntry,
    type Skill,
    MEMORY_PROVIDER_ID,
    PEOPLE_PROVIDER_ID,
    TRANSCRIPT_PROVIDER_ID,
    SCREEN_PROVIDER_ID,
    type ToolEffects,
    type ToolIssue,
    type ToolListView,
    type ToolNature,
    type ToolProviderView,
    type ToolState,
    type ToolUpdate
} from '../types/index.ts';
import { SCREEN_ACT_TOOL, type ScreenAction } from '@jarvis/shared';

/** The config file as a module's switch writes it: through the Configuration page's own save (checked, a copy kept first). */
export interface ToolSettingsFile {
    /** The file's text now, and its version. */
    read(): { text: string; version: string };
    /** Saves the text (`api.config.invalid`, `api.config.changed`). */
    save(text: string, version: string): unknown;
}

/** What the tool model receives. */
export interface ToolContext {
    logger: Logger;
    db: Database;
    /** The Workspace tools' folder. */
    workspaceDir: string;
    /** Applied to every tool result: the Vault's secrets replaced by their names (docs/vault.md). */
    filter?: (text: string) => string;
    /** The files given in conversations, for `workspace__save_attachment`: a getter, as they are made after the tools. */
    attachments?: () => AttachmentBackend;
    /** A file in the workspace was changed by the Workspace tools, by its path there (docs/workspace.md). */
    onFileChange?: (path: string) => void;
    /** The plugins folder: a plugin per folder (docs/tools.md, The plugins folder). */
    pluginsDir: string;
    /** The plugins in the config file, as it said at start. */
    mcp: readonly McpEntry[];
    /** The config file, read again on Reload and when the config editor saves it; null when the configuration was built in code. */
    file: string | null;
    /** Where `${NAME}` in the config file and in `plugin.json`, and the plugins' base environment, come from. */
    env?: NodeJS.ProcessEnv;
    /** The skills, by id: an agent's are put in its toolset (docs/skills.md). */
    skills: () => Promise<Skill[]>;
    /** The notifications, for the Notify tools (docs/notifications.md). */
    notify?: NotifyBackend;
    /** The schedules, for the Schedule tools (docs/schedules.md): a getter, as they are made after the tools. */
    schedule?: () => ScheduleBackend;
    /** The to-do lists, for the To-do tools (docs/todos.md): a getter, like the schedules. */
    todo?: () => TodoBackend;
    /** The skills, for the Skills tools: a getter, as the skill model needs the tool names. */
    skill?: () => SkillBackend;
    /** The memories, for the Memory tools: a getter too. */
    memory?: () => MemoryBackend;
    /** The people known by voice, for the People tools (docs/hands-free.md): a getter too. */
    people?: () => PeopleBackend;
    /** The transcripts, for the Transcript tools (docs/scribe.md): a getter too. */
    transcript?: () => TranscriptBackend;
    /** The to-do lists, the conversations and the modules on, for the Screen tool (docs/bubble.md, Step 3): a getter too. */
    screen?: () => ScreenBackend;
    /** Scripts and commands, for the Scripts tools (docs/scripts.md): a getter too; and how long a conversation waits for a run. */
    script?: () => ScriptBackend;
    scriptWait?: number;
    /** The modules (docs/modules.md): started and stopped with the tools, given their sections again when the config file is saved. */
    modules?: Modules;
    /** The config file, for a module's switch on the Tools screen. Absent: it answers `api.config.noFile`. */
    settingsFile?: ToolSettingsFile;
    /** Providers of its own instead of the built-in ones (tests). */
    builtIn?: ToolProvider[];
}

/** An agent, as far as its toolset goes. */
export interface ToolsetAgent {
    _id?: Id;
    tools?: readonly string[];
    skills?: readonly Id[];
}

/**
 * Tools (docs/tools.md): the built-in providers and the plugins (the plugins folder, and `tools.mcp` in the config file),
 * what was changed about each tool, the effects' switches, and the tools a reply may call. Plugins start with Jarvis
 * (without holding up its start) and stop with it.
 */
export class ToolModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly file: string | null;
    private readonly env: NodeJS.ProcessEnv;
    private readonly workspaceDir: string;
    private readonly filter: ((text: string) => string) | undefined;
    private readonly pluginsDir: string;
    private readonly skills: () => Promise<Skill[]>;
    private readonly builtIn: ToolProvider[];
    /** The config file's plugins as it says now. */
    private mcpEntries: readonly McpEntry[];
    private readonly modules: Modules | null;
    private readonly settingsFile: ToolSettingsFile | null;
    private plugins: McpProvider[] = [];
    private configIssues: ToolIssue[] = [];
    private folderIssues: ToolIssue[] = [];
    /** The plugins being started, from `start()` or a reload. */
    private launching: Promise<void> = Promise.resolve();

    constructor(ctx: ToolContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.file = ctx.file;
        this.env = ctx.env ?? process.env;
        this.workspaceDir = ctx.workspaceDir;
        this.filter = ctx.filter;
        this.pluginsDir = ctx.pluginsDir;
        this.skills = ctx.skills;
        this.modules = ctx.modules ?? null;
        this.settingsFile = ctx.settingsFile ?? null;
        this.builtIn =
            ctx.builtIn ??
            builtInProviders({
                workspaceDir: ctx.workspaceDir,
                ...(ctx.attachments ? { attachments: ctx.attachments } : {}),
                ...(ctx.onFileChange ? { onFileChange: ctx.onFileChange } : {}),
                ...(ctx.notify ? { notify: ctx.notify } : {}),
                ...(ctx.schedule ? { schedule: ctx.schedule } : {}),
                ...(ctx.todo ? { todo: ctx.todo } : {}),
                ...(ctx.skill ? { skill: ctx.skill } : {}),
                ...(ctx.memory ? { memory: ctx.memory } : {}),
                ...(ctx.people ? { people: ctx.people } : {}),
                ...(ctx.transcript ? { transcript: ctx.transcript } : {}),
                ...(ctx.screen ? { screen: ctx.screen } : {}),
                ...(ctx.script ? { script: ctx.script } : {}),
                ...(ctx.scriptWait ? { scriptWait: ctx.scriptWait } : {})
            });
        this.mcpEntries = ctx.mcp;
    }

    /** Finds the plugins and starts them, without waiting for them: a slow one doesn't hold up Jarvis. `ready()` waits. */
    public start(): void {
        this.launching = (async () => {
            await Promise.all([this.modules?.start(), this.apply(this.mcpEntries)]);
        })();
        this.logger.debug({ builtIn: this.builtIn.length }, 'Tool model started.');
    }

    /** Resolves once the plugins being started have started or failed. */
    public ready(): Promise<void> {
        return this.launching;
    }

    public async stop(): Promise<void> {
        await Promise.all([...this.plugins.map((plugin) => plugin.stop()), this.modules?.stop()]);
    }

    /**
     * Every provider with its tools, as they are now: the built-in ones, every module (on or off: one that is off has no
     * tools), and the plugins; the effects' switches; and the problems with the plugins.
     */
    public async list(): Promise<ToolListView> {
        const states = await this.states();
        const off = new Set(await this.db.assistant.toolProvider.findOff());
        const running = new Map((this.modules?.providers() ?? []).map((provider) => [provider.id, provider]));
        const views = [
            ...this.builtIn.map((provider) => this.view(provider, states, !off.has(provider.id))),
            // A module's switch is the module on or off: a running one is on.
            ...(this.modules?.list() ?? []).map((module) => {
                const provider = running.get(module.definition.id);
                return provider ? this.view(provider, states, true) : Promise.resolve(moduleView(module));
            }),
            ...this.plugins.map((provider) => this.view(provider, states, !off.has(provider.id)))
        ];
        return {
            providers: await Promise.all(views),
            effects: await this.db.assistant.toolEffects.get(),
            issues: this.issues()
        };
    }

    /**
     * Changes a tool: on or off, and a plugin tool's effect or external (`null`: back to what it declares). Throws
     * `api.tool.notFound`, and `api.tool.builtInEffect` for a built-in tool's effect.
     */
    public async update(name: string, change: ToolUpdate): Promise<void> {
        const found = this.find(name);
        if (!found) throw new AppError(StatusCode.NotFound, 'api.tool.notFound', { params: { name } });
        if (found.provider.source !== 'plugin' && (change.effect !== undefined || change.external !== undefined)) throw new AppError(StatusCode.BadRequest, 'api.tool.builtInEffect');
        if (change.ask === 'never' && found.tool.alwaysAsks) throw new AppError(StatusCode.BadRequest, 'api.tool.alwaysAsks');
        if (change.ask === 'never' && found.tool.asksByRule) throw new AppError(StatusCode.BadRequest, 'api.tool.asksByRule');
        const state: ToolState = { ...((await this.states()).get(name) ?? { name }) };
        if (change.enabled !== undefined) state.enabled = change.enabled;
        if (change.effect === null) delete state.effect;
        else if (change.effect !== undefined) state.effect = change.effect;
        if (change.external === null) delete state.external;
        else if (change.external !== undefined) state.external = change.external;
        if (change.ask === null) delete state.ask;
        else if (change.ask !== undefined) state.ask = change.ask;
        await this.db.assistant.toolState.set(state);
        this.logger.info({ tool: name, ...change }, 'Tool changed.');
    }

    /**
     * Turns a whole provider on or off; its tools keep their own switches. Throws `api.tool.providerNotFound`, and
     * `api.tool.moduleProvider` for a module: its switch turns the module on or off (`setModule`).
     */
    public async setProvider(id: string, enabled: boolean): Promise<void> {
        if (this.modules?.has(id)) throw new AppError(StatusCode.BadRequest, 'api.tool.moduleProvider', { params: { id } });
        if (!this.all().some((provider) => provider.id === id)) throw new AppError(StatusCode.NotFound, 'api.tool.providerNotFound', { params: { id } });
        await this.db.assistant.toolProvider.setOff(id, !enabled);
        this.logger.info({ provider: id, enabled }, 'Tool provider changed.');
    }

    /**
     * Turns a module on or off (its switch on the Tools screen): writes `modules.<id>.enabled` into the config file through
     * the config editor's save (its comments kept, a copy made first), and applies it at once, as a save does: a module
     * turned on is started, one turned off stopped. One that needs setting up (Telegram's token) just starts, and its card
     * says what is missing. Throws `api.module.notFound`, `api.config.noFile`, `api.module.configInvalid`, and the save's
     * `api.config.invalid`, `api.config.changed`.
     */
    public async setModule(id: string, enabled: boolean): Promise<void> {
        if (!this.modules?.has(id)) throw new AppError(StatusCode.NotFound, 'api.module.notFound', { params: { id } });
        if (!this.settingsFile) throw new AppError(StatusCode.NotFound, 'api.config.noFile');
        const { text, version } = this.settingsFile.read();
        const next = setModuleEnabled(text, id, enabled);
        if (next === null) throw new AppError(StatusCode.UnprocessableEntity, 'api.module.configInvalid');
        this.settingsFile.save(next, version);
        this.logger.info({ module: id, enabled }, enabled ? 'A module was turned on on the Tools screen.' : 'A module was turned off on the Tools screen.');
        await this.reload();
    }

    /**
     * Does one of a provider's actions (the browser's Open and Close: a button on the Tools screen). Throws
     * `api.tool.providerNotFound`, `api.tool.actionNotFound`. A failure the provider reports in its status or notices.
     */
    public async act(id: string, action: string): Promise<void> {
        const provider = this.all().find((item) => item.id === id);
        if (!provider) throw new AppError(StatusCode.NotFound, 'api.tool.providerNotFound', { params: { id } });
        if (!provider.act || !(provider.actions?.() ?? []).some((item) => item.id === action)) throw new AppError(StatusCode.NotFound, 'api.tool.actionNotFound', { params: { action } });
        this.logger.info({ provider: id, action }, 'Tool provider action.');
        await provider.act(action);
    }

    /**
     * Keeps a module's secret typed on its card (Telegram's bot token) in the Vault, or removes it (`null`). Throws
     * `api.tool.providerNotFound`, `api.tool.secretNotFound`, `api.tool.secretLocked`.
     */
    public async setSecret(id: string, name: string, value: string | null): Promise<void> {
        if (!this.all().some((provider) => provider.id === id) || !this.modules) throw new AppError(StatusCode.NotFound, 'api.tool.providerNotFound', { params: { id } });
        const result = await this.modules.setSecret(id, name, value);
        if (!result.done && result.why === 'notFound') throw new AppError(StatusCode.NotFound, 'api.tool.secretNotFound', { params: { name } });
        if (!result.done) throw new AppError(StatusCode.Locked, 'api.tool.secretLocked', { params: { name: result.module } });
        this.logger.info({ provider: id, secret: name, removed: value === null }, 'A module’s secret was changed.');
    }

    /** Turns effects on or off for every agent. */
    public async setEffects(change: Partial<ToolEffects>): Promise<void> {
        const effects = { ...(await this.db.assistant.toolEffects.get()), ...change };
        await this.db.assistant.toolEffects.set(effects);
        this.logger.info({ effects }, 'Tool effects changed.');
    }

    /**
     * Finds the plugins again (Reload, and the config editor's save): reads `tools` from the config file and looks in the
     * plugins folder. A plugin removed or changed is stopped, a new or changed one started, and one that failed is
     * started again. A config file that isn't valid: its issues are returned and its plugins stay as they were. Waits for
     * the plugins it starts, and for the start or reload going on before it (one at a time: a module's switch and the
     * save it makes both reload).
     */
    public reload(): Promise<ToolIssue[]> {
        const run = this.launching.catch(() => undefined).then(() => this.reloadNow());
        this.launching = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    }

    private async reloadNow(): Promise<ToolIssue[]> {
        let entries = this.mcpEntries;
        let modules: ModulesSettings | null = null;
        if (this.file) {
            const read = this.readConfig(this.file);
            if (read) {
                entries = read.mcp;
                modules = read.modules;
            }
        }
        await Promise.all([modules ? this.modules?.reload(modules) : undefined, this.apply(entries)]);
        this.logger.info({ plugins: this.plugins.length }, 'Tools reloaded.');
        return this.issues();
    }

    /** Every built-in tool's full name, the modules' too: what the built-in agent starts with (docs/agents.md, Tools and skills). */
    public builtInToolNames(): string[] {
        return [...this.builtIn, ...(this.modules?.providers() ?? [])].flatMap((provider) => provider.tools().map((tool) => toolName(provider.id, tool.name)));
    }

    /**
     * The tools a reply as this agent may call (docs/tools.md): the ones it lists that are on, with their effect on; and
     * its skills (docs/skills.md). `fill` fills placeholders in a skill's text. The Memory tools are every agent's, listed
     * or not (docs/memory.md); `memory__recall` only when `options.recall` says something is left out of the prompt. The
     * Screen tool is every agent's too, but only when the message was sent from a screen (`options.screen`, docs/bubble.md);
     * `screen__act` only with the page's actions (`options.actions`, Step 5), made for them. A tool whose description
     * changes with the data (`describe`) is described as it is now.
     */
    public async toolset(
        agent: ToolsetAgent,
        fill?: (text: string) => string,
        conversationId?: Id,
        options: { readOnly?: boolean; recall?: boolean; model?: string; screen?: boolean; actions?: ScreenAction[]; unattended?: boolean } = {}
    ): Promise<Toolset> {
        const listed = new Set(agent.tools ?? []);
        const states = await this.states();
        const effects = await this.db.assistant.toolEffects.get();
        const off = new Set(await this.db.assistant.toolProvider.findOff());
        const providers = this.all();
        const offered = providers
            // A module's tools are offered while it is on: its switch is the module itself.
            .filter((provider) => provider.source === 'module' || !off.has(provider.id))
            .flatMap((provider) =>
                provider
                    .tools()
                    .filter((tool) => {
                        const name = toolName(provider.id, tool.name);
                        const state = states.get(name);
                        if (options.readOnly && this.nature(provider, tool, state).effect !== 'read') return false;
                        const memory = provider.id === MEMORY_PROVIDER_ID;
                        if (memory && tool.name === 'recall' && !options.recall) return false;
                        const screen = provider.id === SCREEN_PROVIDER_ID;
                        if (screen && (!options.screen || (tool.name === SCREEN_ACT_TOOL && !options.actions?.length))) return false;
                        // The Memory, People, Transcript and Screen tools are every agent's, listed or not.
                        const everyAgent = memory || screen || provider.id === PEOPLE_PROVIDER_ID || provider.id === TRANSCRIPT_PROVIDER_ID;
                        return (listed.has(name) || everyAgent) && this.allowed(provider, tool, state, effects);
                    })
                    .map((tool) => {
                        const ask = states.get(toolName(provider.id, tool.name))?.ask;
                        // The page's actions, for this reply (docs/bubble.md, Step 5).
                        const own = provider instanceof ScreenProvider && tool.name === SCREEN_ACT_TOOL && options.actions ? provider.actTool(options.actions) : tool;
                        return { provider, tool: own, ...(ask ? { ask } : {}) };
                    })
            );
        const tools = await Promise.all(offered.map(async (item) => (item.tool.describe ? { ...item, description: await this.describe(item.provider, item.tool) } : item)));
        const wanted = new Set(agent.skills ?? []);
        const skills = wanted.size > 0 ? (await this.skills()).filter((skill) => wanted.has(skill._id)) : [];
        return new Toolset({
            tools,
            skills,
            providers,
            fill,
            conversationId,
            ...(agent._id !== undefined ? { agentId: agent._id } : {}),
            ...(options.model ? { model: options.model } : {}),
            ...(options.unattended ? { unattended: true } : {}),
            ...(this.filter ? { filter: this.filter } : {})
        });
    }

    /** A tool's description as it is now (`Tool.describe`); its own when that fails. */
    private async describe(provider: ToolProvider, tool: Tool): Promise<string> {
        try {
            return await tool.describe!();
        } catch (error) {
            this.logger.warn({ error, tool: toolName(provider.id, tool.name) }, 'A tool couldn’t describe itself; its own description is used.');
            return tool.description;
        }
    }

    private all(): ToolProvider[] {
        return [...this.builtIn, ...(this.modules?.providers() ?? []), ...this.plugins];
    }

    private issues(): ToolIssue[] {
        return [...this.configIssues, ...this.folderIssues].map((issue) => ({ ...issue }));
    }

    private find(name: string): { provider: ToolProvider; tool: Tool } | null {
        for (const provider of this.all()) for (const tool of provider.tools()) if (toolName(provider.id, tool.name) === name) return { provider, tool };
        return null;
    }

    private async states(): Promise<Map<string, ToolState>> {
        return new Map((await this.db.assistant.toolState.findAll()).map((state) => [state.name, state]));
    }

    /** What a tool does: as it declares it, or as you changed it (a plugin's only). */
    private nature(provider: ToolProvider, tool: Tool, state: ToolState | undefined): ToolNature {
        if (provider.source !== 'plugin' || !state) return { effect: tool.effect, external: tool.external };
        return { effect: state.effect ?? tool.effect, external: state.external ?? tool.external };
    }

    /** Whether a tool is on (default: built in yes, plugin no) and its effect is on. */
    private allowed(provider: ToolProvider, tool: Tool, state: ToolState | undefined, effects: ToolEffects): boolean {
        const enabled = state?.enabled ?? provider.source !== 'plugin';
        const { effect, external } = this.nature(provider, tool, state);
        return enabled && effects[effect] && (!external || effects.external);
    }

    /**
     * The config file's plugins and modules' sections, or null when the file can't be read or either isn't valid (the
     * issues say why).
     */
    private readConfig(file: string): { mcp: readonly McpEntry[]; modules: ModulesSettings } | null {
        let read: Record<string, unknown>;
        try {
            read = readConfigFile(file, this.env);
        } catch (error) {
            this.configIssues = [{ path: '', message: (error as Error).message, level: 'error' }];
            return null;
        }
        const tools = ToolsSchema.safeParse(read.tools ?? {});
        const modules = (this.modules ? modulesSchema(this.modules.modules) : modulesSchema()).safeParse(read.modules ?? {});
        if (!tools.success || !modules.success) {
            const at = (section: string, path: PropertyKey[]) => (path.length ? `${section}.${formatPath(path)}` : section);
            this.configIssues = [
                ...(tools.success ? [] : tools.error.issues.map((issue) => ({ path: at('tools', issue.path), message: issue.message, level: 'error' as const }))),
                ...(modules.success ? [] : modules.error.issues.map((issue) => ({ path: at('modules', issue.path), message: issue.message, level: 'error' as const })))
            ];
            this.logger.warn({ issues: this.configIssues }, 'The tools or modules settings are not valid; the plugins and modules stay as they were.');
            return null;
        }
        this.configIssues = [];
        return { mcp: tools.data.mcp, modules: modules.data as ModulesSettings };
    }

    /** Runs the plugins from these config entries and the plugins folder: keeps the unchanged, stops the gone, starts the new and the failed. */
    private async apply(entries: readonly McpEntry[]): Promise<void> {
        this.mcpEntries = entries;
        const found = findPlugins(this.pluginsDir, new Set(entries.map((entry) => entry.id)), this.env);
        this.folderIssues = found.issues;
        if (found.issues.length) this.logger.warn({ issues: found.issues }, 'Some plugins in the plugins folder were left out.');
        const wanted: FoundPlugin[] = [...entries.map((entry) => ({ entry, from: 'config.jsonc' })), ...found.plugins];
        const before = new Map(this.plugins.map((plugin) => [plugin.id, plugin]));
        const next: McpProvider[] = [];
        const toStart: McpProvider[] = [];
        for (const { entry, from } of wanted) {
            const old = before.get(entry.id);
            if (old && old.from === from && JSON.stringify(old.entry) === JSON.stringify(entry)) {
                next.push(old);
                before.delete(entry.id);
                if (old.status().status !== 'ready') toStart.push(old);
            } else {
                const plugin = new McpProvider(entry, from, this.logger, this.env);
                next.push(plugin);
                toStart.push(plugin);
            }
        }
        await Promise.all([...before.values()].map((plugin) => plugin.stop()));
        this.plugins = next;
        await Promise.all(toStart.map((plugin) => plugin.start()));
    }

    private async view(provider: ToolProvider, states: Map<string, ToolState>, enabled: boolean): Promise<ToolProviderView> {
        const { status, error } = provider.status();
        return {
            id: provider.id,
            name: provider.name,
            icon: provider.icon,
            description: provider.description,
            source: provider.source,
            from: provider.from,
            status,
            error,
            enabled,
            notices: (await provider.notices?.()) ?? [],
            actions: provider.actions?.() ?? [],
            secrets: provider.source === 'module' ? ((await this.modules?.secrets(provider.id)) ?? []) : [],
            // By name, so a provider's tools are easy to find on the Tools screen and in the pickers.
            tools: [...provider.tools()]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((tool) => {
                    const name = toolName(provider.id, tool.name);
                    const state = states.get(name);
                    return {
                        name,
                        tool: tool.name,
                        description: tool.description,
                        ...this.nature(provider, tool, state),
                        declared: { effect: tool.effect, external: tool.external },
                        enabled: state?.enabled ?? provider.source !== 'plugin',
                        ask: state?.ask ?? null,
                        asksByDefault: tool.ask !== undefined,
                        alwaysAsks: tool.alwaysAsks ?? false,
                        neverRefused: (tool.alwaysAsks || tool.asksByRule) ?? false
                    };
                })
        };
    }
}

/** A module that isn't running, as its card shows it: off (no tools), or on but failed to start, and why. */
function moduleView(module: ModuleState): ToolProviderView {
    const { definition } = module;
    return {
        id: definition.id,
        name: definition.name,
        icon: definition.icon,
        description: definition.description,
        source: 'module',
        from: null,
        status: module.on ? 'failed' : 'off',
        error: module.on ? module.error : null,
        enabled: module.on,
        notices: [],
        actions: [],
        secrets: [],
        tools: []
    };
}
