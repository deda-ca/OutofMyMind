import path from 'node:path';
import type { LogModule } from '@jarvis/shared';
import { publicAddress, type Config } from '../config.ts';
import type { Logger } from '../utility/index.ts';
import type { Database, JsonObject } from '../db/index.ts';
import { Plugins, pluginText, pluginsOn } from '../plugins/index.ts';
import { SystemModel } from './system.ts';
import { AuthModel } from './auth.ts';
import { LogModel } from './log.ts';
import { BackupModel } from './backup.ts';
import { MaintenanceModel } from './maintenance.ts';
import { MonitorModel } from './monitor.ts';
import { ConfigModel } from './config.ts';
import { SettingsModel } from './settings.ts';
import { ConversationModel, EngineResponder } from './conversation.ts';
import { EngineModel } from './engine.ts';
import { AgentModel } from './agent.ts';
import { VoiceModel } from './voice.ts';
import { ReadingModel } from './reading.ts';
import { WorkspaceModel } from './workspace.ts';
import { AttachmentModel } from './attachment.ts';
import { DictationModel } from './dictation.ts';
import { ListenModel } from './listen.ts';
import { PersonModel } from './person.ts';
import { GatewayModel } from './gateway.ts';
import { SkillModel } from './skill.ts';
import { MemoryModel } from './memory.ts';
import { ToolModel } from './tool.ts';
import { NotificationModel } from './notification.ts';
import { ScheduleModel } from './schedule.ts';
import { ScriptModel } from './script.ts';
import { EventModel } from './event.ts';
import { DebugModel } from './debug.ts';
import { RecordModel } from './record.ts';
import { ViewModel } from './view.ts';
import { TodoModel } from './todo.ts';
import { TranscriptModel } from './transcript.ts';
import { VaultModel } from './vault.ts';
import { DeviceModel } from './device.ts';
import { MessengerModel } from './messenger.ts';
import { ChangeModel } from './change.ts';
import { ListenPhrases } from '../utility/wake.ts';
import { Vault, pluginSecretId } from '../vault/index.ts';
import type { SecretFilter } from '../secrets/filter.ts';
import { FORM_SECRETS_KEPT } from '../types/index.ts';
import { ScreenChannel } from '../channels/screen.ts';
import { AndroidChannel } from '../channels/android.ts';
import type { NotificationChannel } from '../channels/channel.ts';
import { hostAddress } from '../utility/backup.ts';
import { VOICEPRINT_MODEL } from '../utility/voiceprint.ts';
import { loadMask } from '@jarvis/ledger-viewer';
import type { ScreenEvent } from './event.ts';

export * from './system.ts';
export * from './auth.ts';
export * from './log.ts';
export * from './debug.ts';
export * from './backup.ts';
export * from './maintenance.ts';
export * from './monitor.ts';
export * from './config.ts';
export * from './settings.ts';
export * from './conversation.ts';
export * from './engine.ts';
export * from './agent.ts';
export * from './voice.ts';
export * from './reading.ts';
export * from './workspace.ts';
export * from './attachment.ts';
export * from './dictation.ts';
export * from './listen.ts';
export * from './listen-rules.ts';
export * from './listen-device.ts';
export * from './person.ts';
export * from './gateway.ts';
export * from './skill.ts';
export * from './memory.ts';
export * from './tool.ts';
export * from './tool-loop.ts';
export * from './notification.ts';
export * from './schedule.ts';
export * from './script.ts';
export * from './event.ts';
export * from './todo.ts';
export * from './record.ts';
export * from './view.ts';
export * from './transcript.ts';
export * from './vault.ts';
export * from './device.ts';
export * from './messenger.ts';
export * from './change.ts';

