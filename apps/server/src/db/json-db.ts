import path from 'node:path';
import z from 'zod';

import { initIdGenerator, type Logger } from '../utility/index.ts';
import {
    LegacyAccountSchema,
    VaultAccountSchema,
    VaultApiKeySchema,
    VaultKeySchema,
    type LegacyAccount,
    type VaultAccountRecord,
    type VaultApiKeyRecord,
    type VaultKeyRecord,
    AgentSchema,
    AudioPresetSchema,
    ConversationSchema,
    CryptoKeySchema,
    EngineRunSchema,
    LlamaPresetStoredSchema,
    MemorySchema,
    NotificationSchema,
    ScheduleSchema,
    ScriptFolderSchema,
    ScriptRecordSchema,
    ScriptRuleSchema,
    ScriptRunSchema,
    TodoListSchema,
    TodoSchema,
    ReadingSchema,
    SessionSchema,
    SkillSchema,
    ToolEffectsSchema,
    ToolStateSchema,
    DEFAULT_TOOL_EFFECTS,
    UserSchema,
    VoiceChoiceSchema,
    VoiceClipSchema,
    PersonSchema,
    DeviceSchema,
    IdSchema,
    ScribeStateSchema,
    TranscriptRowSchema,
    TranscriptSchema,
    summarizeConversation,
    summarizeReading,
    type Agent,
    type Conversation,
    type AudioPreset,
    type ConversationChange,
    type ConversationMessage,
    type ConversationSummary,
    type CryptoKey,
    type EngineRun,
    type LlamaPreset,
    type Memory,
    type Notification,
    type Schedule,
    type ScriptFolder,
    type ScriptRecord,
    type ScriptRule,
    type ScriptRun,
    type Todo,
    type TodoList,
    normalizePreset,
    type Id,
    type Reading,
    type ReadingSummary,
    type Session,
    type Skill,
    type ToolEffects,
    type ToolState,
    type User,
    type VoiceChoice,
    type VoiceClip,
    type Person,
    type Device,
    type ScribeState,
    type Transcript,
    type TranscriptRow
} from '../types/index.ts';
import { JsonFile } from './json-file.ts';
import { JsonlFile } from './jsonl-file.ts';
import { FileCollection } from './file-collection.ts';

/**
 * A skill as a file from before its templates went into its instructions holds it (docs/skills.md): `connect()` moves
 * them in.
 */
const StoredSkillSchema = SkillSchema.extend({ templates: z.array(z.object({ name: z.string(), content: z.string() })).optional() });

/**
 * Everything in `db.json`, built from the records' own schemas in `types/`. Those schemas do the conversions: an `IsoDate`
 * field is a `Date` in memory and an ISO string in the file, through `decode` on load and `encode` on write.
 *
 * New data: add its schema here with a `.default(...)`, so an older file still loads. If a change can't be backward
 * compatible, bump `version` and migrate in `connect()`.
 */
const DbDataSchema = z.object({
    version: z.literal(1),
    /** The one user; null until the server creates it from the config. */
    user: UserSchema.nullable(),
    /** The signing keys. The newest signs; the rest only verify. */
    keys: z.array(CryptoKeySchema),
    /** The sign-ins that haven't expired. Absent in a file from before sessions were kept. */
    sessions: z.array(SessionSchema).default([]),
    /**
     * The AI engines Jarvis started and that may still run, so a later start takes them back (docs/engines.md), their
     * presets, and the speech model and voice chosen to speak with (docs/voices.md) and the model to listen with (docs/dictation.md).
     */
    ai: z
        .object({
            engines: z.array(EngineRunSchema),
            presets: z.array(LlamaPresetStoredSchema).default([]),
            audioPresets: z.array(AudioPresetSchema).default([]),
            voiceChoice: VoiceChoiceSchema.default({ model: null, voice: null, speed: 1, stt: null }),
            /** The clips of known voices, matched against to tell who is speaking (docs/hands-free.md); none is deleted. */
            voiceClips: z.array(VoiceClipSchema).default([]),
            /** The people Jarvis knows by voice, other than the owner (docs/hands-free.md); none is deleted. */
            people: z.array(PersonSchema).default([]),
            /** The paired devices: phones, and later satellites (docs/devices.md). Their tokens only as hashes. */
            devices: z.array(DeviceSchema).default([])
        })
        .default({ engines: [], presets: [], audioPresets: [], voiceChoice: { model: null, voice: null, speed: 1, stt: null }, voiceClips: [], people: [], devices: [] }),
    /**
     * The assistant's agents and the instructions they share (docs/agents.md; `sharedPrompt` is null until first set), its
     * skills (docs/skills.md), and what was changed about the tools and the effects' switches (docs/tools.md).
     */
    assistant: z
        .object({
            agents: z.array(AgentSchema),
            sharedPrompt: z.string().nullable(),
            skills: z.array(StoredSkillSchema).default([]),
            toolStates: z.array(ToolStateSchema).default([]),
            toolEffects: ToolEffectsSchema.default({ ...DEFAULT_TOOL_EFFECTS }),
            /** The ids of the providers turned off as a whole (docs/tools.md, Data). */
            toolProvidersOff: z.array(z.string()).default([]),
            /** The notifications sent to the owner, the most recent (docs/notifications.md). */
            notifications: z.array(NotificationSchema).default([]),
            /** The timers, alarms, reminders and tasks (docs/schedules.md). */
            schedules: z.array(ScheduleSchema).default([]),
            /** The to-do lists and their to-dos (docs/todos.md). */
            todoLists: z.array(TodoListSchema).default([]),
            todos: z.array(TodoSchema).default([]),
            /** What Jarvis is told to remember, with each one's history; none is ever deleted (docs/memory.md). */
            memories: z.array(MemorySchema).default([]),
            /** Whether Jarvis is writing the transcripts (docs/scribe.md): off the record until a time, or on. Their list is a file of its own. */
            scribe: ScribeStateSchema.default({ offUntil: null }),
            /** Scripts and commands (docs/scripts.md): when each script was allowed, the runs' records, your rules, and the allowed folders. */
            scripts: z.array(ScriptRecordSchema).default([]),
            scriptRuns: z.array(ScriptRunSchema).default([]),
            scriptRules: z.array(ScriptRuleSchema).default([]),
            scriptFolders: z.array(ScriptFolderSchema).default([]),
            /** The conversation opened last, on any screen or device (docs/conversations.md, The last conversation opened); null: New, or none yet. */
            lastConversation: IdSchema.nullable().default(null)
        })
        .default({
            agents: [],
            sharedPrompt: null,
            skills: [],
            toolStates: [],
            toolEffects: { ...DEFAULT_TOOL_EFFECTS },
            toolProvidersOff: [],
            notifications: [],
            schedules: [],
            todoLists: [],
            todos: [],
            memories: [],
            scribe: { offUntil: null },
            scripts: [],
            scriptRuns: [],
            scriptRules: [],
            scriptFolders: [],
            lastConversation: null
        }),
    /** Each module's own data (docs/modules.md): by module id, values by key, as the module wrote them. */
    modules: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
    /** The Vault (docs/vault.md): the vault key, wrapped, and the accounts and API keys, their secrets encrypted with it. */
    vault: z.object({ key: VaultKeySchema.nullable(), accounts: z.array(VaultAccountSchema), apiKeys: z.array(VaultApiKeySchema).default([]) }).default({ key: null, accounts: [], apiKeys: [] }),
    /** The connected accounts from before the Vault (docs/accounts.md): moved into the Vault on the first start, then gone. */
    accounts: z.object({ accounts: z.array(LegacyAccountSchema) }).optional()
});

