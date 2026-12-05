import type { Database, JsonObject } from '../db/index.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import type { PluginState, Plugins, PluginsSettings } from '../plugins/index.ts';
import { describeSettings } from '../config.ts';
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
    type WorkspaceFilesBackend,
    type ScreenBackend,
    type ScriptBackend,
    type ChangeBackend,
    type RecordBackend,
    type FormBackend,
    type SettingsBackend,
    type VaultBackend,
    builtInProviders,
    findMcpServers,
    toolName,
    type ToolProvider,
    type Tool,
    type FoundMcpServer
} from '../tools/index.ts';
import {
    ToolsSchema,
    type Id,
    type McpEntry,
    type Skill,
    MEMORY_PROVIDER_ID,
    PEOPLE_PROVIDER_ID,
    CHANGE_PROVIDER_ID,
    RECORDS_PROVIDER_ID,
    FORM_PROVIDER_ID,
    SETTINGS_PROVIDER_ID,
    VAULT_PROVIDER_ID,
    TRANSCRIPT_PROVIDER_ID,
    SCREEN_PROVIDER_ID,
    type ToolEffects,
    type ToolIssue,
    type ToolListView,
    type ToolNature,
    type ProviderSettingView,
    type ToolProviderView,
    type ToolState,
    type ToolUpdate
} from '../types/index.ts';
import { SCREEN_ACT_TOOL, type ScreenAction } from '@jarvis/shared';

/** The config file as a plugin's switch writes it: through the Configuration page's own save (checked, a copy kept first). */
/** The plugins' settings as a plugin's switch writes them: settings records (docs/settings.md). */
export interface ToolSettingsStore {
    /** A plugin's settings as written; undefined when none. */
    plugin(id: string): JsonObject | undefined;
    /** Sets them; `422 invalidKey` when they would be invalid. Resolves once the plugins have them. */
    setPlugin(id: string, value: JsonObject, invalidKey: string): Promise<void>;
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
    /** The files' history the Workspace tools write through (docs/ledger-db.md, The workspace's history): a getter. */
    workspaceFiles?: () => WorkspaceFilesBackend;
    /** The MCP folder: an MCP server per folder (docs/tools.md, The MCP folder). */
    mcpDir: string;
    /** The MCP servers in the settings (`tools.mcp`), to start with: `applyMcp` gives them again when they change. */
    mcp: readonly McpEntry[];
    /** `safeMode` in the config file: no MCP server starts, from the settings or the MCP folder (docs/settings.md). */
    safeMode?: boolean;
    /** Where `${NAME}` in `mcp.json`, and the MCP servers' base environment, come from. */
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
    /** The to-do lists, the conversations and the plugins on, for the Screen tool (docs/bubble.md, Step 3): a getter too. */
    screen?: () => ScreenBackend;
    /** Scripts and commands, for the Scripts tools (docs/scripts.md): a getter too; and how long a conversation waits for a run. */
    script?: () => ScriptBackend;
    scriptWait?: number | (() => number);
    /** The changes, for the History tools (docs/undo.md): a getter, as the change model is made after the tools. */
    change?: () => ChangeBackend;
    /** The collections the owner keeps by talking, for the Records tools (docs/records.md). */
    record?: () => RecordBackend;
    /** The wait for a form's answer, for the Form tool (docs/a2ui.md): a getter, as the conversation model is made after the tools. */
    form?: () => FormBackend;
    /** The settings, the plugins, the Vault's accounts and the engines, for the Settings tools (docs/setup-by-talking.md): a getter, as they are made after the tools. */
    settingsTools?: () => SettingsBackend;
    /** The Vault's Add account, for the Vault tools (docs/setup-by-talking.md): a getter too. */
    vault?: () => VaultBackend;
    /** The plugins (docs/plugins.md): started and stopped with the tools, given their sections again when the config file is saved. */
    plugins?: Plugins;
    /** The settings, for a plugin's switch on the Tools screen. Absent (tests): it answers `api.settings.none`. */
    settings?: ToolSettingsStore;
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
 * Tools (docs/tools.md): the built-in providers and the MCP servers (the MCP folder, and `tools.mcp` in the config file),
 * what was changed about each tool, the effects' switches, and the tools a reply may call. MCP servers start with Jarvis
 * (without holding up its start) and stop with it.
 */
export class ToolModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly safeMode: boolean;
    private readonly env: NodeJS.ProcessEnv;
    private readonly workspaceDir: string;
    private readonly filter: ((text: string) => string) | undefined;
    private readonly mcpDir: string;
    private readonly skills: () => Promise<Skill[]>;
    private readonly builtIn: ToolProvider[];
    /** The settings' MCP servers as they say now. */
    private mcpEntries: readonly McpEntry[];
    private readonly plugins: Plugins | null;
    private readonly settings: ToolSettingsStore | null;
    private started = false;
    private servers: McpProvider[] = [];
    private folderIssues: ToolIssue[] = [];
    /** The MCP servers being started, from `start()` or a reload. */
    private launching: Promise<void> = Promise.resolve();