/** Every model. Add each new one here and in `createModels`. */
export interface Model {
    system: SystemModel;
    /** The plugins running (docs/plugins.md): their sockets, and which are on. */
    plugins: Plugins;
    /** Sign-in, sessions and the signing key (docs/auth.md). */
    auth: AuthModel;
    /** The log viewer: the latest records, older ones from the files, and live streams (docs/logger.md). */
    log: LogModel;
    /** System → Debug: each request to a model and its answer, live to the Debug pages listening (docs/debug.md). */
    debug: DebugModel;
    /** The data folder's backups: the schedule, and "Back up now" (docs/backup.md). */
    backup: BackupModel;
    /** The Maintenance page's data: the backups, the server and the storage. */
    maintenance: MaintenanceModel;
    /** The machine now: CPU, memory, disk and graphics cards. */
    monitor: MonitorModel;
    /** Admin → Configuration: the server's config file, read, checked and saved (docs/config-editor.md). */
    config: ConfigModel;
    /** Conversations with Jarvis (docs/conversations.md). */
    conversation: ConversationModel;
    /** The agents a conversation replies as, and their shared instructions (docs/agents.md). */
    agent: AgentModel;
    /** The AI engines: the engines file, starting and stopping them, their models and logs (docs/engines.md). */
    engine: EngineModel;
    /** The voices Jarvis speaks with, and the speech model and voice chosen (docs/voices.md). */
    voice: VoiceModel;
    /** Applications → Read aloud: the texts kept to read aloud (docs/reading.md). */
    reading: ReadingModel;
    /** Assistant → Workspace: the files Jarvis keeps, browsed, read aloud and edited (docs/workspace.md). */
    workspace: WorkspaceModel;
    /** The files given to Jarvis in conversations (docs/attachments.md). */
    attachment: AttachmentModel;
    /** The microphone in the message box: speech typed as it is said, and kept as recordings (docs/dictation.md). */
    dictation: DictationModel;
    /** Hands-free: the microphone kept open, phrases cut by voice detection, and the rules that decide what is for Jarvis (docs/hands-free.md). */
    listen: ListenModel;
    /** AI → People: the voices Jarvis knows (the owner's, trained; its own), and who said a phrase (docs/hands-free.md). */
    person: PersonModel;
    /** One entry point to the engines for other programs, by path, on its own port (docs/engines.md, The gateway). */
    gateway: GatewayModel;
    /** What Jarvis can do while it replies: the built-in tools and the MCP servers, their effects, and the tools a reply may call (docs/tools.md). */
    tool: ToolModel;
    /** How to do a task: instructions (templates in them) and the tools it needs, given to agents (docs/skills.md). */
    skill: SkillModel;
    /** What Jarvis is told to remember, with every change kept: in the system prompt, or looked up (docs/memory.md). */
    memory: MemoryModel;
    /** Notifications to the owner, on the screens, the phones and Telegram, repeated until acknowledged (docs/notifications.md). */
    notification: NotificationModel;
    /** Timers, alarms, reminders and tasks (docs/schedules.md). */
    schedule: ScheduleModel;
    /** Scripts and commands, run in the sandbox that sees only workspace/sandbox/ (docs/scripts.md). */
    script: ScriptModel;
    /** The open Jarvis screens and what they are told (the app-wide event stream). */
    event: EventModel;
    /** To-do lists and the master to-do (docs/todos.md). */
    todo: TodoModel;
    /** Records: the collections the owner keeps by talking, user.* in the ledger (docs/records.md). */
    record: RecordModel;
    /** Saved views over the records: built once by talking, opened at once, their buttons acting with no model (docs/a2ui.md). */
    view: ViewModel;
    /** Transcripts: everything hands-free hears, a day at a time, with who said it (docs/scribe.md). */
    transcript: TranscriptModel;
    /** The messaging apps the owner talks to Jarvis through (Telegram): their messages answered there (docs/messengers.md). */
    messenger: MessengerModel;
    /** AI → Devices: the paired phones (and later satellites), pairing, their tokens, who is online, the APK (docs/devices.md). */
    device: DeviceModel;
    /** The settings set in the app (docs/settings.md): read once the database is open, before the other models start. */
    settings: SettingsModel;
    /** System → Vault: the accounts Mail and Calendar use, their passwords encrypted, the lock and Sign in with Google (docs/vault.md). */
    vault: VaultModel;
    /** System → History: every change by you or Jarvis, named, undone and redone (docs/undo.md). */
    change: ChangeModel;
}

/** The secret fields a change's detail leaves out: the ledger viewer's mask (docs/ledger-viewer.md, Masking). */
const CHANGE_MASK = path.join(import.meta.dirname, '../db/ledger-viewer.mask.json');

/**
 * The screen events that make a screen read its records again, by collection: after an undo, a redo or a version put
 * back, which no model made, so no model told the screens (docs/undo.md, When an undo changes what a model holds).
 */
const SCREEN_EVENTS: Record<string, ScreenEvent> = {
    'assistant.todo': { type: 'todo' },
    'assistant.todoList': { type: 'todo' },
    'assistant.schedule': { type: 'schedule' },
    'assistant.memory': { type: 'memory' },
    'assistant.skill': { type: 'skill' },
    'ai.person': { type: 'person' },
    'ai.voiceClip': { type: 'person' },
    'assistant.toolState': { type: 'tool' },
    'settings.plugin': { type: 'tool' },
    settings: { type: 'tool' },
    'assistant.script': { type: 'script' },
    'assistant.scriptRule': { type: 'script' },
    'assistant.scriptFolder': { type: 'script' },
    'assistant.transcript': { type: 'transcript', transcript: null, item: null }
};