/**
 * The transcripts' list (docs/scribe.md), `<transcriptDir>/index.json`: apart from db.json, because a line said changes
 * it (its count, its end, who was in it), and only this small file is written for that, a few seconds later.
 */
const TranscriptIndexSchema = z.object({ version: z.literal(1), transcripts: z.array(TranscriptSchema) });

/** How long after a line the transcripts' list is written (several lines, one write). A crash loses no line: the counts are checked against the files at start. */
const TRANSCRIPT_INDEX_DELAY_MS = 10_000;

/** The data in memory: dates are `Date`s. */
type DbData = z.infer<typeof DbDataSchema>;

/** What a new `db.json` holds. */
function emptyDb(): DbData {
    return {
        version: 1,
        user: null,
        keys: [],
        sessions: [],
        ai: { engines: [], presets: [], audioPresets: [], voiceChoice: { model: null, voice: null, speed: 1, stt: null }, voiceClips: [], people: [], devices: [] },
        assistant: {
            agents: [],
            sharedPrompt: null,
            skills: [],
            toolStates: [],
            toolEffects: { ...DEFAULT_TOOL_EFFECTS },
            toolProvidersOff: [],
            notifications: [],
            schedules: [],
            todoLists: [],
            todos: [],
            memories: [],
            scribe: { offUntil: null },
            scripts: [],
            scriptRuns: [],
            scriptRules: [],
            scriptFolders: [],
            lastConversation: null
        },
        modules: {},
        vault: { key: null, accounts: [], apiKeys: [] }
    };
}

/** A deep copy, so what goes in or comes out of the database can't be changed from outside it. Keeps `Date`s. */
const copy = <T>(value: T): T => structuredClone(value);

/**
 * The database: one JSON file, `db.json`. All of it is held in memory and every read comes from memory; a change writes the
 * whole file back (to a temporary file renamed over the old one, so a crash mid-write can't leave half a file). There is
 * little in it, so this stays fast.
 *
 * Conversations and texts to read aloud are kept apart, one file each in their own folder (`<id>.json`, through a
 * `FileCollection`), because they grow: only their summaries are in memory, and a change rewrites that one file. A
 * damaged file there is logged and left out, never overwritten, and doesn't stop the server.
 *
 * Queries are grouped by area, then entity, like `db.auth.user.findOne(id)`, and are async so a slower storage could take
 * its place. Records go in and come out as the types in `types/`, and as copies: changing what you got changes nothing
 * stored. A query that changes nothing doesn't write. Models call these queries and never touch the file.
 */
export class JsonDB {
    /** The file. */
    readonly file: string;
    /** The conversations folder: one file per conversation. */
    readonly conversationDir: string;
    /** The texts to read aloud: one file per text. */
    readonly readingDir: string;
    /** The transcripts' lines: one JSON-lines file per transcript (docs/scribe.md). */
    readonly transcriptDir: string;
    /** Each transcript's file, made when first needed, so its appends share one queue. */
    private readonly transcriptFiles = new Map<Id, JsonlFile<typeof TranscriptRowSchema>>();
    /** The transcripts' list, its file, and the write waiting after a line (null: none). */
    private transcripts: Transcript[] = [];
    private readonly transcriptIndex: JsonFile<typeof TranscriptIndexSchema>;
    private transcriptIndexTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly logger: Logger;
    private readonly store: JsonFile<typeof DbDataSchema>;
    private current: DbData = emptyDb();
    private readonly conversations: FileCollection<typeof ConversationSchema, ConversationSummary>;
    private readonly readings: FileCollection<typeof ReadingSchema, ReadingSummary>;

    /** `conversationDir`, `readingDir` and `transcriptDir` default to `conversations`, `readings` and `transcripts` beside the file. */
    constructor(file: string, logger: Logger, options: { conversationDir?: string; readingDir?: string; transcriptDir?: string } = {}) {
        this.file = file;
        this.transcriptDir = options.transcriptDir ?? path.join(path.dirname(file), 'transcripts');
        this.transcriptIndex = new JsonFile(path.join(this.transcriptDir, 'index.json'), TranscriptIndexSchema);
        this.conversationDir = options.conversationDir ?? path.join(path.dirname(file), 'conversations');
        this.readingDir = options.readingDir ?? path.join(path.dirname(file), 'readings');
        this.logger = logger;
        this.store = new JsonFile(file, DbDataSchema);
        this.conversations = new FileCollection({
            dir: this.conversationDir,
            schema: ConversationSchema,
            summarize: summarizeConversation,
            maxId: (conversation) => Math.max(conversation._id, ...conversation.messages.map((message) => message._id)),
            logger,
            noun: 'conversation'
        });
        this.readings = new FileCollection({ dir: this.readingDir, schema: ReadingSchema, summarize: summarizeReading, logger, noun: 'reading' });
    }

    /**
     * Reads the file, or creates it when there is none. A file that can't be read or isn't valid stops the server: it is
     * never overwritten, so nothing in it is lost.
     */
    async connect(): Promise<void> {
        let data: DbData | null;
        try {
            data = await this.store.read();
        } catch (error: unknown) {
            throw new Error(`The database ${(error as Error).message}. It was left as is.`, { cause: error });
        }
        if (data === null) {
            this.logger.info({ file: this.file }, 'No database file; creating it.');
            this.current = emptyDb();
            await this.save();
        } else {
            this.current = data;
            this.logger.debug({ file: this.file }, 'Database loaded.');
            if (moveSkillTemplates(this.current)) {
                this.logger.info({ file: this.file }, 'Moved the skills’ templates into their instructions.');
                await this.save();
            }
        }
        // The transcripts' list: like db.json, a damaged one stops the server and is left as it is.
        try {
            this.transcripts = (await this.transcriptIndex.read())?.transcripts ?? [];
        } catch (error: unknown) {
            throw new Error(`The transcripts' list ${(error as Error).message}. It was left as is.`, { cause: error });
        }
        // Ids continue after the largest stored one, so a clock set back can't reissue one.
        initIdGenerator(
            Math.max(await this.conversations.load(), await this.readings.load(), ...this.transcripts.map((item) => item._id), ...this.current.assistant.scriptRuns.map((item) => item._id))
        );
    }

    /** Waits for the writes in line. Call on shutdown. */
    async disconnect(): Promise<void> {
        if (this.transcriptIndexTimer) await this.saveTranscripts();
        await Promise.all([
            this.store.settled(),
            this.conversations.settled(),
            this.readings.settled(),
            this.transcriptIndex.settled(),
            ...[...this.transcriptFiles.values()].map((file) => file.settled())
        ]);
    }

