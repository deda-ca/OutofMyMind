import z from 'zod';
import { defineCollection } from '@jarvis/ledger-db';

import {
    AgentSchema,
    AudioPresetSchema,
    ConversationMessageSchema,
    ConversationSchema,
    CryptoKeySchema,
    DeviceSchema,
    EngineIdSchema,
    EngineRunSchema,
    IdSchema,
    LlamaPresetStoredSchema,
    MemorySchema,
    NotificationSchema,
    PersonSchema,
    ReadingSchema,
    ScheduleSchema,
    ScribeStateSchema,
    ScriptFolderSchema,
    ScriptRecordSchema,
    ScriptRuleSchema,
    ScriptRunSchema,
    SessionSchema,
    SkillSchema,
    TodoListSchema,
    TodoSchema,
    ToolEffectsSchema,
    ToolStateSchema,
    TranscriptRowSchema,
    TranscriptSchema,
    UserSchema,
    ViewSchema,
    VaultAccountSchema,
    VaultApiKeySchema,
    VaultKeySchema,
    VoiceChoiceSchema,
    VoiceClipSchema,
    WorkspaceFileSchema,
    WorkspaceTrashSchema
} from '../types/index.ts';

/**
 * The collections Jarvis keeps in `db.ledger` (docs/database.md, The collections). Each is declared once, here, with its
 * record's zod schema from `types/` (its only definition), its history rule, and whether a record that can't be read
 * stops the start (`strict`).
 *
 * A schema's shape changed: raise its `version` (and add a migration unless the change is a field with a default). The
 * test in `tests/db-schemas.test.ts` compares each with its snapshot and says so.
 *
 * History `none`: the server's own records, or ones that change too often, or hold secrets whose old versions must not
 * stay (the password hash, the signing keys, the Vault's). Undo passes over them.
 */

/** A setting with one value: a record per key, its value checked by its own schema. Missing: the default the query gives. */
export const SettingSchema = z.discriminatedUnion('key', [
    z.object({ key: z.literal('voiceChoice'), value: VoiceChoiceSchema }),
    z.object({ key: z.literal('toolEffects'), value: ToolEffectsSchema }),
    z.object({ key: z.literal('toolProvidersOff'), value: z.array(z.string()) }),
    z.object({ key: z.literal('sharedPrompt'), value: z.string() }),
    z.object({ key: z.literal('scribe'), value: ScribeStateSchema })
]);
export type Setting = z.output<typeof SettingSchema>;
export type SettingKey = Setting['key'];
export type SettingValue<K extends SettingKey> = Extract<Setting, { key: K }>['value'];

/**
 * The settings set in the app (docs/settings.md): a section's value as written, in the shape the section's schema takes in
 * (`"5min"`, not milliseconds). The section's own schema checks it in the settings model, on write and on read, so a
 * section that can't be read falls back to its defaults instead of stopping a start.
 */
export const SETTING_SECTIONS = ['ai', 'notification', 'schedule', 'script', 'memory', 'listen', 'tools', 'vault', 'accounts', 'workspace', 'todo'] as const;
export type SettingSection = (typeof SETTING_SECTIONS)[number];

export const SettingSectionSchema = z.object({ _id: IdSchema, key: z.enum(SETTING_SECTIONS), value: z.record(z.string(), z.json()) });
export type SettingSectionRecord = z.output<typeof SettingSectionSchema>;

/** An engine (docs/engines.md), by its id, as written; the list's order is the records' (`_id`). */
export const EngineSettingSchema = z.object({ _id: IdSchema, id: EngineIdSchema, entry: z.record(z.string(), z.json()) });
export type EngineSettingRecord = z.output<typeof EngineSettingSchema>;

/** A plugin's settings (docs/plugins.md), by its id, as written: `enabled` and its own. */
export const PluginSettingSchema = z.object({ _id: IdSchema, plugin: z.string().min(1), value: z.record(z.string(), z.json()) });
export type PluginSettingRecord = z.output<typeof PluginSettingSchema>;

/**
 * A conversation (docs/conversations.md) without its messages: what the list shows, and what a rename, a pin or a model
 * change changes. Its messages are records of their own, so a new message writes only itself.
 */
export const ConversationRecordSchema = ConversationSchema.omit({ messages: true });
export type ConversationRecord = z.output<typeof ConversationRecordSchema>;

/**
 * A message, with its conversation (the parent, `p` in the header) and its place in it, from 0. The place is kept, not
 * read from the ids or times: a message said while a reply was being written can be saved after it with an earlier id.
 */