/** Creates every model. Call `start()` on each when the server starts. */
export function createModels(config: Config, rootLogger: Logger, db: Database, version: string, filter?: SecretFilter): Model {
    // Each model logs with its module name (see LOG_MODULES), so the log can be filtered on it.
    const log = (module: LogModule) => rootLogger.child({ module });
    const system = new SystemModel({ logger: log('System'), config, version });
    // The settings set in the app (docs/settings.md): read once the database is open, before the models start; each model
    // listens to its part below, and is given it at load and on each change. Until then, the defaults.
    const settings = new SettingsModel({ db, logger: log('Settings'), mode: config.env, safeMode: config.safeMode });
    const initial = settings.current;
    // Built first: the config model tells it when the config file is saved.
    // What the models are sent and answer, for System → Debug: nothing unless a Debug page listens.
    const debug = new DebugModel({ logger: log('Debug') });
    // AI → Engines writes the engines as settings records, and keeps the API keys typed there in the Vault (docs/engines.md,
    // Adding and editing engines on the screen). The Vault is made further down.
    const engine = new EngineModel({
        config: { ...initial.ai, ...config.ai },
        db,
        logger: log('Engine'),
        debug,
        keys: {
            locked: () => vault.locked,
            has: (name) => vault.hasApiKey(name),
            get: (name) => vault.apiKey(name),
            set: (name, value) => vault.setApiKey(name, value),
            remove: (name) => vault.removeApiKey(name)
        },
        settings: { engines: () => settings.engines(), setEngine: (id, entry, invalidKey) => settings.setEngine(id, entry, invalidKey) }
    });
    // The channels set up in the config file, sent on together: the Jarvis screens and the phones (a plugin adds its own: Telegram).
    const event = new EventModel({ logger: log('Event') });
    // A change to a skill, by hand or by Jarvis, is told to the open screens, which reload.
    const skill = new SkillModel({ logger: log('Skill'), db, onChange: () => event.publish({ type: 'skill' }) });
    // What it is told to remember: a change, by hand or by Jarvis, is told to the open screens too.
    const memory = new MemoryModel({ logger: log('Memory'), db, settings: initial.memory, onChange: () => event.publish({ type: 'memory' }) });
    const screenChannel = new ScreenChannel(event);
    // The paired Android phones (docs/android.md, Notifications): their listen sockets, and the timers and alarms coming.
    const android = new AndroidChannel({
        logger: log('Android'),
        schedules: () => ({ kind: async (id) => (await db.assistant.schedule.findOne(id))?.kind ?? null, upcoming: () => schedule.upcoming() })
    });
    // Both on by default; the `notification` settings take one away when it is turned off (below).
    const channelsOn = new Set<NotificationChannel>([screenChannel, android]);
    const notification = new NotificationModel({ logger: log('Notification'), db, channels: [...channelsOn], repeat: initial.notification.repeat });
    // The Vault (docs/vault.md): the accounts and their secrets, encrypted with the vault key, lent to the plugins only for
    // their own servers; its secrets kept out of tool results and the log by the filter. Google refusing a token, or
    // something needing it while it is locked, is a notification; any change is told to the open screens.
    const vault: Vault = new Vault({
        logger: log('Vault'),
        db,
        secret: config.auth.keyEncryptionSecret,
        ...(filter ? { filter } : {}),
        google: initial.accounts.google,
        lockAfterMs: initial.vault.lockAfter,
        maxTries: config.auth.password.maxTries,
        lockTimeoutMs: config.auth.password.lockTimeout,
        notify: async (text, title) => {
            await notification.send({ text, title }, { kind: 'system' });
        },
        onChange: () => event.publish({ type: 'vault' })
    });
    // The messengers (docs/messengers.md): a plugin's messages from the owner, answered in the last conversation opened as a
    // paired phone's are, shown live on the screens; a question answered yes or no with hands-free's phrases; voice notes
    // heard with the dictation model, kept as its recordings, and answered in Jarvis's voice. Made before the plugins,
    // which add theirs as they start.
    const messenger: MessengerModel = new MessengerModel({
        logger: log('Messenger'),
        conversations: () => conversation,
        publish: (reply) => event.publish({ type: 'reply', ...reply }),
        answer: (text) => new ListenPhrases(settings.current.listen.phrases).answer(text),
        voice: {
            keep: (pcm) => dictation.keep(pcm),
            transcribe: (pcm, signal) => dictation.transcribe(pcm, signal),
            speak: (text, signal) => voice.speak(text, signal)
        }
    });
    // The plugins (docs/plugins.md), started with the tools: each with its own log, its data in the database, and the
    // model to ask (web__fetch reads a page for a question with the model replying, once and without tools).
    const plugins: Plugins = new Plugins({
        logger: (plugin) => log(plugin.name as LogModule),
        store: (id) => ({ get: (key) => db.plugins.get(id, key), set: (key, value) => db.plugins.set(id, key, value) }),
        ask: async (model, system, user, signal) => {
            let text = '';
            for await (const piece of engine.chat(
                model,
                [
                    { role: 'system', content: system },
                    { role: 'user', content: user }
                ],
                signal,
                { effort: 'off' }
            ))
                if ('text' in piece) text += piece.text;
            return text;
        },
        // Work no reply waits on (Mail's triage) uses the model a scheduled task with no agent does (docs/schedules.md).
        model: async () => (await agent.resolve()).model ?? engine.defaultModel() ?? null,
        settings: initial.plugins,
        pluginsDir: config.pluginsDir,
        // The browser's handoff ("take over to sign in"): to the screens, the phones and the plugins' channels.
        notify: async (text, title) => {
            await notification.send({ text, ...(title ? { title } : {}) }, { kind: 'system' });
        },
        changed: () => event.publish({ type: 'tool' }),
        publish: (plugin, name, data) => event.publish({ type: 'plugin', plugin, name, data }),
        vault: (plugin) => vault.forPlugin(plugin),
        // A plugin's own secrets (Telegram's bot token), as API keys named by the plugin: typed on its card on the Tools screen.
        secrets: {
            lend: (plugin) => vault.forPluginSecrets(plugin),
            has: (plugin, name) => vault.hasApiKey(pluginSecretId(plugin.id, name)),
            set: (plugin, name, value) => vault.setApiKey(pluginSecretId(plugin.id, name), value),
            remove: (plugin, name) => vault.removeApiKey(pluginSecretId(plugin.id, name)),
            locked: () => vault.locked
        },
        events: (name, listener) => vault.on(name, listener),
        // A plugin's ways to reach the owner (Telegram): sent on while it runs.
        channels: { add: (channel) => notification.addChannel(channel), remove: (channel) => notification.removeChannel(channel) },
        // A plugin's messengers (Telegram): answered while it runs.
        messengers: { add: (item) => messenger.add(item), remove: (item) => messenger.remove(item) },
        // A plugin's settings set on its card (Telegram's voice replies): its settings record, the rest of it kept.
        saveSettings: (id, change) => settings.setPlugin(id, { ...(settings.plugin(id) ?? {}), ...(change as JsonObject) }, 'api.plugin.configInvalid')
    });
    // The tools replies may call: built in, the plugins', and the MCP servers (the MCP folder and the config file).
    const tool: ToolModel = new ToolModel({
        logger: log('Tool'),
        db,
        workspaceDir: config.workspaceDir,
        // The Vault's secrets never reach the model (docs/vault.md, Never to the model).
        filter: (text: string) => filter?.apply(text) ?? text,
        // A file given in a conversation, saved into the workspace by workspace__save_attachment.
        attachments: () => attachment,
        // Jarvis changed a file: the Workspace screen showing it shows it again (docs/workspace.md, A change made meanwhile).
        onFileChange: (path) => event.publish({ type: 'workspace', path }),
        // Each write and delete a version in the ledger, by Jarvis (docs/ledger-db.md, The workspace's history): made below.
        workspaceFiles: () => workspace.history,
        mcpDir: config.mcpDir,
        mcp: initial.tools.mcp,
        safeMode: config.safeMode,
        // The plugins (docs/plugins.md): the Web, and those to come.
        plugins,
        // A plugin turned on or off on the Tools screen is a settings record.
        settings: { plugin: (id) => settings.plugin(id), setPlugin: (id, value, invalidKey) => settings.setPlugin(id, value, invalidKey) },
        skills: () => skill.all(),
        notify: notification,
        // Made below: the schedules need the conversations, which need the tools.
        schedule: () => schedule,
        todo: () => todo,
        // The Memory tools: the memories, and the agents by name.
        memory: () => ({
            create: (input, source) => memory.create(input, source),
            update: (id, input, source) => memory.update(id, input, source),
            delete: (id, source) => memory.delete(id, source),
            get: (id) => memory.get(id),
            find: (options) => memory.find(options),
            all: async () => (await memory.list()).memories,
            agents: async (names) => {
                const agents = (await agent.list()).agents;
                const found = names.map((name) => ({ name, agent: agents.find((item) => item.name.toLowerCase() === name.trim().toLowerCase()) }));
                return { ids: found.flatMap((item) => (item.agent ? [item.agent._id] : [])), unknown: found.filter((item) => !item.agent).map((item) => item.name) };
            }
        }),
        // The People tools (docs/hands-free.md, docs/scribe.md): the person model, and hands-free's sessions (to end a conversation), made below.
        people: () => ({
            nameRecent: (name) => person.nameRecent(name),
            named: (name) => person.named(name),
            people: () => person.people(),
            heardLately: (ms) => person.heardLately(ms),
            update: (id, input, by) => person.update(id, input, by),
            merge: (id, into, by) => person.merge(id, into, by),
            dismiss: () => listen.dismiss()
        }),
        // The Transcript tools (docs/scribe.md): searching and reading what was said, and the people by name.
        transcript: () => ({
            search: (query, options) => transcript.search(query, options),
            read: (id, from, to) => transcript.read(id, from, to),
            byDay: (day) => transcript.byDay(day),
            named: (name) => person.named(name),
            startMeeting: (title, by) => transcript.startMeeting(title, by),
            endMeeting: (by) => transcript.endMeeting(by),
            meeting: () => transcript.meeting(),
            lastMeeting: () => transcript.lastMeeting(),
            setMinutes: (id, text, by) => transcript.setMinutes(id, text, by)
        }),
        // The Screen tool (docs/bubble.md, Steps 3 and 5): the places it opens, checked: the to-do lists, a conversation, the
        // plugins on; and a page's action, waited for from the tab that sent the message (the conversation model, made below).
        screen: () => ({
            lists: () => db.assistant.todoList.findAll(),
            conversation: async (id) => {
                const found = await db.assistant.conversation.findOne(id);
                return found ? { title: found.title } : null;
            },
            plugins: () => plugins.ids(),
            act: (conversationId, callId, signal) => conversation.awaitAction(conversationId, callId, signal)
        }),
        // The Scripts tools (docs/scripts.md): the script model, made below.
        script: () => script,
        scriptWait: () => settings.current.script.wait,
        // The History tools (docs/undo.md): the change model, made below.
        change: () => change,
        // The Records tools (docs/records.md): the records model, made below.
        record: () => record,
        // The Form tool (docs/a2ui.md): the conversation model's wait for a form's answer.
        form: () => ({ awaitForm: (conversationId, callId, form, signal) => conversation.awaitForm(conversationId, callId, form, signal) }),
        // The Settings tools (docs/setup-by-talking.md): the settings model, the plugins as the Tools screen sees them (their
        // text in English, from their own catalogs), the Vault's accounts tried, and the engines asked for their models.
        settingsTools: () => ({
            document: () => settings.document() as Record<string, unknown>,
            engines: () => settings.engines(),
            describe: () => settings.describe(),
            issues: () => settings.issues,
            preview: (changes) => settings.preview(changes),
            apply: (changes) => settings.apply(changes),
            plugins: async () => {
                const views = new Map((await tool.list()).providers.filter((provider) => provider.source === 'plugin').map((provider) => [provider.id, provider]));
                return plugins.list().map(({ definition, on }) => {
                    const view = views.get(definition.id);
                    return {
                        id: definition.id,
                        name: definition.name,
                        icon: definition.icon,
                        description: definition.description,
                        setup: definition.setup ?? null,
                        on,
                        status: view?.status ?? (on ? 'failed' : 'off'),
                        error: view?.error ?? null,
                        notices: (view?.notices ?? []).map((notice) => pluginText(notice.key, notice.params) ?? `${notice.key} ${JSON.stringify(notice.params)}`),
                        secrets: (definition.secrets ?? []).map((secret) => {
                            const shown = view?.secrets.find((item) => item.name === secret.name);
                            return {
                                name: secret.name,
                                label: pluginText(secret.label) ?? secret.name,
                                hint: secret.hint ? pluginText(secret.hint) : null,
                                set: shown ? shown.set : null
                            };
                        }),
                        uses: [...(definition.vault?.uses ?? [])]
                    };
                });
            },
            accounts: async () =>
                (await vaultModel.view()).accounts.map((account) => ({
                    name: account.name,
                    email: account.email,
                    uses: account.uses,
                    signIn: account.signIn,
                    needsReconnect: account.needsReconnect
                })),
            vaultLocked: () => vault.locked,
            setSecret: (plugin, name, value) => tool.setSecret(plugin, name, value),
            tryAccounts: async (uses) => {
                const tried = [];
                for (const account of (await vaultModel.view()).accounts) {
                    const own = account.uses.filter((use) => uses.includes(use));
                    if (!own.length) continue;
                    const { id, name, email, fromName, user, provider, servers } = account;
                    tried.push({ name, email, tried: await vaultModel.try({ id, name, email, fromName, user, provider, servers, uses: own }) });
                }
                return tried;
            },
            testEngine: async (id) => {
                const entry = settings.engines().find((item) => item.id === id);
                if (!entry || typeof entry.url !== 'string') return null;
                return engine.testEngine({ settings: { id, kind: entry.kind as never, url: entry.url } });
            }
        }),
        // The Vault tools (docs/setup-by-talking.md): Add account, as System → Vault's, with the servers found by discovery.
        vault: () => ({
            locked: () => vault.locked,
            discover: (email, ispdb) => vaultModel.discover({ email, ispdb }),
            add: (input) => vaultModel.add(input)
        }),
        // The Skill editor tools: the skills, and which tools a skill may need.
        skill: () => ({
            all: () => skill.all(),
            get: (id) => skill.get(id),
            create: (input) => skill.create(input),
            update: (id, input) => skill.update(id, input),
            delete: (id) => skill.delete(id),
            toolNames: async () => (await tool.list()).providers.flatMap((provider) => provider.tools.map((item) => item.name))
        })
    });
    const agent = new AgentModel({ logger: log('Agent'), db, userName: config.auth.user.firstName, builtInTools: () => tool.builtInToolNames() });
    // Every sentence is spoken through it, with the chosen model and voice.
    const voice = new VoiceModel({ logger: log('Voice'), db, dir: config.voiceDir, engines: engine });
    // The files messages carry: sent to the model with them, and deleted with their conversation.
    // The files Jarvis keeps with its Workspace tool, for the Workspace screen: the same folder.
    // Its files' history is in the ledger (docs/ledger-db.md, The workspace's history): an undo or a change outside Jarvis is told to the screens.
    const workspace = new WorkspaceModel({
        logger: log('Workspace'),
        db,
        dir: config.workspaceDir,
        trashDir: config.trashDir,
        settings: initial.workspace.history,
        trash: initial.workspace.trash,
        onFileChange: (path) => event.publish({ type: 'workspace', path })
    });
    const attachment = new AttachmentModel({ logger: log('Attachment'), dir: config.attachmentDir });
    // Hands-free listens with the same speech-to-text model as dictation, and keeps its phrases beside the dictations.
    // Who is speaking: the owner's clips (trained from dictations), and Jarvis's own voice, learned from its speech model.
    // The threshold is hands-free's setting, applied on save.
    const person: PersonModel = new PersonModel({
        logger: log('Person'),
        db,
        dir: config.peopleDir,
        dictationDir: config.dictationDir,
        modelFile: path.join(config.modelsDir, VOICEPRINT_MODEL),
        voice: {
            speak: (text, signal) => voice.speak(text, signal),
            choice: async () => {
                const choice = await db.ai.voiceChoice.get();
                return { voice: choice.voice, model: choice.model };
            }
        },
        threshold: () => listen.current.speakerThreshold,
        // A change, on the screen or by voice, is told to the open screens, which reload.
        onChange: () => event.publish({ type: 'person' })
    });
    // Jarvis as a scribe: every phrase heard and every sentence of a reply, a day's transcript at a time, names as they are now.
    // A line is told to the open screens as it is added.
    const transcript = new TranscriptModel({
        logger: log('Transcript'),
        db,
        people: person,
        onChange: (id, item) => event.publish({ type: 'transcript', transcript: id, item })
    });
    // Paired phones (and later satellites), their tokens and the APK.
    const device = new DeviceModel({ logger: log('Device'), db, androidDir: config.androidDir, address: publicAddress(config), onChange: () => event.publish({ type: 'device' }) });
    // Streams to the speech-to-text model chosen on the voice model, on its engine; a messenger's voice notes are heard with it.
    const dictation = new DictationModel({ logger: log('Dictation'), dir: config.dictationDir, engines: engine, voice });
    const listen = new ListenModel({
        logger: log('Listen'),
        dir: config.dictationDir,
        engines: engine,
        voice,
        settings: initial.listen,
        people: person,
        scribe: transcript,
        // A paired device's voice turn is the server's (docs/android.md): its requests go to the last conversation opened,
        // the reply is spoken with the chosen voice and sent on its socket, and shown live on the open screens.
        devices: {
            device: (id) => db.ai.device.findOne(id),
            seen: (id, app) => device.seen(id, app),
            appVersion: async () => {
                const app = await device.appInfo();
                return app.available ? app.version : null;
            },
            conversations: () => conversation,
            say: (text, signal, cache) => voice.words(text, signal, cache),
            publish: (reply) => event.publish({ type: 'reply', ...reply }),
            // The workspace images its messages show, pushed on its socket (docs/android.md, Images).
            images: workspace,
            alerts: android
        }
    });
    const backup = new BackupModel({
        config: config.backup,
        dataDir: config.dataDir,
        dbFile: config.dbFile,
        origin: { env: config.env, domain: config.domain, address: hostAddress(), port: config.port },
        logger: log('Backup'),
        // First the database lets go of what it no longer wants (each night), and the plugins write what belongs in the
        // zip: the browser's sign-ins (docs/browser.md, Backups).
        beforeRun: async () => {
            await db.compactIfWorthIt().catch((error: unknown) => log('Backup').warn({ err: error }, 'The database could not be compacted; backing up as it is.'));
            await plugins.beforeBackup();
        },
        // The database goes in the zip as one moment, written by the database itself in its line of writes.
        snapshot: (target) => db.snapshot(target)
    });
    // Replies come from the conversation's agent and model (or the defaults), on its engine.
    /** The secrets typed in forms that the filter knows, oldest first. */
    const formSecrets: string[] = [];
    const conversation = new ConversationModel({
        logger: log('Conversation'),
        db,
        responder: new EngineResponder(engine, agent, attachment, tool, memory),
        checkAgent: (id) => agent.get(id),
        speaker: voice,
        attachments: attachment,
        // A secret typed in a tool's form (docs/a2ui.md, Secrets): the filter learns it before the tool runs, so no
        // result or log line holds it. The latest `FORM_SECRETS_KEPT` are kept while the server runs.
        learnSecret: (key, name, value) => {
            if (!filter) return;
            filter.set(key, name, [value], 'a form');
            formSecrets.push(key);
            while (formSecrets.length > FORM_SECRETS_KEPT) filter.remove(formSecrets.shift()!);
        },
        // The conversation opened last is shared by every screen and device: they follow it.
        onLastOpened: (id) => {
            event.publish({ type: 'lastConversation', conversation: id });
            listen.conversationChanged();
        }
    });
    // Timers and alarms ring through the notifications; a task runs as a reply in its conversation.
    // Every change is told to the open screens, which reload.
    const todo = new TodoModel({
        logger: log('Todo'),
        db,
        onChange: () => event.publish({ type: 'todo' }),
        // The stages are a setting (docs/todos.md, Stages): checked by the settings, written with the to-dos they held.
        saveSettings: (section, todos) => settings.setSection('todo', section, 'api.todo.stagesInvalid', (value) => db.assistant.todo.setStages(value, todos))
    });
    // Records keeps no state: the change events name its collections, and the screens reload (docs/records.md).
    // The views a collection is used by, told by the view model (made just after: it runs its sources through this one).
    const record: RecordModel = new RecordModel({ logger: log('Record'), db, views: (collection) => view.usedBy(collection) });
    // Saved views keep no state either: a view's change, or its collections', is a change event the open view follows.
    const view = new ViewModel({ logger: log('View'), db, record });
    const schedule = new ScheduleModel({
        logger: log('Schedule'),
        db,
        notifier: notification,
        tasks: conversation,
        // A script schedule runs a saved script (docs/scripts.md, On a schedule): the script model, made below.
        scripts: () => script,
        settings: initial.schedule,
        onChange: () => {
            event.publish({ type: 'schedule' });
            // The phones set the timers and alarms coming ahead: they are sent them again when they change.
            if (channelsOn.has(android)) android.refresh();
        }
    });
    // Scripts and commands (docs/scripts.md): in the sandbox; the switches as the Tools screen has them; a run handed to the
    // background notifies; a run's changes are told to the screens as the Workspace tools' are; a deleted script's schedules go.
    const script: ScriptModel = new ScriptModel({
        logger: log('Script'),
        db,
        workspaceDir: config.workspaceDir,
        settings: { ...initial.script, dir: config.scriptDir },
        notifier: notification,
        filter: (text: string) => filter?.apply(text) ?? text,
        switches: async () => {
            const effects = await db.assistant.toolEffects.get();
            const off = await db.assistant.toolProvider.findOff();
            return { external: effects.external, destructive: effects.destructive, provider: !off.includes('scripts') };
        },
        cancelSchedule: async (id) => {
            await schedule.delete(id);
        },
        onChange: () => event.publish({ type: 'script' }),
        onFileChange: (path) => event.publish({ type: 'workspace', path })
    });
    const vaultModel: VaultModel = new VaultModel({ logger: log('Vault'), vault, plugins: () => plugins, onChange: () => event.publish({ type: 'vault' }) });
    // System → Configuration: the config file, how Jarvis starts. It applies at the next start.
    const configModel: ConfigModel = new ConfigModel({ file: config.file, dir: config.backup.configDir, logger: log('Config') });
    const gateway = new GatewayModel({ config: initial.ai.gateway, engines: engine, logger: log('Gateway') });

    // System → History (docs/undo.md): each change told to the screens (History reloads), and after an undo, a redo or a
    // version put back, the screens showing its records read them again.
    const change = new ChangeModel({
        logger: log('Change'),
        db,
        mask: loadMask(CHANGE_MASK),
        onChange: ({ id, collections, followed }) => {
            event.publish({ type: 'change', change: id, collections });
            if (!followed) return;
            const told = new Set<string>();
            for (const collection of collections) {
                const screen = SCREEN_EVENTS[collection];
                if (!screen || told.has(screen.type)) continue;
                told.add(screen.type);
                event.publish(screen);
            }
        }
    });

    // Each part of the settings to the models that use it: at load, then at once on each change (docs/settings.md).
    settings.onChange('ai', async (ai) => {
        await engine.applySettings(ai);
        gateway.applySettings(ai.gateway);
    });
    settings.onChange('memory', (value) => memory.applySettings(value));
    settings.onChange('todo', (value) => todo.applySettings(value));
    // The files' history (docs/ledger-db.md, The workspace's history): what is versioned, and the days its collection keeps.
    settings.onChange('workspace', async (value) => {
        workspace.applySettings(value.history, value.trash);
        await db.workspace.setDays(value.history.days);
    });
    settings.onChange('listen', (value) => listen.applySettings(value));
    settings.onChange('schedule', (value) => schedule.applySettings(value));
    settings.onChange('script', (value) => script.applySettings(value));
    settings.onChange('tools', (value) => tool.applyMcp(value.mcp));
    // An engine whose kind a plugin brings is used only while that plugin is on (docs/engine-plugins.md).
    settings.onChange('plugins', async (value) => {
        await engine.applyPlugins(pluginsOn(value));
        await tool.applyPlugins(value);
    });
    settings.onChange('vault', (value) => vaultModel.applySettings({ lockAfterMs: value.lockAfter, google: settings.current.accounts.google }));
    settings.onChange('accounts', (value) => vaultModel.applySettings({ lockAfterMs: settings.current.vault.lockAfter, google: value.google }));
    settings.onChange('notification', async (value) => {
        notification.applyRepeat(value.repeat);
        for (const [channel, on] of [
            [screenChannel, value.screen.enabled],
            [android, value.android.enabled]
        ] as const) {
            if (on && !channelsOn.has(channel)) {
                channelsOn.add(channel);
                notification.addChannel(channel);
            } else if (!on && channelsOn.has(channel)) {
                channelsOn.delete(channel);
                await notification.removeChannel(channel);
            }
        }
    });

    return {
        settings,
        system,
        plugins,
        auth: new AuthModel({ config: config.auth, logger: log('Auth'), db }),
        // It reads the log, it doesn't write to it: any logger of the tree reads the root's buffer and files.
        log: new LogModel({ logger: rootLogger, log: config.log }),
        debug,
        backup,
        maintenance: new MaintenanceModel({ logger: log('Maintenance'), config, backup, system, engines: () => engine.processes(), database: db }),
        monitor: new MonitorModel({ logger: log('Monitor'), diskPath: config.dataDir }),
        config: configModel,
        conversation,
        agent,
        engine,
        voice,
        reading: new ReadingModel({ logger: log('Reading'), db }),
        workspace,
        attachment,
        dictation,
        listen,
        person,
        gateway,
        tool,
        skill,
        memory,
        notification,
        schedule,
        script,
        event,
        todo,
        record,
        view,
        transcript,
        vault: vaultModel,
        device,
        messenger,
        change
    };
}