    /** Sign-in: the user, the signing keys and the sessions. */
    readonly auth = {
        /** The user. There is one. */
        user: {
            findAll: async (): Promise<User[]> => (this.current.user ? [copy(this.current.user)] : []),

            findOne: async (id: Id): Promise<User | null> => (this.current.user?._id === id ? copy(this.current.user) : null),

            /** By email, case-insensitive. */
            findOneByEmail: async (email: string): Promise<User | null> => {
                const user = this.current.user;
                return user != null && user.email.toLowerCase() === email.toLowerCase() ? copy(user) : null;
            },

            /** Throws when there is a user already. */
            insertOne: async (user: User): Promise<Id> => {
                if (this.current.user) throw new Error('There is a user already: this server has one.');
                await this.update((data) => void (data.user = copy(user)));
                return user._id;
            },

            /** Replaces every field except `_id` and `createdAt`; `false` when there is no such user. */
            replaceOne: async (user: User): Promise<boolean> => {
                const stored = this.current.user;
                if (stored?._id !== user._id) return false;
                await this.update((data) => void (data.user = { ...copy(user), _id: stored._id, createdAt: stored.createdAt }));
                return true;
            },

            /** Sets only `lastLoginAt`; `false` when there is no such user. */
            updateLastLoginAt: async (id: Id, lastLoginAt: Date): Promise<boolean> => {
                if (this.current.user?._id !== id) return false;
                await this.update((data) => void (data.user && (data.user.lastLoginAt = new Date(lastLoginAt))));
                return true;
            }
        },

        /** The signing keys. */
        key: {
            findAll: async (): Promise<CryptoKey[]> => copy(this.current.keys),

            insertOne: async (key: CryptoKey): Promise<Id> => {
                await this.update((data) => void data.keys.push(copy(key)));
                return key._id;
            }
        },

        /** The sessions. */
        session: {
            /** The sessions that haven't expired. */
            findAll: async (now: Date = new Date()): Promise<Session[]> => copy(this.current.sessions.filter((session) => session.expireAt > now)),

            insertOne: async (session: Session): Promise<Id> => {
                await this.update((data) => void data.sessions.push(copy(session)));
                return session._id;
            },

            /** `false` when there is no such session. */
            deleteOne: async (id: Id): Promise<boolean> => {
                if (!this.current.sessions.some((session) => session._id === id)) return false;
                await this.update((data) => void (data.sessions = data.sessions.filter((session) => session._id !== id)));
                return true;
            },

            /** Deletes every session except the given one; returns how many. */
            deleteAllExcept: async (keepId: Id): Promise<number> => {
                const count = this.current.sessions.filter((session) => session._id !== keepId).length;
                if (count > 0) await this.update((data) => void (data.sessions = data.sessions.filter((session) => session._id === keepId)));
                return count;
            },

            /** Deletes the sessions that have expired; returns how many. */
            deleteExpired: async (now: Date = new Date()): Promise<number> => {
                const count = this.current.sessions.filter((session) => session.expireAt <= now).length;
                if (count > 0) await this.update((data) => void (data.sessions = data.sessions.filter((session) => session.expireAt > now)));
                return count;
            }
        }
    };

    /** AI: the engines Jarvis started (docs/engines.md). */
    readonly ai = {
        /** The people Jarvis knows by voice (docs/hands-free.md). Nothing is deleted from here: a person's `deletedAt` is set instead. */
        person: {
            /** Every person, deleted ones too, oldest first. */
            findAll: async (): Promise<Person[]> => copy(this.current.ai.people),

            findOne: async (id: Id): Promise<Person | null> => copy(this.current.ai.people.find((person) => person._id === id) ?? null),

            insertOne: async (person: Person): Promise<Id> => {
                if (this.current.ai.people.some((item) => item._id === person._id)) throw new Error(`There is a person ${person._id} already.`);
                await this.update((data) => void data.ai.people.push(copy(person)));
                return person._id;
            },

            /** Replaces a person as a whole (a change appends to their history). `false` when there is no such person. */
            replaceOne: async (person: Person): Promise<boolean> => {
                const at = this.current.ai.people.findIndex((item) => item._id === person._id);
                if (at < 0) return false;
                await this.update((data) => void (data.ai.people[at] = copy(person)));
                return true;
            }
        },

        /** The clips of known voices (docs/hands-free.md, Who is speaking). Nothing is deleted from here: a clip's `deletedAt` is set instead. */
        voiceClip: {
            /** Every clip, removed ones too, oldest first. */
            findAll: async (): Promise<VoiceClip[]> => copy(this.current.ai.voiceClips),

            findOne: async (id: Id): Promise<VoiceClip | null> => copy(this.current.ai.voiceClips.find((clip) => clip._id === id) ?? null),

            insertOne: async (clip: VoiceClip): Promise<Id> => {
                if (this.current.ai.voiceClips.some((item) => item._id === clip._id)) throw new Error(`There is a clip ${clip._id} already.`);
                await this.update((data) => void data.ai.voiceClips.push(copy(clip)));
                return clip._id;
            },

            /** Removes a clip (`deletedAt` set) or restores it (null). `false` when there is no such clip. */
            setDeleted: async (id: Id, deletedAt: Date | null): Promise<boolean> => {
                const at = this.current.ai.voiceClips.findIndex((clip) => clip._id === id);
                if (at < 0) return false;
                if ((this.current.ai.voiceClips[at]!.deletedAt?.getTime() ?? null) === (deletedAt?.getTime() ?? null)) return true;
                await this.update((data) => void (data.ai.voiceClips[at]!.deletedAt = deletedAt));
                return true;
            }
        },
        /** The paired devices (docs/devices.md): their tokens only as hashes. */
        device: {
            /** Every device, oldest first. */
            findAll: async (): Promise<Device[]> => copy(this.current.ai.devices),

            findOne: async (id: Id): Promise<Device | null> => copy(this.current.ai.devices.find((device) => device._id === id) ?? null),

            insertOne: async (device: Device): Promise<Id> => {
                if (this.current.ai.devices.some((item) => item._id === device._id)) throw new Error(`There is a device ${device._id} already.`);
                await this.update((data) => void data.ai.devices.push(copy(device)));
                return device._id;
            },

            /** Renames it; `false` when there is no such device. */
            updateName: async (id: Id, name: string): Promise<boolean> => this.changeDevice(id, (device) => void (device.name = name)),

            /** When its socket opened, and the app version it runs (unchanged when undefined); `false` when there is no such device. */
            updateSeen: async (id: Id, lastSeenAt: Date, app?: string | null): Promise<boolean> =>
                this.changeDevice(id, (device) => {
                    device.lastSeenAt = new Date(lastSeenAt);
                    if (app !== undefined) device.app = app;
                }),

            /** `false` when there is no such device. */
            deleteOne: async (id: Id): Promise<boolean> => {
                if (!this.current.ai.devices.some((device) => device._id === id)) return false;
                await this.update((data) => void (data.ai.devices = data.ai.devices.filter((device) => device._id !== id)));
                return true;
            }
        },

        engine: {
            /** Every recorded engine run. */
            findAll: async (): Promise<EngineRun[]> => copy(this.current.ai.engines),

            /** Records a run, replacing the engine's earlier one. */
            upsertOne: async (run: EngineRun): Promise<void> => {
                await this.update((data) => void (data.ai.engines = [...data.ai.engines.filter((item) => item.id !== run.id), copy(run)]));
            },

            /** Forgets an engine's run; `false` when there was none. */
            deleteOne: async (id: string): Promise<boolean> => {
                if (!this.current.ai.engines.some((item) => item.id === id)) return false;
                await this.update((data) => void (data.ai.engines = data.ai.engines.filter((item) => item.id !== id)));
                return true;
            }
        },

        /** llama.cpp router presets: the models set up on AI → Engines, one per engine. */
        preset: {
            /** An engine's preset; null when it has none yet. A model saved before names and aliases were separate comes back with its old alias as its name. */
            findOne: async (engine: string): Promise<LlamaPreset | null> => {
                const stored = this.current.ai.presets.find((item) => item.engine === engine);
                return stored ? copy(normalizePreset(stored)) : null;
            },

            /** Saves an engine's preset, replacing the one it had. */
            replaceOne: async (preset: LlamaPreset): Promise<void> => {
                await this.update((data) => void (data.ai.presets = [...data.ai.presets.filter((item) => item.engine !== preset.engine), copy(preset)]));
            }
        },

        /** audio.cpp's models: set up on AI → Engines, one list per engine. */
        audioPreset: {
            /** An engine's audio models; null when it has none yet. */
            findOne: async (engine: string): Promise<AudioPreset | null> => {
                const stored = this.current.ai.audioPresets.find((item) => item.engine === engine);
                return stored ? copy(stored) : null;
            },

            /** Saves an engine's audio models, replacing the ones it had. */
            replaceOne: async (preset: AudioPreset): Promise<void> => {
                await this.update((data) => void (data.ai.audioPresets = [...data.ai.audioPresets.filter((item) => item.engine !== preset.engine), copy(preset)]));
            }
        },

        /** The speech model, voice and speed chosen to speak with (docs/voices.md), and the model to listen with; nulls and 1 until chosen. */
        voiceChoice: {
            get: async (): Promise<VoiceChoice> => copy(this.current.ai.voiceChoice),
            set: async (choice: VoiceChoice): Promise<void> => {
                const now = this.current.ai.voiceChoice;
                if (now.model === choice.model && now.voice === choice.voice && now.speed === choice.speed && now.stt === choice.stt) return;
                await this.update((data) => void (data.ai.voiceChoice = { model: choice.model, voice: choice.voice, speed: choice.speed, stt: choice.stt }));
            }
        }
    };