    constructor(ctx: ToolContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.safeMode = ctx.safeMode ?? false;
        this.env = ctx.env ?? process.env;
        this.workspaceDir = ctx.workspaceDir;
        this.filter = ctx.filter;
        this.mcpDir = ctx.mcpDir;
        this.skills = ctx.skills;
        this.plugins = ctx.plugins ?? null;
        this.settings = ctx.settings ?? null;
        this.builtIn =
            ctx.builtIn ??
            builtInProviders({
                workspaceDir: ctx.workspaceDir,
                ...(ctx.attachments ? { attachments: ctx.attachments } : {}),
                ...(ctx.onFileChange ? { onFileChange: ctx.onFileChange } : {}),
                ...(ctx.workspaceFiles ? { workspaceFiles: ctx.workspaceFiles } : {}),
                ...(ctx.notify ? { notify: ctx.notify } : {}),
                ...(ctx.schedule ? { schedule: ctx.schedule } : {}),
                ...(ctx.todo ? { todo: ctx.todo } : {}),
                ...(ctx.skill ? { skill: ctx.skill } : {}),
                ...(ctx.memory ? { memory: ctx.memory } : {}),
                ...(ctx.people ? { people: ctx.people } : {}),
                ...(ctx.transcript ? { transcript: ctx.transcript } : {}),
                ...(ctx.screen ? { screen: ctx.screen } : {}),
                ...(ctx.script ? { script: ctx.script } : {}),
                ...(ctx.scriptWait ? { scriptWait: ctx.scriptWait } : {}),
                ...(ctx.change ? { change: ctx.change } : {}),
                ...(ctx.record ? { record: ctx.record } : {}),
                ...(ctx.form ? { form: ctx.form } : {}),
                ...(ctx.settingsTools ? { settings: ctx.settingsTools } : {}),
                ...(ctx.vault ? { vault: ctx.vault } : {})
            });
        this.mcpEntries = ctx.mcp;
    }

    /** Finds the MCP servers and starts them, without waiting for them: a slow one doesn't hold up Jarvis. `ready()` waits. */
    public start(): void {
        this.started = true;
        this.launching = (async () => {
            await Promise.all([this.plugins?.start(), this.apply(this.mcpEntries)]);
        })();
        this.logger.debug({ builtIn: this.builtIn.length }, 'Tool model started.');
    }

    /** Resolves once the MCP servers being started have started or failed. */
    public ready(): Promise<void> {
        return this.launching;
    }

    public async stop(): Promise<void> {
        await Promise.all([...this.servers.map((server) => server.stop()), this.plugins?.stop()]);
    }

    /**
     * Every provider with its tools, as they are now: the built-in ones, every plugin (on or off: one that is off has no
     * tools), and the MCP servers; the effects' switches; and the problems with the MCP servers.
     */
    public async list(): Promise<ToolListView> {
        const states = await this.states();
        const off = new Set(await this.db.assistant.toolProvider.findOff());
        const running = new Map((this.plugins?.providers() ?? []).map((provider) => [provider.id, provider]));
        const views = [
            ...this.builtIn.map((provider) => this.view(provider, states, !off.has(provider.id))),
            // A plugin's switch is the plugin on or off: a running one is on.
            ...(this.plugins?.list() ?? []).map((plugin) => {
                const provider = running.get(plugin.definition.id);
                return provider ? this.view(provider, states, true) : Promise.resolve(pluginView(plugin, this.cardSettings(plugin.definition.id)));
            }),
            ...this.servers.map((provider) => this.view(provider, states, !off.has(provider.id)))
        ];
        return {
            providers: await Promise.all(views),
            effects: await this.db.assistant.toolEffects.get(),
            issues: this.issues()
        };
    }