export const MessageRecordSchema = ConversationMessageSchema.extend({ conversationId: IdSchema, position: z.int().nonnegative() });
export type MessageRecord = z.output<typeof MessageRecordSchema>;

/** A text to read aloud (docs/reading.md). Where reading stopped is not kept here: the reading model holds it in memory. */
export const ReadingRecordSchema = ReadingSchema.omit({ sentence: true });
export type ReadingRecord = z.output<typeof ReadingRecordSchema>;

/** A transcript (docs/scribe.md) without what each line changes: those are its tally, a record with no history. */
export const TranscriptRecordSchema = TranscriptSchema.omit({ lines: true, endedAt: true, people: true });
export type TranscriptRecord = z.output<typeof TranscriptRecordSchema>;

/** A transcript's counts, which a line changes: its `_id` is the transcript's. Written in the same change as the line. */
export const TranscriptTallySchema = TranscriptSchema.pick({ _id: true, lines: true, endedAt: true, people: true });
export type TranscriptTally = z.output<typeof TranscriptTallySchema>;

/** A row of a transcript (a line, a mark, a meeting, a speaker changed), with its transcript; in order by `_id`. */
export const TranscriptRowRecordSchema = z.object({ _id: IdSchema, transcriptId: IdSchema, row: TranscriptRowSchema });
export type TranscriptRowRecord = z.output<typeof TranscriptRowRecordSchema>;

/** What the server notes for itself and changes all the time: no history. */
export const StateSchema = z.discriminatedUnion('key', [z.object({ key: z.literal('lastConversation'), value: IdSchema.nullable() })]);
export type State = z.output<typeof StateSchema>;

/** A plugin's value (docs/plugins.md): by plugin id and key, as JSON. */
export const PluginValueSchema = z.object({ plugin: z.string().min(1), key: z.string().min(1), value: z.json() });
export type PluginValue = z.output<typeof PluginValueSchema>;

export const Users = defineCollection({ name: 'auth.user', schema: UserSchema, history: 'none', strict: true });
export const Keys = defineCollection({ name: 'auth.key', schema: CryptoKeySchema, history: 'none', strict: true });
export const Sessions = defineCollection({ name: 'auth.session', schema: SessionSchema, history: 'none', strict: true });

export const EngineRuns = defineCollection({ name: 'ai.engineRun', schema: EngineRunSchema, history: 'none' });
export const Presets = defineCollection({ name: 'ai.preset', schema: LlamaPresetStoredSchema });
export const AudioPresets = defineCollection({ name: 'ai.audioPreset', schema: AudioPresetSchema });
export const VoiceClips = defineCollection({ name: 'ai.voiceClip', schema: VoiceClipSchema });
export const People = defineCollection({ name: 'ai.person', schema: PersonSchema });
export const Devices = defineCollection({ name: 'ai.device', schema: DeviceSchema, history: 'none' });

export const Agents = defineCollection({ name: 'assistant.agent', schema: AgentSchema });
export const Skills = defineCollection({ name: 'assistant.skill', schema: SkillSchema });
/**
 * Memories (docs/memory.md): each change a version, kept for ever, its who and why in the change's meta. Version 2 dropped
 * the `history` array the record carried; the owner's file was carried over by a one-off conversion, not a migration.
 */
export const Memories = defineCollection({ name: 'assistant.memory', schema: MemorySchema, version: 2 });
export const Schedules = defineCollection({ name: 'assistant.schedule', schema: ScheduleSchema });
/**
 * To-do lists and their to-dos (docs/todos.md). Version 2 added a list's `order` and a to-do's stage, estimate and
 * `order` (Stages and the Now board), each with a default: no migration step, the records go on as they are.
 */
export const TodoLists = defineCollection({ name: 'assistant.todoList', schema: TodoListSchema, version: 2 });
export const Todos = defineCollection({ name: 'assistant.todo', schema: TodoSchema, version: 2, parent: { field: 'listId', collection: 'assistant.todoList' } });
export const ToolStates = defineCollection({ name: 'assistant.toolState', schema: ToolStateSchema });
export const Notifications = defineCollection({ name: 'assistant.notification', schema: NotificationSchema, history: 'none' });
export const Scripts = defineCollection({ name: 'assistant.script', schema: ScriptRecordSchema });
export const ScriptRuns = defineCollection({ name: 'assistant.scriptRun', schema: ScriptRunSchema, history: 'none' });
export const ScriptRules = defineCollection({ name: 'assistant.scriptRule', schema: ScriptRuleSchema });
export const ScriptFolders = defineCollection({ name: 'assistant.scriptFolder', schema: ScriptFolderSchema });
export const Conversations = defineCollection({ name: 'assistant.conversation', schema: ConversationRecordSchema });
/**
 * Messages: version 2 added `messenger`, optional, so no migration step: the records go on as they are (docs/messengers.md).
 * Version 3 added a call's `form` and `approval.secret`, and a user's message's `form` (docs/a2ui.md), all optional: no step either.
 */