    /** The assistant: its agents (docs/agents.md), and conversations, one file each (docs/conversations.md). */
    readonly assistant = {
        agent: {
            /** Every agent, in no order. */
            findAll: async (): Promise<Agent[]> => copy(this.current.assistant.agents),

            findOne: async (id: Id): Promise<Agent | null> => copy(this.current.assistant.agents.find((agent) => agent._id === id) ?? null),

            insertOne: async (agent: Agent): Promise<Id> => {
                if (this.current.assistant.agents.some((item) => item._id === agent._id)) throw new Error(`There is an agent ${agent._id} already.`);
                await this.update((data) => void data.assistant.agents.push(copy(agent)));
                return agent._id;
            },

            /** Changes an agent's fields; `null` removes its model, effort or temperature. `false` when there is no such agent. */
            update: async (
                id: Id,
                change: Partial<Omit<Agent, '_id' | 'model' | 'effort' | 'temperature'>> & { model?: string | null; effort?: Agent['effort'] | null; temperature?: number | null }
            ): Promise<boolean> => {
                if (!this.current.assistant.agents.some((agent) => agent._id === id)) return false;
                await this.update((data) => {
                    const agent = data.assistant.agents.find((item) => item._id === id)!;
                    const { model, effort, temperature, ...rest } = copy(change);
                    Object.assign(agent, rest);
                    if (model === null) delete agent.model;
                    else if (model !== undefined) agent.model = model;
                    if (effort === null) delete agent.effort;
                    else if (effort !== undefined) agent.effort = effort;
                    if (temperature === null) delete agent.temperature;
                    else if (temperature !== undefined) agent.temperature = temperature;
                });
                return true;
            },

            /** Makes one agent the default, and no other. `false` when there is no such agent. */
            setDefault: async (id: Id): Promise<boolean> => {
                if (!this.current.assistant.agents.some((agent) => agent._id === id)) return false;
                await this.update((data) => {
                    for (const agent of data.assistant.agents) agent.isDefault = agent._id === id;
                });
                return true;
            },

            /** `false` when there is no such agent. */
            deleteOne: async (id: Id): Promise<boolean> => {
                if (!this.current.assistant.agents.some((agent) => agent._id === id)) return false;
                await this.update((data) => {
                    data.assistant.agents = data.assistant.agents.filter((agent) => agent._id !== id);
                    // A memory for this agent only isn't widened to every agent: it is switched off, and says so in its history (docs/memory.md).
                    const now = new Date();
                    for (const memory of data.assistant.memories) {
                        if (!memory.agents.includes(id)) continue;
                        memory.agents = memory.agents.filter((item) => item !== id);
                        if (memory.agents.length === 0) memory.enabled = false;
                        memory.updatedAt = now;
                        const { text, kind, topic, mode, agents, until, enabled } = memory;
                        memory.history.push({ text, kind, topic, mode, agents: [...agents], until, enabled, at: now, action: 'changed', by: 'user', deleted: memory.deletedAt !== null });
                    }
                });
                return true;
            }
        },

        /** The skills (docs/skills.md). */
        skill: {
            /** Every skill, in no order. */
            findAll: async (): Promise<Skill[]> => copy(this.current.assistant.skills),

            findOne: async (id: Id): Promise<Skill | null> => copy(this.current.assistant.skills.find((skill) => skill._id === id) ?? null),

            insertOne: async (skill: Skill): Promise<Id> => {
                if (this.current.assistant.skills.some((item) => item._id === skill._id)) throw new Error(`There is a skill ${skill._id} already.`);
                await this.update((data) => void data.assistant.skills.push(copy(skill)));
                return skill._id;
            },

            /** Changes a skill's fields. `false` when there is no such skill. */
            update: async (id: Id, change: Partial<Omit<Skill, '_id'>>): Promise<boolean> => {
                if (!this.current.assistant.skills.some((skill) => skill._id === id)) return false;
                await this.update(
                    (data) =>
                        void Object.assign(
                            data.assistant.skills.find((item) => item._id === id)!,
                            copy(change)
                        )
                );
                return true;
            },

            /** Deletes a skill, and takes it off every agent that has it. `false` when there is no such skill. */
            deleteOne: async (id: Id): Promise<boolean> => {
                if (!this.current.assistant.skills.some((skill) => skill._id === id)) return false;
                await this.update((data) => {
                    data.assistant.skills = data.assistant.skills.filter((skill) => skill._id !== id);
                    for (const agent of data.assistant.agents) agent.skills = agent.skills.filter((item) => item !== id);
                });
                return true;
            }
        },

        /** What Jarvis is told to remember (docs/memory.md). Nothing is deleted from here: a memory's `deletedAt` is set instead. */
        memory: {
            /** Every memory, deleted ones too, in no order. */
            findAll: async (): Promise<Memory[]> => copy(this.current.assistant.memories),

            findOne: async (id: Id): Promise<Memory | null> => copy(this.current.assistant.memories.find((memory) => memory._id === id) ?? null),

            insertOne: async (memory: Memory): Promise<Id> => {
                if (this.current.assistant.memories.some((item) => item._id === memory._id)) throw new Error(`There is a memory ${memory._id} already.`);
                await this.update((data) => void data.assistant.memories.push(copy(memory)));
                return memory._id;
            },

            /** Replaces a memory as a whole (the model changes it, appending to its history). `false` when there is no such memory. */
            replaceOne: async (memory: Memory): Promise<boolean> => {
                const at = this.current.assistant.memories.findIndex((item) => item._id === memory._id);
                if (at < 0) return false;
                await this.update((data) => void (data.assistant.memories[at] = copy(memory)));
                return true;
            }
        },

        /**
         * The transcripts (docs/scribe.md): the list in `<transcriptDir>/index.json`, each one's lines in
         * `<transcriptDir>/<id>.jsonl`, appended and never rewritten. Nothing is deleted: a transcript's `deletedAt` is set
         * instead.
         */
        transcript: {
            /** Every transcript, deleted ones too, oldest first. */
            findAll: async (): Promise<Transcript[]> => copy(this.transcripts),

            findOne: async (id: Id): Promise<Transcript | null> => copy(this.transcripts.find((item) => item._id === id) ?? null),

            /** Written at once. */
            insertOne: async (transcript: Transcript): Promise<Id> => {
                if (this.transcripts.some((item) => item._id === transcript._id)) throw new Error(`There is a transcript ${transcript._id} already.`);
                TranscriptSchema.encode(transcript);
                this.transcripts.push(copy(transcript));
                await this.saveTranscripts();
                return transcript._id;
            },

            /**
             * Replaces a transcript's record as a whole: written at once, or, `soon` (a line's count, end and people), with
             * the next write, a few seconds later. `false` when there is no such transcript.
             */
            replaceOne: async (transcript: Transcript, options: { soon?: boolean } = {}): Promise<boolean> => {
                const at = this.transcripts.findIndex((item) => item._id === transcript._id);
                if (at < 0) return false;
                TranscriptSchema.encode(transcript);
                this.transcripts[at] = copy(transcript);
                if (!options.soon) await this.saveTranscripts();
                else if (!this.transcriptIndexTimer) {
                    this.transcriptIndexTimer = setTimeout(
                        () => void this.saveTranscripts().catch((error: unknown) => this.logger.error({ err: error }, 'The transcripts’ list could not be written.')),
                        TRANSCRIPT_INDEX_DELAY_MS
                    );
                    this.transcriptIndexTimer.unref();
                }
                return true;
            },

            /** Appends a row to a transcript's file (made when there is none). */
            append: async (id: Id, row: TranscriptRow): Promise<void> => this.transcriptFile(id).append(copy(row)),

            /** A transcript's rows, in order, and how many lines of its file couldn't be read (left as they are). */
            rows: async (id: Id): Promise<{ rows: TranscriptRow[]; bad: number }> => this.transcriptFile(id).read()
        },

        /** Whether Jarvis is writing the transcripts: off the record until a time, or on (docs/scribe.md). */
        scribe: {
            get: async (): Promise<ScribeState> => copy(this.current.assistant.scribe),
            set: async (state: ScribeState): Promise<void> => this.update((data) => void (data.assistant.scribe = copy(state)))
        },

        /** What was changed about each tool (docs/tools.md, Data). A tool with no record has its defaults. */
        toolState: {
            findAll: async (): Promise<ToolState[]> => copy(this.current.assistant.toolStates),
            /** Keeps a tool's state, replacing the one before; one that changes nothing any more is removed. */
            set: async (state: ToolState): Promise<void> => {
                const before = this.current.assistant.toolStates.find((item) => item.name === state.name);
                if (JSON.stringify(before ?? { name: state.name }) === JSON.stringify(state)) return;
                const keep = Object.keys(state).length > 1;
                await this.update((data) => void (data.assistant.toolStates = [...data.assistant.toolStates.filter((item) => item.name !== state.name), ...(keep ? [copy(state)] : [])]));
            }
        },

        /** The effects' switches (docs/tools.md, Effects). */
        toolEffects: {
            get: async (): Promise<ToolEffects> => copy(this.current.assistant.toolEffects),
            set: async (effects: ToolEffects): Promise<void> => {
                const now = this.current.assistant.toolEffects;
                if (now.read === effects.read && now.write === effects.write && now.destructive === effects.destructive && now.external === effects.external) return;
                await this.update((data) => void (data.assistant.toolEffects = { read: effects.read, write: effects.write, destructive: effects.destructive, external: effects.external }));
            }
        },

        /** The providers turned off as a whole (docs/tools.md, Data): the ids; a provider not in it is on. */
        toolProvider: {
            findOff: async (): Promise<string[]> => [...this.current.assistant.toolProvidersOff],
            setOff: async (id: string, off: boolean): Promise<void> => {
                const now = this.current.assistant.toolProvidersOff;
                if (now.includes(id) === off) return;
                await this.update((data) => void (data.assistant.toolProvidersOff = off ? [...now, id] : now.filter((item) => item !== id)));
            }
        },

        /** The notifications sent to the owner (docs/notifications.md). */
        notification: {
            /** Every notification, in the order they were added. */
            findAll: async (): Promise<Notification[]> => copy(this.current.assistant.notifications),

            findOne: async (id: Id): Promise<Notification | null> => copy(this.current.assistant.notifications.find((item) => item._id === id) ?? null),

            /** Adds one; then, past `max`, removes the oldest that are done (never one still sending or waiting). */
            insertOne: async (notification: Notification, max: number): Promise<Id> => {
                if (this.current.assistant.notifications.some((item) => item._id === notification._id)) throw new Error(`There is a notification ${notification._id} already.`);
                await this.update((data) => {
                    const list = [...data.assistant.notifications, copy(notification)];
                    let extra = list.length - max;
                    data.assistant.notifications = list.filter((item) => {
                        if (extra <= 0 || item.status === 'sending' || item.status === 'waiting') return true;
                        extra--;
                        return false;
                    });
                });
                return notification._id;
            },

            /** Replaces every field except `_id` and `createdAt`; `false` when there is no such notification. */
            replaceOne: async (notification: Notification): Promise<boolean> => {
                const at = this.current.assistant.notifications.findIndex((item) => item._id === notification._id);
                if (at < 0) return false;
                await this.update((data) => {
                    const stored = data.assistant.notifications[at]!;
                    data.assistant.notifications[at] = { ...copy(notification), _id: stored._id, createdAt: stored.createdAt };
                });
                return true;
            }
        },

        /** The timers, alarms, reminders and tasks (docs/schedules.md). */
        schedule: {
            /** Every schedule, in the order they were added. */
            findAll: async (): Promise<Schedule[]> => copy(this.current.assistant.schedules),

            findOne: async (id: Id): Promise<Schedule | null> => copy(this.current.assistant.schedules.find((item) => item._id === id) ?? null),

            insertOne: async (schedule: Schedule): Promise<Id> => {
                if (this.current.assistant.schedules.some((item) => item._id === schedule._id)) throw new Error(`There is a schedule ${schedule._id} already.`);
                await this.update((data) => void data.assistant.schedules.push(copy(schedule)));
                return schedule._id;
            },

            /** Replaces every field except `_id` and `createdAt`; `false` when there is no such schedule. */
            replaceOne: async (schedule: Schedule): Promise<boolean> => {
                const at = this.current.assistant.schedules.findIndex((item) => item._id === schedule._id);
                if (at < 0) return false;
                await this.update((data) => {
                    const stored = data.assistant.schedules[at]!;
                    data.assistant.schedules[at] = { ...copy(schedule), _id: stored._id, createdAt: stored.createdAt };
                });
                return true;
            },

            /** `false` when there is no such schedule. */
            deleteOne: async (id: Id): Promise<boolean> => {
                if (!this.current.assistant.schedules.some((item) => item._id === id)) return false;
                await this.update((data) => void (data.assistant.schedules = data.assistant.schedules.filter((item) => item._id !== id)));
                return true;
            }
        },

        /** What is kept about each saved script: when you last allowed it (docs/scripts.md). The scripts are files. */
        script: {
            findAll: async (): Promise<ScriptRecord[]> => copy(this.current.assistant.scripts),

            findOne: async (name: string): Promise<ScriptRecord | null> => copy(this.current.assistant.scripts.find((item) => item.name === name) ?? null),

            /** Adds it, or replaces the one of its name. */
            upsert: async (record: ScriptRecord): Promise<void> => {
                const stored = this.current.assistant.scripts.find((item) => item.name === record.name);
                if (stored && JSON.stringify(ScriptRecordSchema.encode(stored)) === JSON.stringify(ScriptRecordSchema.encode(record))) return;
                await this.update((data) => void (data.assistant.scripts = [...data.assistant.scripts.filter((item) => item.name !== record.name), copy(record)]));
            },

            /** `false` when there is none of that name. */
            deleteOne: async (name: string): Promise<boolean> => {
                if (!this.current.assistant.scripts.some((item) => item.name === name)) return false;
                await this.update((data) => void (data.assistant.scripts = data.assistant.scripts.filter((item) => item.name !== name)));
                return true;
            }
        },

        /** The runs of scripts, commands and one-offs, oldest first (docs/scripts.md, The run's record). */
        scriptRun: {
            findAll: async (): Promise<ScriptRun[]> => copy(this.current.assistant.scriptRuns),

            findOne: async (id: Id): Promise<ScriptRun | null> => copy(this.current.assistant.scriptRuns.find((item) => item._id === id) ?? null),

            insertOne: async (run: ScriptRun): Promise<Id> => {
                if (this.current.assistant.scriptRuns.some((item) => item._id === run._id)) throw new Error(`There is a run ${run._id} already.`);
                await this.update((data) => void data.assistant.scriptRuns.push(copy(run)));
                return run._id;
            },

            /** Replaces every field except `_id`; `false` when there is no such run. */
            replaceOne: async (run: ScriptRun): Promise<boolean> => {
                if (!this.current.assistant.scriptRuns.some((item) => item._id === run._id)) return false;
                await this.update((data) => {
                    const at = data.assistant.scriptRuns.findIndex((item) => item._id === run._id);
                    if (at >= 0) data.assistant.scriptRuns[at] = { ...copy(run), _id: data.assistant.scriptRuns[at]!._id };
                });
                return true;
            },

            /** Deletes these runs; how many there were. */
            deleteMany: async (ids: Id[]): Promise<number> => {
                const gone = new Set(ids);
                const count = this.current.assistant.scriptRuns.filter((item) => gone.has(item._id)).length;
                if (count === 0) return 0;
                await this.update((data) => void (data.assistant.scriptRuns = data.assistant.scriptRuns.filter((item) => !gone.has(item._id))));
                return count;
            }
        },

        /** The rules you gave with Always (docs/scripts.md, The rules). No script or file edit reaches them. */
        scriptRule: {
            findAll: async (): Promise<ScriptRule[]> => copy(this.current.assistant.scriptRules),

            findOne: async (id: Id): Promise<ScriptRule | null> => copy(this.current.assistant.scriptRules.find((item) => item._id === id) ?? null),

            insertOne: async (rule: ScriptRule): Promise<Id> => {
                if (this.current.assistant.scriptRules.some((item) => item._id === rule._id)) throw new Error(`There is a rule ${rule._id} already.`);
                await this.update((data) => void data.assistant.scriptRules.push(copy(rule)));
                return rule._id;
            },

            /** Replaces every field except `_id`; `false` when there is no such rule. */
            replaceOne: async (rule: ScriptRule): Promise<boolean> => {
                if (!this.current.assistant.scriptRules.some((item) => item._id === rule._id)) return false;
                await this.update((data) => {
                    const at = data.assistant.scriptRules.findIndex((item) => item._id === rule._id);
                    if (at >= 0) data.assistant.scriptRules[at] = { ...copy(rule), _id: data.assistant.scriptRules[at]!._id };
                });
                return true;
            },

            /** `false` when there is no such rule. */
            deleteOne: async (id: Id): Promise<boolean> => {
                if (!this.current.assistant.scriptRules.some((item) => item._id === id)) return false;
                await this.update((data) => void (data.assistant.scriptRules = data.assistant.scriptRules.filter((item) => item._id !== id)));
                return true;
            }
        },

        /** The folders scripts and commands may reach (docs/scripts.md, The sandbox folder): only you add to them. */
        scriptFolder: {
            findAll: async (): Promise<ScriptFolder[]> => copy(this.current.assistant.scriptFolders),

            insertOne: async (folder: ScriptFolder): Promise<Id> => {
                if (this.current.assistant.scriptFolders.some((item) => item._id === folder._id || item.path === folder.path)) throw new Error(`There is a folder ${folder.path} already.`);
                await this.update((data) => void data.assistant.scriptFolders.push(copy(folder)));
                return folder._id;
            }
        },

        /** The to-do lists (docs/todos.md). Deleting one deletes its to-dos with it. */
        todoList: {
            /** Every list, in order. */
            findAll: async (): Promise<TodoList[]> => copy(this.current.assistant.todoLists),

            findOne: async (id: Id): Promise<TodoList | null> => copy(this.current.assistant.todoLists.find((item) => item._id === id) ?? null),

            /** Adds a list, and its to-dos (an import) in the same write. */
            insertOne: async (list: TodoList, todos: Todo[] = []): Promise<Id> => {
                if (this.current.assistant.todoLists.some((item) => item._id === list._id)) throw new Error(`There is a to-do list ${list._id} already.`);
                await this.update((data) => {
                    data.assistant.todoLists.push(copy(list));
                    data.assistant.todos.push(...copy(todos));
                });
                return list._id;
            },

            /** Replaces every field except `_id` and `createdAt`; `false` when there is no such list. */
            replaceOne: async (list: TodoList): Promise<boolean> => {
                const at = this.current.assistant.todoLists.findIndex((item) => item._id === list._id);
                if (at < 0) return false;
                await this.update((data) => {
                    const stored = data.assistant.todoLists[at]!;
                    data.assistant.todoLists[at] = { ...copy(list), _id: stored._id, createdAt: stored.createdAt };
                    // A heading that is gone: its to-dos go to the top of the list.
                    const headings = new Set(list.headings.map((heading) => heading._id));
                    for (const todo of data.assistant.todos) if (todo.listId === list._id && todo.headingId !== null && !headings.has(todo.headingId)) todo.headingId = null;
                });
                return true;
            },

            /** Deletes the list and its to-dos; `false` when there is no such list. */
            deleteOne: async (id: Id): Promise<boolean> => {
                if (!this.current.assistant.todoLists.some((item) => item._id === id)) return false;
                await this.update((data) => {
                    data.assistant.todoLists = data.assistant.todoLists.filter((item) => item._id !== id);
                    data.assistant.todos = data.assistant.todos.filter((item) => item.listId !== id);
                });
                return true;
            }
        },

        /** The to-dos of every list (docs/todos.md). */
        todo: {
            /** Every to-do, of every list. */
            findAll: async (): Promise<Todo[]> => copy(this.current.assistant.todos),

            findOne: async (id: Id): Promise<Todo | null> => copy(this.current.assistant.todos.find((item) => item._id === id) ?? null),

            insertOne: async (todo: Todo): Promise<Id> => {
                if (this.current.assistant.todos.some((item) => item._id === todo._id)) throw new Error(`There is a to-do ${todo._id} already.`);
                await this.update((data) => void data.assistant.todos.push(copy(todo)));
                return todo._id;
            },

            /** Replaces each one's fields except `_id` and `createdAt`, in one write; how many there were. */
            replaceMany: async (todos: Todo[]): Promise<number> => {
                const byId = new Map(todos.map((todo) => [todo._id, todo]));
                const found = this.current.assistant.todos.filter((item) => byId.has(item._id)).length;
                if (found === 0) return 0;
                await this.update((data) => {
                    data.assistant.todos = data.assistant.todos.map((stored) => {
                        const todo = byId.get(stored._id);
                        return todo ? { ...copy(todo), _id: stored._id, createdAt: stored.createdAt } : stored;
                    });
                });
                return found;
            },

            /** Deletes these, in one write; how many there were. */
            deleteMany: async (ids: Id[]): Promise<number> => {
                const gone = new Set(ids);
                const found = this.current.assistant.todos.filter((item) => gone.has(item._id)).length;
                if (found === 0) return 0;
                await this.update((data) => void (data.assistant.todos = data.assistant.todos.filter((item) => !gone.has(item._id))));
                return found;
            }
        },

        /** The instructions every agent shares; null until first set. */

        sharedPrompt: {
            get: async (): Promise<string | null> => this.current.assistant.sharedPrompt,
            set: async (text: string): Promise<void> => {
                if (this.current.assistant.sharedPrompt === text) return;
                await this.update((data) => void (data.assistant.sharedPrompt = text));
            }
        },

        /** The conversation opened last, on any screen or device; null: New, or none yet (docs/conversations.md). */
        lastConversation: {
            get: async (): Promise<Id | null> => this.current.assistant.lastConversation,
            set: async (id: Id | null): Promise<void> => {
                if (this.current.assistant.lastConversation === id) return;
                await this.update((data) => void (data.assistant.lastConversation = id));
            }
        },

        conversation: {
            /** Every conversation's summary, in no order. */
            findAllSummaries: async (): Promise<ConversationSummary[]> => copy(this.conversations.allSummaries()),

            /** The conversation with its messages, read from its file; `null` when there is no such conversation. */
            findOne: async (id: Id): Promise<Conversation | null> => this.conversations.read(id),

            /** Throws when the id is taken. */
            insertOne: async (conversation: Conversation): Promise<Id> => {
                await this.conversations.insert(copy(conversation));
                return conversation._id;
            },

            /** Sets the title, the pin, the model, effort or temperature (`null`: none), the agent or `updatedAt`; `false` when there is no such conversation. */
            update: async (id: Id, change: ConversationChange): Promise<boolean> =>
                this.conversations.change(id, (conversation) => {
                    if (change.title !== undefined) conversation.title = change.title;
                    if (change.pinned !== undefined) conversation.pinned = change.pinned;
                    if (change.model === null) delete conversation.model;
                    else if (change.model !== undefined) conversation.model = change.model;
                    if (change.agent !== undefined) conversation.agent = change.agent;
                    if (change.effort === null) delete conversation.effort;
                    else if (change.effort !== undefined) conversation.effort = change.effort;
                    if (change.temperature === null) delete conversation.temperature;
                    else if (change.temperature !== undefined) conversation.temperature = change.temperature;
                    if (change.updatedAt !== undefined) conversation.updatedAt = new Date(change.updatedAt);
                }),

            /** Adds messages at the end; `updatedAt` becomes the last one's time. `false` when there is no such conversation. */
            appendMessages: async (id: Id, messages: ConversationMessage[]): Promise<boolean> => {
                if (messages.length === 0) return this.conversations.has(id);
                const added = copy(messages);
                return this.conversations.change(id, (conversation) => {
                    conversation.messages.push(...added);
                    conversation.updatedAt = new Date(added[added.length - 1]!.createdAt);
                });
            },

            /**
             * Puts `message` in the place of the message `messageId`; `updatedAt` becomes its time. `false` when there is
             * no such conversation or message.
             */
            replaceMessage: async (id: Id, messageId: Id, message: ConversationMessage): Promise<boolean> => {
                const added = copy(message);
                let found = false;
                await this.conversations.change(id, (conversation) => {
                    const at = conversation.messages.findIndex((item) => item._id === messageId);
                    if (at < 0) return;
                    found = true;
                    conversation.messages[at] = added;
                    conversation.updatedAt = new Date(added.createdAt);
                });
                return found;
            },

            /** Deletes the conversation and its file; `false` when there is no such conversation. */
            deleteOne: async (id: Id): Promise<boolean> => this.conversations.delete(id)
        }
    };