    /**
     * Changes a tool: on or off, and an MCP tool's effect or external (`null`: back to what it declares). Throws
     * `api.tool.notFound`, and `api.tool.builtInEffect` for a built-in tool's effect.
     */
    public async update(name: string, change: ToolUpdate): Promise<void> {
        const found = this.find(name);
        if (!found) throw new AppError(StatusCode.NotFound, 'api.tool.notFound', { params: { name } });
        if (found.provider.source !== 'mcp' && (change.effect !== undefined || change.external !== undefined)) throw new AppError(StatusCode.BadRequest, 'api.tool.builtInEffect');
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
     * `api.tool.pluginProvider` for a plugin: its switch turns the plugin on or off (`setPlugin`).
     */
    public async setProvider(id: string, enabled: boolean): Promise<void> {
        if (this.plugins?.has(id)) throw new AppError(StatusCode.BadRequest, 'api.tool.pluginProvider', { params: { id } });
        if (!this.all().some((provider) => provider.id === id)) throw new AppError(StatusCode.NotFound, 'api.tool.providerNotFound', { params: { id } });
        await this.db.assistant.toolProvider.setOff(id, !enabled);
        this.logger.info({ provider: id, enabled }, 'Tool provider changed.');
    }

    /**
     * Turns a plugin on or off (its switch on the Tools screen): its settings record's `enabled` (docs/settings.md), applied
     * at once: a plugin turned on is started, one turned off stopped. One that needs setting up (Telegram's token) just
     * starts, and its card says what is missing. Throws `api.plugin.notFound`, `api.settings.none`, `api.plugin.configInvalid`.
     */
    public async setPlugin(id: string, enabled: boolean): Promise<void> {
        if (!this.plugins?.has(id)) throw new AppError(StatusCode.NotFound, 'api.plugin.notFound', { params: { id } });
        if (!this.settings) throw new AppError(StatusCode.NotFound, 'api.settings.none');
        await this.settings.setPlugin(id, { ...this.settings.plugin(id), enabled }, 'api.plugin.configInvalid');
        this.logger.info({ plugin: id, enabled }, enabled ? 'A plugin was turned on on the Tools screen.' : 'A plugin was turned off on the Tools screen.');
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

    /** A plugin's settings shown on its card (`card` on its definition), with what each is now and its choices, from its schema. */
    private cardSettings(id: string): ProviderSettingView[] {
        const definition = this.plugins?.plugins.find((item) => item.id === id);
        if (!definition?.card?.length) return [];
        const described = describeSettings(definition.settings);
        const stored = this.settings?.plugin(id) ?? {};
        return definition.card.map((field) => {
            const setting = described.find((item) => item.key === field.key);
            const value = stored[field.key] ?? setting?.default ?? '';
            return {
                key: field.key,
                label: field.label,
                hint: field.hint ?? null,
                value: typeof value === 'string' ? value : JSON.stringify(value),
                placeholder: typeof setting?.example === 'string' ? setting.example : null,
                options: setting?.options ?? null
            };
        });
    }

    /**
     * Sets one of the settings on a plugin's card (Weather's home), applied at once as any settings change. Throws
     * `api.plugin.notFound`, `api.plugin.settingNotFound` for a key its card doesn't show, `api.plugin.configInvalid`.
     */
    public async setPluginSetting(id: string, key: string, value: string): Promise<void> {
        const definition = this.plugins?.plugins.find((item) => item.id === id);
        if (!definition) throw new AppError(StatusCode.NotFound, 'api.plugin.notFound', { params: { id } });
        if (!definition.card?.some((field) => field.key === key)) throw new AppError(StatusCode.NotFound, 'api.plugin.settingNotFound', { params: { key } });
        if (!this.settings) throw new AppError(StatusCode.NotFound, 'api.settings.none');
        await this.settings.setPlugin(id, { ...this.settings.plugin(id), [key]: value }, 'api.plugin.configInvalid');
        this.logger.info({ plugin: id, setting: key }, 'A plugin setting was changed on the Tools screen.');
    }

    /**
     * Keeps a plugin's secret typed on its card (Telegram's bot token) in the Vault, or removes it (`null`). Throws
     * `api.tool.providerNotFound`, `api.tool.secretNotFound`, `api.tool.secretLocked`.
     */
    public async setSecret(id: string, name: string, value: string | null): Promise<void> {
        if (!this.all().some((provider) => provider.id === id) || !this.plugins) throw new AppError(StatusCode.NotFound, 'api.tool.providerNotFound', { params: { id } });
        const result = await this.plugins.setSecret(id, name, value);
        if (!result.done && result.why === 'notFound') throw new AppError(StatusCode.NotFound, 'api.tool.secretNotFound', { params: { name } });
        if (!result.done) throw new AppError(StatusCode.Locked, 'api.tool.secretLocked', { params: { name: result.plugin } });
        this.logger.info({ provider: id, secret: name, removed: value === null }, 'A plugin’s secret was changed.');
    }

    /** Turns effects on or off for every agent. */
    public async setEffects(change: Partial<ToolEffects>): Promise<void> {
        const effects = { ...(await this.db.assistant.toolEffects.get()), ...change };
        await this.db.assistant.toolEffects.set(effects);
        this.logger.info({ effects }, 'Tool effects changed.');
    }

    /**
     * Finds the MCP servers again (Reload, and the config editor's save): reads `tools` from the config file and looks in the
     * MCP folder. An MCP server removed or changed is stopped, a new or changed one started, and one that failed is
     * started again. A config file that isn't valid: its issues are returned and its MCP servers stay as they were. Waits for
     * the MCP servers it starts, and for the start or reload going on before it (one at a time: a plugin's switch and the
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
        await this.apply(this.mcpEntries);
        this.logger.info({ servers: this.servers.length }, 'Tools reloaded.');
        return this.issues();
    }

    /** The `tools.mcp` settings changed (docs/settings.md), or were read at start: the MCP servers are started, stopped or kept. */
    public async applyMcp(entries: readonly McpEntry[]): Promise<void> {
        this.mcpEntries = entries;
        if (this.started) await this.reload();
    }

    /** The `plugins` settings changed, or were read at start: those turned on are started, those turned off stopped. */
    public async applyPlugins(settings: PluginsSettings): Promise<void> {
        if (!this.plugins) return;
        if (this.started) await this.plugins.reload(settings);
        else this.plugins.setSettings(settings);
    }

    /**
     * Every built-in tool's full name, the plugins' too: what the built-in agent starts with (docs/agents.md, Tools and
     * skills). Not the Settings and Vault tools: the owner ticks those for an agent (docs/setup-by-talking.md, Decided 3).
     */
    public builtInToolNames(): string[] {
        return [...this.builtIn, ...(this.plugins?.providers() ?? [])]
            .filter((provider) => provider.id !== SETTINGS_PROVIDER_ID && provider.id !== VAULT_PROVIDER_ID)
            .flatMap((provider) => provider.tools().map((tool) => toolName(provider.id, tool.name)));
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
        options: { readOnly?: boolean; recall?: boolean; model?: string; screen?: boolean; actions?: ScreenAction[]; unattended?: boolean; readOutside?: boolean } = {}
    ): Promise<Toolset> {
        const listed = new Set(agent.tools ?? []);
        const states = await this.states();
        const effects = await this.db.assistant.toolEffects.get();
        const off = new Set(await this.db.assistant.toolProvider.findOff());
        const providers = this.all();
        const offered = providers
            // A plugin's tools are offered while it is on: its switch is the plugin itself.
            .filter((provider) => provider.source === 'plugin' || !off.has(provider.id))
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
                        // The Memory, People, Transcript, History, Form and Screen tools are every agent's, listed or not.
                        const everyAgent =
                            memory ||
                            screen ||
                            provider.id === PEOPLE_PROVIDER_ID ||
                            provider.id === TRANSCRIPT_PROVIDER_ID ||
                            provider.id === CHANGE_PROVIDER_ID ||
                            provider.id === FORM_PROVIDER_ID ||
                            provider.id === RECORDS_PROVIDER_ID;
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
            ...(options.readOutside ? { readOutside: true } : {}),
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
        return [...this.builtIn, ...(this.plugins?.providers() ?? []), ...this.servers];
    }

    private issues(): ToolIssue[] {
        return this.folderIssues.map((issue) => ({ ...issue }));
    }

    private find(name: string): { provider: ToolProvider; tool: Tool } | null {
        for (const provider of this.all()) for (const tool of provider.tools()) if (toolName(provider.id, tool.name) === name) return { provider, tool };
        return null;
    }

    private async states(): Promise<Map<string, ToolState>> {
        return new Map((await this.db.assistant.toolState.findAll()).map((state) => [state.name, state]));
    }

    /** What a tool does: as it declares it, or as you changed it (an MCP server's only). */
    private nature(provider: ToolProvider, tool: Tool, state: ToolState | undefined): ToolNature {
        if (provider.source !== 'mcp' || !state) return { effect: tool.effect, external: tool.external };
        return { effect: state.effect ?? tool.effect, external: state.external ?? tool.external };
    }

    /** Whether a tool is on (default: built in yes, MCP server no) and its effect is on. */
    private allowed(provider: ToolProvider, tool: Tool, state: ToolState | undefined, effects: ToolEffects): boolean {
        const enabled = state?.enabled ?? provider.source !== 'mcp';
        const { effect, external } = this.nature(provider, tool, state);
        return enabled && effects[effect] && (!external || effects.external);
    }

    /** Runs the MCP servers from these config entries and the MCP folder: keeps the unchanged, stops the gone, starts the new and the failed. */
    private async apply(entries: readonly McpEntry[]): Promise<void> {
        this.mcpEntries = entries;
        const found = this.safeMode
            ? { servers: [], issues: [{ path: 'safeMode', message: 'Safe mode is on in the config file: no MCP server starts.', level: 'warning' as const }] }
            : findMcpServers(this.mcpDir, new Set(entries.map((entry) => entry.id)), this.env);
        this.folderIssues = found.issues;
        if (found.issues.length) this.logger.warn({ issues: found.issues }, 'Some MCP servers in the MCP folder were left out.');
        const wanted: FoundMcpServer[] = [...entries.map((entry) => ({ entry, from: 'settings' })), ...found.servers];
        const before = new Map(this.servers.map((server) => [server.id, server]));
        const next: McpProvider[] = [];
        const toStart: McpProvider[] = [];
        for (const { entry, from } of wanted) {
            const old = before.get(entry.id);
            if (old && old.from === from && JSON.stringify(old.entry) === JSON.stringify(entry)) {
                next.push(old);
                before.delete(entry.id);
                if (old.status().status !== 'ready') toStart.push(old);
            } else {
                const server = new McpProvider(entry, from, this.logger, this.env);
                next.push(server);
                toStart.push(server);
            }
        }
        await Promise.all([...before.values()].map((server) => server.stop()));
        this.servers = next;
        await Promise.all(toStart.map((server) => server.start()));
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
            secrets: provider.source === 'plugin' ? ((await this.plugins?.secrets(provider.id)) ?? []) : [],
            settings: provider.source === 'plugin' ? this.cardSettings(provider.id) : [],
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
                        enabled: state?.enabled ?? provider.source !== 'mcp',
                        ask: state?.ask ?? null,
                        asksByDefault: tool.ask !== undefined,
                        alwaysAsks: tool.alwaysAsks ?? false,
                        neverRefused: (tool.alwaysAsks || tool.asksByRule) ?? false
                    };
                })
        };
    }
}

/** A plugin that isn't running, as its card shows it: off (no tools), or on but failed to start, and why. */
function pluginView(plugin: PluginState, settings: ProviderSettingView[]): ToolProviderView {
    const { definition } = plugin;
    return {
        id: definition.id,
        name: definition.name,
        icon: definition.icon,
        description: definition.description,
        source: 'plugin',
        from: null,
        status: plugin.on ? 'failed' : 'off',
        error: plugin.on ? plugin.error : null,
        enabled: plugin.on,
        notices: [],
        actions: [],
        secrets: [],
        settings,
        tools: []
    };
}
