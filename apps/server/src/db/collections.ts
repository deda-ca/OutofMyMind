import z from 'zod';
import { defineCollection } from '@jarvis/ledger-db';

import {
    AgentSchema,
    AudioPresetSchema,
    CryptoKeySchema,
    DeviceSchema,
    EngineIdSchema,
    EngineRunSchema,
    IdSchema,
    LlamaPresetStoredSchema,
    MemorySchema,
    NotificationSchema,
    PersonSchema,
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
    UserSchema,
    VaultAccountSchema,
    VaultApiKeySchema,
    VaultKeySchema,
    VoiceChoiceSchema,
    VoiceClipSchema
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
export const SETTING_SECTIONS = ['ai', 'notification', 'schedule', 'script', 'memory', 'listen', 'tools', 'vault', 'accounts'] as const;
export type SettingSection = (typeof SETTING_SECTIONS)[number];

export const SettingSectionSchema = z.object({ _id: IdSchema, key: z.enum(SETTING_SECTIONS), value: z.record(z.string(), z.json()) });
export type SettingSectionRecord = z.output<typeof SettingSectionSchema>;

/** An engine (docs/engines.md), by its id, as written; the list's order is the records' (`_id`). */
export const EngineSettingSchema = z.object({ _id: IdSchema, id: EngineIdSchema, entry: z.record(z.string(), z.json()) });
export type EngineSettingRecord = z.output<typeof EngineSettingSchema>;

/** A module's settings (docs/modules.md), by its id, as written: `enabled` and its own. */
export const ModuleSettingSchema = z.object({ _id: IdSchema, module: z.string().min(1), value: z.record(z.string(), z.json()) });
export type ModuleSettingRecord = z.output<typeof ModuleSettingSchema>;

/** What the server notes for itself and changes all the time: no history. */
export const StateSchema = z.discriminatedUnion('key', [z.object({ key: z.literal('lastConversation'), value: IdSchema.nullable() })]);
export type State = z.output<typeof StateSchema>;

/** A module's value (docs/modules.md): by module id and key, as JSON. */
export const ModuleValueSchema = z.object({ module: z.string().min(1), key: z.string().min(1), value: z.json() });
export type ModuleValue = z.output<typeof ModuleValueSchema>;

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
export const Memories = defineCollection({ name: 'assistant.memory', schema: MemorySchema });
export const Schedules = defineCollection({ name: 'assistant.schedule', schema: ScheduleSchema });
export const TodoLists = defineCollection({ name: 'assistant.todoList', schema: TodoListSchema });
export const Todos = defineCollection({ name: 'assistant.todo', schema: TodoSchema, parent: { field: 'listId', collection: 'assistant.todoList' } });
export const ToolStates = defineCollection({ name: 'assistant.toolState', schema: ToolStateSchema });
export const Notifications = defineCollection({ name: 'assistant.notification', schema: NotificationSchema, history: 'none' });
export const Scripts = defineCollection({ name: 'assistant.script', schema: ScriptRecordSchema });
export const ScriptRuns = defineCollection({ name: 'assistant.scriptRun', schema: ScriptRunSchema, history: 'none' });
export const ScriptRules = defineCollection({ name: 'assistant.scriptRule', schema: ScriptRuleSchema });
export const ScriptFolders = defineCollection({ name: 'assistant.scriptFolder', schema: ScriptFolderSchema });

export const VaultKeys = defineCollection({ name: 'vault.key', schema: VaultKeySchema, history: 'none', strict: true });
export const VaultAccounts = defineCollection({ name: 'vault.account', schema: VaultAccountSchema, history: 'none', strict: true });
export const VaultApiKeys = defineCollection({ name: 'vault.apiKey', schema: VaultApiKeySchema, history: 'none', strict: true });

export const Settings = defineCollection({ name: 'settings', schema: SettingSchema });
export const States = defineCollection({ name: 'state', schema: StateSchema, history: 'none' });
export const ModuleValues = defineCollection({ name: 'modules.value', schema: ModuleValueSchema, history: 'none' });
export const SettingSections = defineCollection({ name: 'settings.section', schema: SettingSectionSchema });
export const EngineSettings = defineCollection({ name: 'settings.engine', schema: EngineSettingSchema });
export const ModuleSettings = defineCollection({ name: 'settings.module', schema: ModuleSettingSchema });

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
    VaultKeys,
    VaultAccounts,
    VaultApiKeys,
    Settings,
    States,
    ModuleValues,
    SettingSections,
    EngineSettings,
    ModuleSettings
];