    /** Each module's own data (docs/modules.md): values by key, JSON, under the module's id. */
    readonly modules = {
        /** A copy of the value, or undefined when it was never set. */
        get: async (module: string, key: string): Promise<unknown> => copy(this.current.modules[module]?.[key]),

        /** Sets the value; writes nothing when it is the same. `undefined` removes it. */
        set: async (module: string, key: string, value: unknown): Promise<void> => {
            if (JSON.stringify(this.current.modules[module]?.[key]) === JSON.stringify(value)) return;
            await this.update((data) => {
                const values = { ...(data.modules[module] ?? {}) };
                if (value === undefined) delete values[key];
                else values[key] = copy(value);
                data.modules[module] = values;
            });
        }
    };

    /** The Vault (docs/vault.md): its key, wrapped, and its accounts, their secrets as stored (encrypted). */
    readonly vault = {
        key: {
            /** The vault key as kept (wrapped), or null before it is made. */
            get: async (): Promise<VaultKeyRecord | null> => copy(this.current.vault.key),

            /** Keeps the vault key (made, or wrapped again with another passphrase). */
            set: async (key: VaultKeyRecord): Promise<void> => {
                await this.update((data) => void (data.vault.key = copy(key)));
            }
        },
        account: {
            /** Every account, deleted ones too, oldest first. */
            findAll: async (): Promise<VaultAccountRecord[]> => copy(this.current.vault.accounts),

            findOne: async (id: string): Promise<VaultAccountRecord | null> => copy(this.current.vault.accounts.find((account) => account.id === id) ?? null),

            insertOne: async (account: VaultAccountRecord): Promise<void> => {
                if (this.current.vault.accounts.some((item) => item.id === account.id)) throw new Error(`There is already a Vault account "${account.id}".`);
                await this.update((data) => void data.vault.accounts.push(copy(account)));
            },

            /** Replaces the account with its id; `false` when there is none. */
            replaceOne: async (account: VaultAccountRecord): Promise<boolean> => {
                const at = this.current.vault.accounts.findIndex((item) => item.id === account.id);
                if (at < 0) return false;
                await this.update((data) => void (data.vault.accounts[at] = copy(account)));
                return true;
            },

            /** Sets `usedAt`; `false` when there is no such account. */
            updateUsedAt: async (id: string, usedAt: Date): Promise<boolean> => {
                const at = this.current.vault.accounts.findIndex((account) => account.id === id);
                if (at < 0) return false;
                await this.update((data) => void (data.vault.accounts[at]!.usedAt = new Date(usedAt)));
                return true;
            }
        },
        /** The API keys (docs/vault.md, API keys), their values sealed. */
        apiKey: {
            /** Every API key, removed ones too. */
            findAll: async (): Promise<VaultApiKeyRecord[]> => copy(this.current.vault.apiKeys),

            findOne: async (id: string): Promise<VaultApiKeyRecord | null> => copy(this.current.vault.apiKeys.find((key) => key.id === id) ?? null),

            /** Adds the key, or replaces the one with its id. */
            upsertOne: async (key: VaultApiKeyRecord): Promise<void> => {
                await this.update((data) => {
                    const at = data.vault.apiKeys.findIndex((item) => item.id === key.id);
                    if (at < 0) data.vault.apiKeys.push(copy(key));
                    else data.vault.apiKeys[at] = copy(key);
                });
            }
        },
        /** Reset (a forgotten passphrase): every account and API key and their history gone for good, and a new key. Returns how many accounts went. */
        reset: async (key: VaultKeyRecord): Promise<number> => {
            const count = this.current.vault.accounts.length;
            await this.update((data) => void (data.vault = { key: copy(key), accounts: [], apiKeys: [] }));
            return count;
        },
        /** The connected accounts from before the Vault (`accounts.accounts`), moved into it once. */
        legacy: {
            findAll: async (): Promise<LegacyAccount[]> => copy(this.current.accounts?.accounts ?? []),

            /** Removes them all (moved): the `accounts` area goes from the file. */
            deleteAll: async (): Promise<void> => {
                if (this.current.accounts === undefined) return;
                await this.update((data) => void delete data.accounts);
            }
        }
    };