export const Messages = defineCollection({
    name: 'assistant.message',
    schema: MessageRecordSchema,
    version: 3,
    load: 'demand',
    parent: { field: 'conversationId', collection: 'assistant.conversation' }
});
export const Transcripts = defineCollection({ name: 'assistant.transcript', schema: TranscriptRecordSchema });
export const TranscriptTallies = defineCollection({ name: 'assistant.transcriptTally', schema: TranscriptTallySchema, history: 'none' });
export const TranscriptRows = defineCollection({
    name: 'assistant.transcriptRow',
    schema: TranscriptRowRecordSchema,
    history: 'none',
    load: 'demand',
    parent: { field: 'transcriptId', collection: 'assistant.transcript' }
});
/** Saved views (docs/a2ui.md, Saved views): few and small, kept for ever, so each edit is a version undone like any. */
export const Views = defineCollection({ name: 'assistant.view', schema: ViewSchema });
export const Readings = defineCollection({ name: 'app.reading', schema: ReadingRecordSchema, load: 'demand' });

/**
 * The workspace's files (docs/ledger-db.md, The workspace's history): a record per file, its versions kept for the days
 * set in the settings (`workspace.history.days`, set at run time over these 90), read when asked for. Its content apart,
 * in `workspace.content`: a bytes body written once, the same bytes stored once, kept while a version of a file points
 * to it (`keptBy`), and never undone (a file's version points at it again).
 */
export const WorkspaceFiles = defineCollection({ name: 'workspace.file', schema: WorkspaceFileSchema, history: { days: 90 }, load: 'demand' });
export const WorkspaceContents = defineCollection<Uint8Array>({ name: 'workspace.content', history: 'none', load: 'demand', keptBy: { collection: 'workspace.file', field: 'content' } });
/**
 * The files moved to the trash (docs/workspace.md, Trash): one record each, while it is in `system/trash/`. No history:
 * the file's record (deleted in the same change) carries the undo.
 */
export const WorkspaceTrash = defineCollection({ name: 'workspace.trash', schema: WorkspaceTrashSchema, history: 'none' });

export const VaultKeys = defineCollection({ name: 'vault.key', schema: VaultKeySchema, history: 'none', strict: true });
export const VaultAccounts = defineCollection({ name: 'vault.account', schema: VaultAccountSchema, history: 'none', strict: true });
export const VaultApiKeys = defineCollection({ name: 'vault.apiKey', schema: VaultApiKeySchema, history: 'none', strict: true });

export const Settings = defineCollection({ name: 'settings', schema: SettingSchema });
export const States = defineCollection({ name: 'state', schema: StateSchema, history: 'none' });
export const PluginValues = defineCollection({ name: 'plugin.value', schema: PluginValueSchema, history: 'none' });
/**
 * Version 2 added the `workspace` section (docs/ledger-db.md, The workspace's history), and version 3 the `todo`
 * section (the to-do stages, docs/todos.md): each a key more, so no migration step.
 */
export const SettingSections = defineCollection({ name: 'settings.section', schema: SettingSectionSchema, version: 3 });
export const EngineSettings = defineCollection({ name: 'settings.engine', schema: EngineSettingSchema });
export const PluginSettings = defineCollection({ name: 'settings.plugin', schema: PluginSettingSchema });

/** Every collection, as `LedgerDB.open` takes them. */
export const COLLECTIONS = [
    Users,
    Keys,
    Sessions,
    EngineRuns,
    Presets,
    AudioPresets,
    VoiceClips,
    People,
    Devices,
    Agents,
    Skills,
    Memories,
    Schedules,
    TodoLists,
    Todos,
    ToolStates,
    Notifications,
    Scripts,
    ScriptRuns,
    ScriptRules,
    ScriptFolders,
    Conversations,
    Messages,
    Transcripts,
    TranscriptTallies,
    TranscriptRows,
    Views,
    Readings,
    WorkspaceFiles,
    WorkspaceContents,
    WorkspaceTrash,
    VaultKeys,
    VaultAccounts,
    VaultApiKeys,
    Settings,
    States,
    PluginValues,
    SettingSections,
    EngineSettings,
    PluginSettings
];