    /** Applications: the texts kept to read aloud, one file each (docs/reading.md). */
    readonly app = {
        reading: {
            /** Every text's summary, in no order. */
            findAllSummaries: async (): Promise<ReadingSummary[]> => copy(this.readings.allSummaries()),

            /** The text, read from its file; `null` when there is no such text. */
            findOne: async (id: Id): Promise<Reading | null> => this.readings.read(id),

            /** Throws when the id is taken. */
            insertOne: async (reading: Reading): Promise<Id> => {
                await this.readings.insert(copy(reading));
                return reading._id;
            },

            /** Sets any of its title, text, sentence and `updatedAt`. `false` when there is no such text. */
            update: async (id: Id, change: Partial<Omit<Reading, '_id' | 'createdAt'>>): Promise<boolean> => {
                const changed = Object.fromEntries(Object.entries(copy(change)).filter(([, value]) => value !== undefined));
                return this.readings.change(id, (reading) => void Object.assign(reading, changed));
            },

            /** Deletes the text and its file; `false` when there is no such text. */
            deleteOne: async (id: Id): Promise<boolean> => this.readings.delete(id)
        }
    };

    /**
     * The one way the data changes: `change` is applied to a copy, the copy is checked against the schema, and only then
     * does it replace the data and get written. A change that would make the data invalid throws and changes nothing, so a
     * bug can never write a file that would stop the next start. Resolves once the file is written.
     */
    private async update(change: (data: DbData) => void): Promise<void> {
        const next = copy(this.current);
        change(next);
        DbDataSchema.encode(next);
        this.current = next;
        await this.save();
    }

    /** Changes one device in a copy (see `update`); `false` when there is no such device. */
    private async changeDevice(id: Id, change: (device: Device) => void): Promise<boolean> {
        const at = this.current.ai.devices.findIndex((device) => device._id === id);
        if (at < 0) return false;
        await this.update((data) => change(data.ai.devices[at]!));
        return true;
    }

    /** Writes the transcripts' list now (a write waiting is done with it). */
    private async saveTranscripts(): Promise<void> {
        if (this.transcriptIndexTimer) clearTimeout(this.transcriptIndexTimer);
        this.transcriptIndexTimer = null;
        await this.transcriptIndex.write({ version: 1, transcripts: this.transcripts });
    }

    /** A transcript's file, made once, so its appends share one queue. */
    private transcriptFile(id: Id): JsonlFile<typeof TranscriptRowSchema> {
        let file = this.transcriptFiles.get(id);
        if (!file) {
            file = new JsonlFile(path.join(this.transcriptDir, `${id}.jsonl`), TranscriptRowSchema);
            this.transcriptFiles.set(id, file);
        }
        return file;
    }

    /** Writes the whole file, after any write already in line. */
    private async save(): Promise<void> {
        await this.store.write(this.current);
    }
}

/**
 * Moves each skill's templates, from a file written before they went into its instructions, to the end of its
 * instructions, each in a fenced block under its name (docs/skills.md). `true` when one moved.
 */
function moveSkillTemplates(data: DbData): boolean {
    let moved = false;
    for (const skill of data.assistant.skills) {
        if (!skill.templates) continue;
        const blocks = skill.templates.map((template) => {
            const fence = '`'.repeat(Math.max(3, longestRun(template.content, '`') + 1));
            return `Template "${template.name}":\n${fence}\n${template.content.replace(/\n$/, '')}\n${fence}`;
        });
        skill.instructions = [skill.instructions.trimEnd(), ...blocks].filter((part) => part !== '').join('\n\n');
        delete skill.templates;
        moved = true;
    }
    return moved;
}

/** The longest run of a character in a text. */
function longestRun(text: string, char: string): number {
    let longest = 0;
    let run = 0;
    for (const at of text) {
        run = at === char ? run + 1 : 0;
        longest = Math.max(longest, run);
    }
    return longest;
}
