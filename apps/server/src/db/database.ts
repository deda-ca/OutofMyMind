import {
    LedgerDB,
    type ChangeEvent,
    type ChangeInfo,
    type ChangeScope,
    type Collection,
    type CollectionDeclaration,
    type LedgerMemoryStats,
    type LedgerReader,
    type ListChangesOptions,
    type UndoableTest,
    type VersionEntry
} from '@jarvis/ledger-db';
import type { MemoryAction } from '@jarvis/shared';

import { generateId, initIdGenerator, type Logger } from '../utility/index.ts';
import {
    DEFAULT_TOOL_EFFECTS,
    ScriptRecordSchema,
    previewOf,
    summarizeReading,
    normalizePreset,
    type Agent,
    type AudioPreset,
    type Conversation,
    type ConversationChange,
    type ConversationMessage,
    type ConversationSummary,
    type CryptoKey,
    type Device,
    type EngineRun,
    type Id,
    type LlamaPreset,
    type Memory,
    type MemoryVersion,
    type Notification,
    type Person,
    type ReadingSummary,
    type Schedule,
    type ScribeState,
    type ScriptFolder,
    type ScriptRecord,
    type ScriptRule,
    type ScriptRun,
    type Session,
    type Skill,
    type View,
    type Todo,
    type TodoList,
    type ToolEffects,
    type ToolState,
    type Transcript,
    type TranscriptRow,
    type User,
    type VaultAccountRecord,
    type VaultApiKeyRecord,
    type VaultKeyRecord,
    type VoiceChoice,
    type VoiceClip,
    type WorkspaceFile,
    type WorkspaceTrash
} from '../types/index.ts';
import { changeAuthor, noteChange, type ChangeMeta } from './change-meta.ts';
import { RecordInfoSchema, type RecordInfo, type RecordRow } from '../types/index.ts';
import { formatDay, formatMoment } from '../models/record-dates.ts';
import { nounFromName, storedToFields, titleFieldOf } from '../models/record-fields.ts';
import { isKept, isUserCollection, nameUserCollections, type CollectionNaming } from './naming.ts';
import {
    Agents,
    AudioPresets,
    COLLECTIONS,
    Devices,
    EngineRuns,
    Keys,
    Memories,
    PluginValues,
    Notifications,
    People,
    Presets,
    Schedules,
    ScriptFolders,
    ScriptRuns,
    ScriptRules,
    Scripts,
    Sessions,
    Settings,
    Skills,
    Views,
    States,
    TodoLists,
    Todos,
    ToolStates,
    Users,
    VaultAccounts,
    VaultApiKeys,
    VaultKeys,
    VoiceClips,
    type PluginValue,
    type SettingKey,
    type SettingSection,
    type SettingValue,
    EngineSettings,
    PluginSettings,
    SettingSections,
    Conversations,
    Messages,
    Readings,
    TranscriptRows,
    TranscriptTallies,
    Transcripts,
    type ConversationRecord,
    type MessageRecord,
    type ReadingRecord,
    type TranscriptRecord,
    type TranscriptTally,
    WorkspaceContents,
    WorkspaceFiles,
    WorkspaceTrash as WorkspaceTrashCollection
} from './collections.ts';

/**
 * Told after a change no model made (an undo, a redo, a version put back: docs/undo.md, When an undo changes what a
 * model holds), once it is written: a model holding state for these records brings itself in step.
 */
export type ChangeFollower = (change: ChangeInfo) => void | Promise<void>;

/**
 * A record an undo or a revert is about to put back (docs/undo.md, When an undo changes what a model holds): `to`, the
 * version it brings back (0: none, the record goes); `wrote`, for an undo, the version the change being undone wrote.
 */
export interface UndoTarget {
    collection: string;
    id: Id;
    to: number;
    wrote?: number;
}

/** Told before an undo or a revert of these records, and may refuse it (an `AppError`): a model brings what it holds into the ledger first. */
export type UndoPreparer = (targets: UndoTarget[]) => Promise<void>;

/** A file moved to the trash, as `db.workspace.file.write` takes it: who deleted it and when are the change's. */
export type WorkspaceTrashInput = Pick<WorkspaceTrash, 'path' | 'stored' | 'bytes' | 'type' | 'hash'>;

/**
 * A file's new version, for `db.workspace.file.write`: its details and its bytes (`null`: not kept), or a delete. With `id`,
 * of that record (one deleted comes back). A delete with `trash` adds the trash's record for it (docs/workspace.md, Trash);
 * a version with `untrash` drops that trash record (a file restored from the trash), both in the same change.
 */
export type WorkspaceWrite = { id?: Id; file: Omit<WorkspaceFile, '_id' | 'content'>; data: Buffer | null; untrash?: Id } | { id: Id; deleted: true; trash?: WorkspaceTrashInput };

/** A deleted file, for the Trash: its last version before the delete, and when and in which change it was deleted. */
export interface WorkspaceDeletion {
    record: WorkspaceFile;
    at: Date | null;
    change: number;
}

/** A JSON object, as a settings record holds one. */
export type JsonObject = Record<string, unknown>;

/**
 * The settings set in the app, as written (docs/settings.md): each section's value, the engines in their order, each
 * plugin's. What isn't there is its defaults.
 */
export interface StoredSettings {
    sections: Partial<Record<SettingSection, JsonObject>>;
    engines: JsonObject[];
    plugins: Record<string, JsonObject>;
}

/** Whether two JSON values are the same. */
function sameJson(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** A JSON copy, as a settings record keeps it. */
function asJson<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * What the conversations' list needs of a conversation's messages, kept in memory so the list reads none: how many, the
 * first from the user (its preview), and when the last was added. Read from the index (and two or three messages) at open.
 */
interface Thread {
    count: number;
    preview: string;
    /** A message from the user was found: the preview is set for good. */
    previewFound: boolean;
    lastAt: Date | null;
}

/** A message as the conversation gives it: without its conversation and place. */
function messageOf(record: MessageRecord): ConversationMessage {
    const { conversationId: _conversation, position: _position, ...message } = record;
    return message;
}

/** The later of two times. */
function later(a: Date, b: Date | null): Date {
    return b && b.getTime() > a.getTime() ? new Date(b) : new Date(a);
}

/** A transcript, from its record and its tally. */
function transcriptOf(record: TranscriptRecord, tally: TranscriptTally | undefined): Transcript {
    return { ...record, endedAt: tally?.endedAt ?? record.startedAt, lines: tally?.lines ?? 0, people: tally?.people ?? [] };
}

/** A transcript, cut into its record and its tally. */
function splitTranscript(transcript: Transcript): { record: TranscriptRecord; tally: TranscriptTally } {
    const { lines, endedAt, people, ...record } = structuredClone(transcript);
    return { record, tally: { _id: transcript._id, lines, endedAt, people } };
}

/** What `db.ledger` holds before anything sets them. */
const DEFAULT_VOICE_CHOICE: VoiceChoice = { model: null, voice: null, speed: 1, stt: null };

/** The meta Ledger DB gives the changes it makes on its own at open (the collections brought in step, migrations). */
const SYSTEM_META: ChangeMeta = { by: 'system', action: 'ledger.collections' };

/** What a memory query did to it, for its history; any other change (an agent deleted) changed it. */
const MEMORY_ACTION_OF: Record<string, MemoryAction> = {
    'assistant.memory.insertOne': 'created',
    'assistant.memory.replaceOne': 'changed',
    'assistant.memory.setDeleted': 'deleted',
    'assistant.memory.restoreOne': 'restored'
};

/** A `user.*` collection as the ledger keeps it (docs/records.md): its checks, its words, its schema's version, its count. */
export interface StoredRecordCollection {
    name: string;
    schema: unknown;
    info: RecordInfo;
    version: number;
    count: number;
}

/** A `user.*` collection's fields changed: the new schema and the steps from the version before, as data. */
export interface RecordSchemaChange {
    schema: Record<string, unknown>;
    steps: ({ rename: [string, string] } | { add: { field: string; value: unknown } } | { drop: string })[];
}

/** Compacted each night when over this share of the file is no longer wanted. */
const COMPACT_RATIO = 1 / 3;

/** A document of a collection whose schema has no `_id` (a record found by a field of its own), as the queries give it: without one. */
function withoutId<T>(doc: T): Omit<T, '_id'> {
    const { _id: _ignored, ...rest } = doc as T & { _id?: number };
    return rest as Omit<T, '_id'>;
}

/** The `_id` the ledger gives every document, also those whose schema has none. */
function idOf(doc: unknown): number {
    return (doc as { _id: number })._id;
}

/**
 * The database: `db.ledger` (docs/database.md), a Ledger DB file (docs/ledger-db.md): one file, a change appended at a
 * time, every version kept by its collection's history rule. Only what is current is read; a change writes only what
 * changed, with who made it (`change-meta.ts`).
 *
 * A conversation's messages and a transcript's rows are records of their own, read from the file when asked for
 * (`load: 'demand'`), so a new message or line writes only itself (docs/ledger-db.md, Conversations and transcripts).
 *
 * Queries are grouped by area, then entity, like `db.auth.user.findOne(id)`, and are async. Records go in and come out
 * as the types in `types/`, and as copies: changing what you got changes nothing stored. A query that changes nothing
 * doesn't write. Models call these queries and never touch the file.
 */
export class Database {
    /** The file. */
    readonly file: string;
    /** Each conversation's messages, as the list needs them (see `Thread`). */
    private readonly threads = new Map<Id, Thread>();
    /** Each text's summary: the list reads no text. */
    private readonly readingSummaries = new Map<Id, ReadingSummary>();
    private readonly logger: Logger;
    private ledgerDb: LedgerDB | null = null;
    /** Told of every record written, as the ledger tells it (`change.watch`). */
    private readonly watchers = new Set<(event: ChangeEvent) => void>();
    /** The models following changes they didn't make, by the collections they hold state for. */
    private readonly followers: { collections: ReadonlySet<string>; follow: ChangeFollower }[] = [];
    /** The models told before an undo or a revert of their records. */
    private readonly preparers: { collections: ReadonlySet<string>; prepare: UndoPreparer }[] = [];
    /** A file's content by the hash of its bytes, so the same bytes are stored once: built when first needed. */
    private contentByHash: Map<string, Id> | null = null;

    constructor(file: string, logger: Logger) {
        this.file = file;
        this.logger = logger;
    }

    /**
     * Opens `db.ledger` (creating it when there is none). A file that can't be opened, or a record of a strict collection
     * (the user, the keys, the sessions, the Vault) that can't be read, stops the server; the file is left as it is.
     */
    async connect(): Promise<void> {
        const logger = this.logger;
        try {
            this.ledgerDb = await LedgerDB.open({
                storage: this.file,
                collections: COLLECTIONS,
                newId: generateId,
                // Jarvis's ids are its own (`generateId`), which can run ahead of the clock after it was set back.
                checkIdTime: false,
                systemMeta: { ...SYSTEM_META },
                log: {
                    info: (message, data) => logger.info({ ...data }, message),
                    warn: (message, data) => logger.warn({ ...data }, message),
                    error: (message, data) => logger.error({ ...data }, message)
                }
            });
        } catch (error: unknown) {
            throw new Error(`The database ${this.file} could not be opened: ${(error as Error).message}. It was left as is.`, { cause: error });
        }
        logger.debug({ file: this.file }, 'Database opened.');
        // History names a user.* collection's records by its own words, read from the ledger each time (docs/records.md).
        nameUserCollections((collection) => this.userNaming(collection));
        this.ledgerDb.watch((event) => {
            for (const watcher of this.watchers) watcher(event);
        });
        // Ids continue after the largest stored one, so a clock set back can't reissue one.
        const ledgerIds = await Promise.all(COLLECTIONS.map(async (declaration) => Math.max(0, ...(await this.ledger.collection(declaration as CollectionDeclaration).ids()))));
        initIdGenerator(Math.max(...ledgerIds));
        // What the lists show, kept in memory.
        this.threads.clear();
        for (const id of await this.ledger.collection(Conversations).ids()) await this.loadThread(id);
        this.readingSummaries.clear();
        for (const reading of await this.ledger.collection(Readings).find()) this.readingSummaries.set(reading._id, summarizeReading(reading));
        this.contentByHash = null;
    }

    /** Waits for the writes in line, and closes the file. Call on shutdown. */
    async disconnect(): Promise<void> {
        const ledger = this.ledgerDb;
        this.ledgerDb = null;
        await ledger?.close();
    }

    /** The file's size and the bytes still wanted in it (the rest goes at the next compaction). */
    stats(): { size: number; wanted: number } {
        const { size, wanted } = this.ledger.stats();
        return { size, wanted };
    }

    /** What the ledger holds in memory, from its index (Maintenance → Memory): counts, and an estimate of the index's bytes. */
    memoryStats(): LedgerMemoryStats {
        return this.ledger.memoryStats();
    }

    /** Compacts the file when over a third of it is no longer wanted (old versions let go, deleted records): each night. `true` when it did. */
    async compactIfWorthIt(): Promise<boolean> {
        const { size, wanted } = this.ledger.stats();
        if (size === 0 || (size - wanted) / size < COMPACT_RATIO) return false;
        await this.ledger.compact();
        this.logger.info({ before: size, after: this.ledger.stats().size }, 'Database compacted.');
        return true;
    }

    /**
     * The database, read only, for the ledger viewer (System → Database, docs/ledger-viewer.md): the ledger's read calls,
     * typed so no write compiles. Each call goes to the file open at the time, so it can be made before `connect`.
     */
    reader(): LedgerReader {
        return {
            collection: <T>(name: string) => this.ledger.collection<T>(name),
            listCollections: () => this.ledger.listCollections(),
            collectionHistory: (name) => this.ledger.collectionHistory(name),
            getChange: (id) => this.ledger.getChange(id),
            listChanges: (options) => this.ledger.listChanges(options),
            stats: (options) => this.ledger.stats(options),
            damage: () => this.ledger.damage()
        };
    }

    /** A consistent copy of the database, for a backup. */
    async snapshot(target: string): Promise<void> {
        await this.ledger.snapshot(target);
    }

    /** Sign-in: the user, the signing keys and the sessions. */
    readonly auth = {
        /** The user. There is one. */
        user: {
            findAll: async (): Promise<User[]> => this.ledger.collection(Users).find(),

            findOne: async (id: Id): Promise<User | null> => (await this.ledger.collection(Users).get(id)) ?? null,

            /** By email, case-insensitive. */
            findOneByEmail: async (email: string): Promise<User | null> => (await this.ledger.collection(Users).findOne((user) => user.email.toLowerCase() === email.toLowerCase())) ?? null,

            /** Throws when there is a user already. */
            insertOne: async (user: User): Promise<Id> =>
                this.write('auth.user.insertOne', async (tx) => {
                    const users = tx.collection(Users);
                    if ((await users.count()) > 0) throw new Error('There is a user already: this server has one.');
                    return users.insertOne(user);
                }),

            /** Replaces every field except `_id` and `createdAt`; `false` when there is no such user. */
            replaceOne: async (user: User): Promise<boolean> =>
                this.write('auth.user.replaceOne', async (tx) => {
                    const users = tx.collection(Users);
                    const stored = await users.get(user._id);
                    if (!stored) return false;
                    return users.replaceOne(user._id, { ...user, createdAt: stored.createdAt });
                }),

            /** Sets only `lastLoginAt`; `false` when there is no such user. */
            updateLastLoginAt: async (id: Id, lastLoginAt: Date): Promise<boolean> =>
                this.write('auth.user.updateLastLoginAt', (tx) => tx.collection(Users).updateOne(id, { lastLoginAt: new Date(lastLoginAt) }))
        },

        /** The signing keys. */
        key: {
            findAll: async (): Promise<CryptoKey[]> => this.ledger.collection(Keys).find(),

            insertOne: async (key: CryptoKey): Promise<Id> => this.write('auth.key.insertOne', (tx) => tx.collection(Keys).insertOne(key))
        },

        /** The sessions. */
        session: {
            /** The sessions that haven't expired. */
            findAll: async (now: Date = new Date()): Promise<Session[]> => this.ledger.collection(Sessions).find((session) => session.expireAt > now),

            insertOne: async (session: Session): Promise<Id> => this.write('auth.session.insertOne', (tx) => tx.collection(Sessions).insertOne(session)),

            /** `false` when there is no such session. */
            deleteOne: async (id: Id): Promise<boolean> => this.write('auth.session.deleteOne', (tx) => tx.collection(Sessions).deleteOne(id)),

            /** Deletes every session except the given one; returns how many. */
            deleteAllExcept: async (keepId: Id): Promise<number> => this.write('auth.session.deleteAllExcept', (tx) => tx.collection(Sessions).deleteMany((session) => session._id !== keepId)),

            /** Deletes the sessions that have expired; returns how many. */
            deleteExpired: async (now: Date = new Date()): Promise<number> => this.write('auth.session.deleteExpired', (tx) => tx.collection(Sessions).deleteMany((session) => session.expireAt <= now))
        }
    };

    /** AI: the engines Jarvis started (docs/engines.md), their presets, voices, people and devices. */
    readonly ai = {
        /** The people Jarvis knows by voice (docs/hands-free.md). Nothing is deleted from here: a person's `deletedAt` is set instead. */
        person: {
            /** Every person, deleted ones too, oldest first. */
            findAll: async (): Promise<Person[]> => this.ledger.collection(People).find(),

            findOne: async (id: Id): Promise<Person | null> => (await this.ledger.collection(People).get(id)) ?? null,

            insertOne: async (person: Person): Promise<Id> => this.insertNew('ai.person.insertOne', People, person, `There is a person ${person._id} already.`),

            /** Replaces a person as a whole (a change appends to their history). `false` when there is no such person. */
            replaceOne: async (person: Person): Promise<boolean> => this.write('ai.person.replaceOne', (tx) => tx.collection(People).replaceOne(person._id, person))
        },

        /** The clips of known voices (docs/hands-free.md, Who is speaking). Nothing is deleted from here: a clip's `deletedAt` is set instead. */
        voiceClip: {
            /** Every clip, removed ones too, oldest first. */
            findAll: async (): Promise<VoiceClip[]> => this.ledger.collection(VoiceClips).find(),

            findOne: async (id: Id): Promise<VoiceClip | null> => (await this.ledger.collection(VoiceClips).get(id)) ?? null,

            insertOne: async (clip: VoiceClip): Promise<Id> => this.insertNew('ai.voiceClip.insertOne', VoiceClips, clip, `There is a clip ${clip._id} already.`),

            /** Removes a clip (`deletedAt` set) or restores it (null). `false` when there is no such clip. */
            setDeleted: async (id: Id, deletedAt: Date | null): Promise<boolean> =>
                this.write('ai.voiceClip.setDeleted', async (tx) => {
                    const clips = tx.collection(VoiceClips);
                    const clip = await clips.get(id);
                    if (!clip) return false;
                    if ((clip.deletedAt?.getTime() ?? null) !== (deletedAt?.getTime() ?? null)) await clips.updateOne(id, { deletedAt });
                    return true;
                })
        },

        /** The paired devices (docs/devices.md): their tokens only as hashes. */
        device: {
            /** Every device, oldest first. */
            findAll: async (): Promise<Device[]> => this.ledger.collection(Devices).find(),

            findOne: async (id: Id): Promise<Device | null> => (await this.ledger.collection(Devices).get(id)) ?? null,

            insertOne: async (device: Device): Promise<Id> => this.insertNew('ai.device.insertOne', Devices, device, `There is a device ${device._id} already.`),

            /** Renames it; `false` when there is no such device. */
            updateName: async (id: Id, name: string): Promise<boolean> => this.write('ai.device.updateName', (tx) => tx.collection(Devices).updateOne(id, { name })),

            /** When its socket opened, and the app version it runs (unchanged when undefined); `false` when there is no such device. */
            updateSeen: async (id: Id, lastSeenAt: Date, app?: string | null): Promise<boolean> =>
                this.write('ai.device.updateSeen', (tx) => tx.collection(Devices).updateOne(id, { lastSeenAt: new Date(lastSeenAt), ...(app !== undefined ? { app } : {}) })),

            /** `false` when there is no such device. */
            deleteOne: async (id: Id): Promise<boolean> => this.write('ai.device.deleteOne', (tx) => tx.collection(Devices).deleteOne(id))
        },

        engine: {
            /** Every recorded engine run. */
            findAll: async (): Promise<EngineRun[]> => (await this.ledger.collection(EngineRuns).find()).map(withoutId),

            /** Records a run, replacing the engine's earlier one. */
            upsertOne: async (run: EngineRun): Promise<void> => {
                await this.write('ai.engine.upsertOne', (tx) => this.upsertBy(tx.collection(EngineRuns), { id: run.id }, run));
            },

            /** Forgets an engine's run; `false` when there was none. */
            deleteOne: async (id: string): Promise<boolean> => this.write('ai.engine.deleteOne', async (tx) => (await tx.collection(EngineRuns).deleteMany({ id })) > 0)
        },

        /** llama.cpp router presets: the models set up on AI → Engines, one per engine. */
        preset: {
            /** An engine's preset; null when it has none yet. A model saved before names and aliases were separate comes back with its old alias as its name. */
            findOne: async (engine: string): Promise<LlamaPreset | null> => {
                const found = await this.ledger.collection(Presets).findOne({ engine });
                return found ? normalizePreset(withoutId(found)) : null;
            },

            /** Saves an engine's preset, replacing the one it had. */
            replaceOne: async (preset: LlamaPreset): Promise<void> => {
                await this.write('ai.preset.replaceOne', (tx) => this.upsertBy(tx.collection(Presets), { engine: preset.engine }, preset));
            }
        },

        /** audio.cpp's models: set up on AI → Engines, one list per engine. */
        audioPreset: {
            /** An engine's audio models; null when it has none yet. */
            findOne: async (engine: string): Promise<AudioPreset | null> => {
                const found = await this.ledger.collection(AudioPresets).findOne({ engine });
                return found ? withoutId(found) : null;
            },

            /** Saves an engine's audio models, replacing the ones it had. */
            replaceOne: async (preset: AudioPreset): Promise<void> => {
                await this.write('ai.audioPreset.replaceOne', (tx) => this.upsertBy(tx.collection(AudioPresets), { engine: preset.engine }, preset));
            }
        },

        /** The speech model, voice and speed chosen to speak with (docs/voices.md), and the model to listen with; nulls and 1 until chosen. */
        voiceChoice: {
            get: async (): Promise<VoiceChoice> => this.getSetting('voiceChoice', DEFAULT_VOICE_CHOICE),
            set: async (choice: VoiceChoice): Promise<void> =>
                this.setSetting('ai.voiceChoice.set', 'voiceChoice', { model: choice.model, voice: choice.voice, speed: choice.speed, stt: choice.stt }, DEFAULT_VOICE_CHOICE)
        }
    };

    /** The assistant: its agents (docs/agents.md), skills, memories, to-dos and the rest, and conversations, one file each (docs/conversations.md). */
    readonly assistant = {
        agent: {
            /** Every agent, in no order. */
            findAll: async (): Promise<Agent[]> => this.ledger.collection(Agents).find(),

            findOne: async (id: Id): Promise<Agent | null> => (await this.ledger.collection(Agents).get(id)) ?? null,

            insertOne: async (agent: Agent): Promise<Id> => this.insertNew('assistant.agent.insertOne', Agents, agent, `There is an agent ${agent._id} already.`),

            /** Changes an agent's fields; `null` removes its model, effort or temperature. `false` when there is no such agent. */
            update: async (
                id: Id,
                change: Partial<Omit<Agent, '_id' | 'model' | 'effort' | 'temperature'>> & { model?: string | null; effort?: Agent['effort'] | null; temperature?: number | null }
            ): Promise<boolean> =>
                this.write('assistant.agent.update', (tx) =>
                    tx.collection(Agents).updateOne(id, (agent) => {
                        const { model, effort, temperature, ...rest } = structuredClone(change);
                        Object.assign(agent, rest);
                        if (model === null) delete agent.model;
                        else if (model !== undefined) agent.model = model;
                        if (effort === null) delete agent.effort;
                        else if (effort !== undefined) agent.effort = effort;
                        if (temperature === null) delete agent.temperature;
                        else if (temperature !== undefined) agent.temperature = temperature;
                        return agent;
                    })
                ),

            /** Makes one agent the default, and no other. `false` when there is no such agent. */
            setDefault: async (id: Id): Promise<boolean> =>
                this.write('assistant.agent.setDefault', async (tx) => {
                    const agents = tx.collection(Agents);
                    if (!(await agents.get(id))) return false;
                    for (const agent of await agents.find()) if (agent.isDefault !== (agent._id === id)) await agents.updateOne(agent._id, { isDefault: agent._id === id });
                    return true;
                }),

            /** `false` when there is no such agent. */
            deleteOne: async (id: Id): Promise<boolean> =>
                this.write('assistant.agent.deleteOne', async (tx) => {
                    if (!(await tx.collection(Agents).deleteOne(id))) return false;
                    // A memory for this agent only isn't widened to every agent: it is switched off. Each is a new version in this
                    // change, so its history says so (docs/memory.md).
                    const memories = tx.collection(Memories);
                    const now = new Date();
                    for (const memory of await memories.find((item) => item.agents.includes(id))) {
                        memory.agents = memory.agents.filter((item) => item !== id);
                        if (memory.agents.length === 0) memory.enabled = false;
                        memory.updatedAt = now;
                        await memories.replaceOne(memory._id, memory);
                    }
                    return true;
                })
        },

        /** The skills (docs/skills.md). */
        skill: {
            /** Every skill, in no order. */
            findAll: async (): Promise<Skill[]> => this.ledger.collection(Skills).find(),

            findOne: async (id: Id): Promise<Skill | null> => (await this.ledger.collection(Skills).get(id)) ?? null,

            insertOne: async (skill: Skill): Promise<Id> => this.insertNew('assistant.skill.insertOne', Skills, skill, `There is a skill ${skill._id} already.`),

            /** Changes a skill's fields. `false` when there is no such skill. */
            update: async (id: Id, change: Partial<Omit<Skill, '_id'>>): Promise<boolean> =>
                this.write('assistant.skill.update', (tx) => tx.collection(Skills).updateOne(id, (skill) => Object.assign(skill, structuredClone(change)))),

            /** Deletes a skill, and takes it off every agent that has it. `false` when there is no such skill. */
            deleteOne: async (id: Id): Promise<boolean> =>
                this.write('assistant.skill.deleteOne', async (tx) => {
                    if (!(await tx.collection(Skills).deleteOne(id))) return false;
                    const agents = tx.collection(Agents);
                    for (const agent of await agents.find((item) => item.skills.includes(id))) await agents.updateOne(agent._id, { skills: agent.skills.filter((item) => item !== id) });
                    return true;
                })
        },

        /** Saved views (docs/a2ui.md, Saved views): held in memory, each write a version kept for ever. */
        view: {
            /** Every view, in no order. */
            findAll: async (): Promise<View[]> => (await this.ledger.collection(Views).find()) as View[],

            findOne: async (id: Id): Promise<View | null> => ((await this.ledger.collection(Views).get(id)) as View | undefined) ?? null,

            insertOne: async (view: View): Promise<Id> => this.insertNew('assistant.view.insertOne', Views, view as never, `There is a view ${view._id} already.`),

            /** Changes a view's fields. `false` when there is no such view. */
            update: async (id: Id, change: Partial<Omit<View, '_id'>>): Promise<boolean> =>
                this.write('assistant.view.update', (tx) => tx.collection(Views).updateOne(id, (view) => Object.assign(view, structuredClone(change)))),

            /** Deletes a view (a version with no body, undone like any). `false` when there is no such view. */
            deleteOne: async (id: Id): Promise<boolean> => this.write('assistant.view.deleteOne', (tx) => tx.collection(Views).deleteOne(id))
        },

        /**
         * What Jarvis is told to remember (docs/memory.md). Nothing is deleted from here: a memory's `deletedAt` is set
         * instead. Each write is a version of the memory, and its history is read from them (`history`), with who made each
         * change from its meta: so the queries are named for what they do to a memory (`MEMORY_ACTION_OF`).
         */
        memory: {
            /** Every memory, deleted ones too, in no order. */
            findAll: async (): Promise<Memory[]> => this.ledger.collection(Memories).find(),

            findOne: async (id: Id): Promise<Memory | null> => (await this.ledger.collection(Memories).get(id)) ?? null,

            /** A new memory: its first version. */
            insertOne: async (memory: Memory): Promise<Id> => this.insertNew('assistant.memory.insertOne', Memories, memory, `There is a memory ${memory._id} already.`),

            /** Replaces a memory as a whole: a change. `false` when there is no such memory. */
            replaceOne: async (memory: Memory): Promise<boolean> => this.write('assistant.memory.replaceOne', (tx) => tx.collection(Memories).replaceOne(memory._id, memory)),

            /** Deletes a memory: `deletedAt` set, so it is hidden and kept. `false` when there is no such memory. */
            setDeleted: async (id: Id, deletedAt: Date): Promise<boolean> =>
                this.write('assistant.memory.setDeleted', (tx) => tx.collection(Memories).updateOne(id, { deletedAt, updatedAt: deletedAt })),

            /** Replaces a memory with a version it had (its fields, deleted or not): a restore. `false` when there is no such memory. */
            restoreOne: async (memory: Memory): Promise<boolean> => this.write('assistant.memory.restoreOne', (tx) => tx.collection(Memories).replaceOne(memory._id, memory)),

            /**
             * Every version of a memory, oldest first, with who made each change, when and what it did, from the change
             * records. Empty when there is no such memory.
             */
            history: async (id: Id): Promise<MemoryVersion[]> => {
                const versions: MemoryVersion[] = [];
                for (const entry of await this.ledger.collection(Memories).history(id)) {
                    if (!entry.value) continue; // never deleted from the database: a purge leaves nothing to show
                    const change = entry.change ? await this.ledger.getChange(entry.change) : undefined;
                    const meta = change?.meta as Partial<ChangeMeta> | undefined;
                    const { text, kind, topic, mode, agents, until, enabled, deletedAt } = entry.value;
                    versions.push({
                        version: entry.v,
                        text,
                        kind,
                        topic,
                        mode,
                        agents,
                        until,
                        enabled,
                        at: entry.at ?? entry.value.updatedAt,
                        action: change?.undoes !== undefined ? 'restored' : entry.v === 1 ? 'created' : (MEMORY_ACTION_OF[meta?.action ?? ''] ?? 'changed'),
                        // The server changes no memory of its own: its schema migrations change no field, and aren't shown.
                        by: meta?.by === 'jarvis' ? 'jarvis' : 'user',
                        ...(meta?.conversationId !== undefined ? { conversationId: meta.conversationId } : {}),
                        deleted: deletedAt !== null
                    });
                }
                return versions;
            }
        },

        /**
         * The transcripts (docs/scribe.md): each a record, its counts a tally with no history, and its rows records of
         * their own, written once. Nothing is deleted: a transcript's `deletedAt` is set instead.
         */
        transcript: {
            /** Every transcript, deleted ones too, oldest first. */
            findAll: async (): Promise<Transcript[]> => {
                const tallies = new Map((await this.ledger.collection(TranscriptTallies).find()).map((tally) => [tally._id, tally]));
                return (await this.ledger.collection(Transcripts).find({}, { sort: { _id: 1 } })).map((record) => transcriptOf(record, tallies.get(record._id)));
            },

            findOne: async (id: Id): Promise<Transcript | null> => {
                const record = await this.ledger.collection(Transcripts).get(id);
                return record ? transcriptOf(record, await this.ledger.collection(TranscriptTallies).get(id)) : null;
            },

            insertOne: async (transcript: Transcript): Promise<Id> =>
                this.write('assistant.transcript.insertOne', async (tx) => {
                    if (await tx.collection(Transcripts).get(transcript._id)) throw new Error(`There is a transcript ${transcript._id} already.`);
                    const { record, tally } = splitTranscript(transcript);
                    await tx.collection(Transcripts).insertOne(record);
                    await tx.collection(TranscriptTallies).insertOne(tally);
                    return transcript._id;
                }),

            /** Replaces a transcript as a whole (only the parts that changed are written). `false` when there is no such transcript. */
            replaceOne: async (transcript: Transcript): Promise<boolean> => this.write('assistant.transcript.replaceOne', (tx) => this.putTranscript(tx, transcript)),

            /**
             * Appends a row to a transcript, and, given, the transcript as it is after it (its count, end and people), in
             * the same change: the two always agree.
             */
            append: async (id: Id, row: TranscriptRow, after?: Transcript): Promise<void> =>
                this.write('assistant.transcript.append', async (tx) => {
                    await tx.collection(TranscriptRows).insertOne({ transcriptId: id, row: structuredClone(row) });
                    if (after) await this.putTranscript(tx, after);
                }),

            /** A transcript's rows, in order. `bad` is always 0: a damaged record is the database's to report (`npm run db -- check`). */
            rows: async (id: Id): Promise<{ rows: TranscriptRow[]; bad: number }> => {
                const records = await this.ledger.collection(TranscriptRows).children(id);
                return { rows: records.sort((a, b) => a._id - b._id).map((record) => record.row), bad: 0 };
            }
        },

        /** Whether Jarvis is writing the transcripts: off the record until a time, or on (docs/scribe.md). */
        scribe: {
            get: async (): Promise<ScribeState> => this.getSetting('scribe', { offUntil: null }),
            set: async (state: ScribeState): Promise<void> => this.setSetting('assistant.scribe.set', 'scribe', state, { offUntil: null })
        },

        /** What was changed about each tool (docs/tools.md, Data). A tool with no record has its defaults. */
        toolState: {
            findAll: async (): Promise<ToolState[]> => (await this.ledger.collection(ToolStates).find()).map(withoutId),
            /** Keeps a tool's state, replacing the one before; one that changes nothing any more is removed. */
            set: async (state: ToolState): Promise<void> => {
                await this.write('assistant.toolState.set', async (tx) => {
                    const states = tx.collection(ToolStates);
                    const before = await states.findOne({ name: state.name });
                    if (Object.keys(state).length > 1) await this.upsertBy(states, { name: state.name }, state);
                    else if (before) await states.deleteOne(idOf(before));
                });
            }
        },

        /** The effects' switches (docs/tools.md, Effects). */
        toolEffects: {
            get: async (): Promise<ToolEffects> => this.getSetting('toolEffects', { ...DEFAULT_TOOL_EFFECTS }),
            set: async (effects: ToolEffects): Promise<void> =>
                this.setSetting(
                    'assistant.toolEffects.set',
                    'toolEffects',
                    { read: effects.read, write: effects.write, destructive: effects.destructive, external: effects.external },
                    { ...DEFAULT_TOOL_EFFECTS }
                )
        },

        /** The providers turned off as a whole (docs/tools.md, Data): the ids; a provider not in it is on. */
        toolProvider: {
            findOff: async (): Promise<string[]> => this.getSetting('toolProvidersOff', []),
            setOff: async (id: string, off: boolean): Promise<void> => {
                const now = await this.getSetting('toolProvidersOff', []);
                if (now.includes(id) === off) return;
                await this.setSetting('assistant.toolProvider.setOff', 'toolProvidersOff', off ? [...now, id] : now.filter((item) => item !== id), []);
            }
        },

        /** The notifications sent to the owner (docs/notifications.md). */
        notification: {
            /** Every notification, in the order they were added. */
            findAll: async (): Promise<Notification[]> => this.ledger.collection(Notifications).find(),

            findOne: async (id: Id): Promise<Notification | null> => (await this.ledger.collection(Notifications).get(id)) ?? null,

            /** Adds one; then, past `max`, removes the oldest that are done (never one still sending or waiting). */
            insertOne: async (notification: Notification, max: number): Promise<Id> =>
                this.write('assistant.notification.insertOne', async (tx) => {
                    const notifications = tx.collection(Notifications);
                    if (await notifications.get(notification._id)) throw new Error(`There is a notification ${notification._id} already.`);
                    await notifications.insertOne(notification);
                    const all = await notifications.find();
                    let extra = all.length - max;
                    for (const item of all) {
                        if (extra <= 0) break;
                        if (item.status === 'sending' || item.status === 'waiting') continue;
                        await notifications.deleteOne(item._id);
                        extra--;
                    }
                    return notification._id;
                }),

            /** Replaces every field except `_id` and `createdAt`; `false` when there is no such notification. */
            replaceOne: async (notification: Notification): Promise<boolean> => this.replaceKeepingCreatedAt('assistant.notification.replaceOne', Notifications, notification)
        },

        /** The timers, alarms, reminders and tasks (docs/schedules.md). */
        schedule: {
            /** Every schedule, in the order they were added. */
            findAll: async (): Promise<Schedule[]> => this.ledger.collection(Schedules).find(),

            findOne: async (id: Id): Promise<Schedule | null> => (await this.ledger.collection(Schedules).get(id)) ?? null,

            insertOne: async (schedule: Schedule): Promise<Id> => this.insertNew('assistant.schedule.insertOne', Schedules, schedule, `There is a schedule ${schedule._id} already.`),

            /** Replaces every field except `_id` and `createdAt`; `false` when there is no such schedule. */
            replaceOne: async (schedule: Schedule): Promise<boolean> => this.replaceKeepingCreatedAt('assistant.schedule.replaceOne', Schedules, schedule),

            /** `false` when there is no such schedule. */
            deleteOne: async (id: Id): Promise<boolean> => this.write('assistant.schedule.deleteOne', (tx) => tx.collection(Schedules).deleteOne(id))
        },

        /** What is kept about each saved script: when you last allowed it (docs/scripts.md). The scripts are files. */
        script: {
            findAll: async (): Promise<ScriptRecord[]> => (await this.ledger.collection(Scripts).find()).map(withoutId),

            findOne: async (name: string): Promise<ScriptRecord | null> => {
                const found = await this.ledger.collection(Scripts).findOne({ name });
                return found ? withoutId(found) : null;
            },

            /** Adds it, or replaces the one of its name. */
            upsert: async (record: ScriptRecord): Promise<void> => {
                await this.write('assistant.script.upsert', async (tx) => {
                    const scripts = tx.collection(Scripts);
                    const stored = await scripts.findOne({ name: record.name });
                    if (stored && JSON.stringify(ScriptRecordSchema.encode(withoutId(stored))) === JSON.stringify(ScriptRecordSchema.encode(record))) return;
                    await this.upsertBy(scripts, { name: record.name }, record);
                });
            },

            /** `false` when there is none of that name. */
            deleteOne: async (name: string): Promise<boolean> => this.write('assistant.script.deleteOne', async (tx) => (await tx.collection(Scripts).deleteMany({ name })) > 0)
        },

        /** The runs of scripts, commands and one-offs, oldest first (docs/scripts.md, The run's record). */
        scriptRun: {
            findAll: async (): Promise<ScriptRun[]> => this.ledger.collection(ScriptRuns).find(),

            findOne: async (id: Id): Promise<ScriptRun | null> => (await this.ledger.collection(ScriptRuns).get(id)) ?? null,

            insertOne: async (run: ScriptRun): Promise<Id> => this.insertNew('assistant.scriptRun.insertOne', ScriptRuns, run, `There is a run ${run._id} already.`),

            /** Replaces every field except `_id`; `false` when there is no such run. */
            replaceOne: async (run: ScriptRun): Promise<boolean> => this.write('assistant.scriptRun.replaceOne', (tx) => tx.collection(ScriptRuns).replaceOne(run._id, run)),

            /** Deletes these runs; how many there were. */
            deleteMany: async (ids: Id[]): Promise<number> => {
                const gone = new Set(ids);
                return this.write('assistant.scriptRun.deleteMany', (tx) => tx.collection(ScriptRuns).deleteMany((run) => gone.has(run._id)));
            }
        },

        /** The rules you gave with Always (docs/scripts.md, The rules). No script or file edit reaches them. */
        scriptRule: {
            findAll: async (): Promise<ScriptRule[]> => this.ledger.collection(ScriptRules).find(),

            findOne: async (id: Id): Promise<ScriptRule | null> => (await this.ledger.collection(ScriptRules).get(id)) ?? null,

            insertOne: async (rule: ScriptRule): Promise<Id> => this.insertNew('assistant.scriptRule.insertOne', ScriptRules, rule, `There is a rule ${rule._id} already.`),

            /** Replaces every field except `_id`; `false` when there is no such rule. */
            replaceOne: async (rule: ScriptRule): Promise<boolean> => this.write('assistant.scriptRule.replaceOne', (tx) => tx.collection(ScriptRules).replaceOne(rule._id, rule)),

            /** `false` when there is no such rule. */
            deleteOne: async (id: Id): Promise<boolean> => this.write('assistant.scriptRule.deleteOne', (tx) => tx.collection(ScriptRules).deleteOne(id))
        },

        /** The folders scripts and commands may reach (docs/scripts.md, The sandbox folder): only you add to them. */
        scriptFolder: {
            findAll: async (): Promise<ScriptFolder[]> => this.ledger.collection(ScriptFolders).find(),

            insertOne: async (folder: ScriptFolder): Promise<Id> =>
                this.write('assistant.scriptFolder.insertOne', async (tx) => {
                    const folders = tx.collection(ScriptFolders);
                    if ((await folders.count((item) => item._id === folder._id || item.path === folder.path)) > 0) throw new Error(`There is a folder ${folder.path} already.`);
                    return folders.insertOne(folder);
                })
        },

        /** The to-do lists (docs/todos.md). Deleting one deletes its to-dos with it. */
        todoList: {
            /** Every list, in order. */
            findAll: async (): Promise<TodoList[]> => this.ledger.collection(TodoLists).find(),

            findOne: async (id: Id): Promise<TodoList | null> => (await this.ledger.collection(TodoLists).get(id)) ?? null,

            /** Adds a list, and its to-dos (an import), in one change. */
            insertOne: async (list: TodoList, todos: Todo[] = []): Promise<Id> =>
                this.write('assistant.todoList.insertOne', async (tx) => {
                    const lists = tx.collection(TodoLists);
                    if (await lists.get(list._id)) throw new Error(`There is a to-do list ${list._id} already.`);
                    await lists.insertOne(list);
                    await tx.collection(Todos).insertMany(todos);
                    return list._id;
                }),

            /** Replaces every field except `_id` and `createdAt`; `false` when there is no such list. */
            replaceOne: async (list: TodoList): Promise<boolean> =>
                this.write('assistant.todoList.replaceOne', async (tx) => {
                    const lists = tx.collection(TodoLists);
                    const stored = await lists.get(list._id);
                    if (!stored) return false;
                    await lists.replaceOne(list._id, { ...list, createdAt: stored.createdAt });
                    // A heading that is gone: its to-dos go to the top of the list.
                    const headings = new Set(list.headings.map((heading) => heading._id));
                    await tx.collection(Todos).updateMany((todo) => todo.listId === list._id && todo.headingId !== null && !headings.has(todo.headingId), { headingId: null });
                    return true;
                }),

            /** Deletes the list and its to-dos; `false` when there is no such list. */
            deleteOne: async (id: Id): Promise<boolean> => this.write('assistant.todoList.deleteOne', (tx) => tx.collection(TodoLists).deleteOne(id)),

            /** Sets lists' places in the panel (`order`), in one change: the one moved first, so the change reads as it. */
            setOrder: async (orders: { id: Id; order: number }[], at: Date): Promise<void> =>
                this.write('assistant.todoList.setOrder', async (tx) => {
                    for (const { id, order } of orders) await tx.collection(TodoLists).updateOne(id, { order, updatedAt: at });
                })
        },

        /** The to-dos of every list (docs/todos.md). */
        todo: {
            /** Every to-do, of every list. */
            findAll: async (): Promise<Todo[]> => this.ledger.collection(Todos).find(),

            findOne: async (id: Id): Promise<Todo | null> => (await this.ledger.collection(Todos).get(id)) ?? null,

            insertOne: async (todo: Todo): Promise<Id> => this.insertNew('assistant.todo.insertOne', Todos, todo, `There is a to-do ${todo._id} already.`),

            /** Replaces each one's fields except `_id` and `createdAt`, in one change; how many there were. */
            replaceMany: async (todos: Todo[]): Promise<number> =>
                this.write('assistant.todo.replaceMany', async (tx) => {
                    const collection = tx.collection(Todos);
                    let found = 0;
                    for (const todo of todos) {
                        const stored = await collection.get(todo._id);
                        if (!stored) continue;
                        await collection.replaceOne(todo._id, { ...todo, createdAt: stored.createdAt });
                        found++;
                    }
                    return found;
                }),

            /** Deletes these, in one change; how many there were. */
            deleteMany: async (ids: Id[]): Promise<number> => {
                const gone = new Set(ids);
                return this.write('assistant.todo.deleteMany', (tx) => tx.collection(Todos).deleteMany((todo) => gone.has(todo._id)));
            },

            /**
             * The stages changed on the Now board (docs/todos.md, Stages), in one change: the `todo` settings section as
             * written, and the to-dos of the stages removed, back in their lists (`todos`, as they are after).
             */
            setStages: async (section: JsonObject | null, todos: Todo[]): Promise<void> =>
                this.write('assistant.todo.setStages', async (tx) => {
                    await this.putSection(tx, 'todo', section);
                    const collection = tx.collection(Todos);
                    for (const todo of todos) {
                        const stored = await collection.get(todo._id);
                        if (stored) await collection.replaceOne(todo._id, { ...todo, createdAt: stored.createdAt });
                    }
                })
        },

        /** The instructions every agent shares; null until first set. */
        sharedPrompt: {
            get: async (): Promise<string | null> => {
                const found = await this.ledger.collection(Settings).findOne({ key: 'sharedPrompt' });
                return found?.key === 'sharedPrompt' ? found.value : null;
            },
            set: async (text: string): Promise<void> => this.setSetting('assistant.sharedPrompt.set', 'sharedPrompt', text, undefined)
        },

        /** The conversation opened last, on any screen or device; null: New, or none yet (docs/conversations.md). */
        lastConversation: {
            get: async (): Promise<Id | null> => (await this.ledger.collection(States).findOne({ key: 'lastConversation' }))?.value ?? null,
            set: async (id: Id | null): Promise<void> => {
                await this.write('assistant.lastConversation.set', async (tx) => {
                    const states = tx.collection(States);
                    const stored = await states.findOne({ key: 'lastConversation' });
                    if ((stored?.value ?? null) === id) return;
                    await this.upsertBy(states, { key: 'lastConversation' }, { key: 'lastConversation', value: id });
                });
            }
        },

        conversation: {
            /** Every conversation's summary, in no order. */
            findAllSummaries: async (): Promise<ConversationSummary[]> => (await this.ledger.collection(Conversations).find()).map((record) => this.summaryOf(record)),

            /** The conversation with its messages, in order; `null` when there is no such conversation. */
            findOne: async (id: Id): Promise<Conversation | null> => {
                const record = await this.ledger.collection(Conversations).get(id);
                if (!record) return null;
                const messages = (await this.ledger.collection(Messages).children(id)).sort((a, b) => a.position - b.position || a._id - b._id);
                return { ...record, updatedAt: later(record.updatedAt, this.threads.get(id)?.lastAt ?? null), messages: messages.map(messageOf) };
            },

            /** The conversation and its messages, in one change. Throws when the id is taken. */
            insertOne: async (conversation: Conversation): Promise<Id> => {
                const { messages, ...record } = structuredClone(conversation);
                await this.writeThread(conversation._id, 'assistant.conversation.insertOne', async (tx, thread) => {
                    if (await tx.collection(Conversations).get(record._id)) throw new Error(`There is a conversation ${record._id} already.`);
                    await tx.collection(Conversations).insertOne(record);
                    if (messages.length) await tx.collection(Messages).insertMany(messages.map((message, position) => ({ ...message, conversationId: record._id, position })));
                    Object.assign(thread, { count: 0, preview: '', previewFound: false, lastAt: null });
                    added(thread, messages);
                });
                return conversation._id;
            },

            /** Sets the title, the pin, the model, effort or temperature (`null`: none), the agent or `updatedAt`; `false` when there is no such conversation. */
            update: async (id: Id, change: ConversationChange): Promise<boolean> =>
                this.write('assistant.conversation.update', async (tx) => {
                    const conversations = tx.collection(Conversations);
                    const stored = await conversations.get(id);
                    if (!stored) return false;
                    const conversation: ConversationRecord = { ...stored };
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
                    if (!sameJson(conversation, stored)) await conversations.replaceOne(id, conversation);
                    return true;
                }),

            /**
             * Adds messages at the end, each a record of its own: the conversation isn't written. `false` when there is no such
             * conversation. `changed`: an earlier message of the conversation as it is now, written in the same change (a
             * reply whose form was answered late, docs/a2ui.md).
             */
            appendMessages: async (id: Id, messages: ConversationMessage[], changed?: ConversationMessage): Promise<boolean> => {
                if (messages.length === 0 && !changed) return (await this.ledger.collection(Conversations).get(id)) !== undefined;
                const copies = structuredClone(messages);
                const earlier = changed ? structuredClone(changed) : undefined;
                return this.writeThread(id, 'assistant.conversation.appendMessages', async (tx, thread) => {
                    if (!(await tx.collection(Conversations).get(id))) return false;
                    if (earlier) {
                        const old = await tx.collection(Messages).get(earlier._id);
                        if (!old || old.conversationId !== id) return false;
                        await tx.collection(Messages).replaceOne(earlier._id, { ...earlier, conversationId: id, position: old.position });
                    }
                    if (copies.length) await tx.collection(Messages).insertMany(copies.map((message, index) => ({ ...message, conversationId: id, position: thread.count + index })));
                    added(thread, copies);
                    return true;
                });
            },

            /**
             * Puts `message` in the place of the message `messageId` (a stopped reply written again). `false` when there is
             * no such conversation or message.
             */
            replaceMessage: async (id: Id, messageId: Id, message: ConversationMessage): Promise<boolean> => {
                const copy = structuredClone(message);
                return this.writeThread(id, 'assistant.conversation.replaceMessage', async (tx, thread) => {
                    const messages = tx.collection(Messages);
                    const old = await messages.get(messageId);
                    if (!old || old.conversationId !== id) return false;
                    const record: MessageRecord = { ...copy, conversationId: id, position: old.position };
                    if (copy._id === messageId) await messages.replaceOne(messageId, record);
                    else {
                        await messages.deleteOne(messageId);
                        await messages.insertOne(record);
                    }
                    thread.lastAt = new Date(copy.createdAt);
                    return true;
                });
            },

            /** Deletes the conversation and its messages, in one change; `false` when there is no such conversation. */
            deleteOne: async (id: Id): Promise<boolean> => {
                const deleted = await this.write('assistant.conversation.deleteOne', (tx) => tx.collection(Conversations).deleteOne(id));
                this.threads.delete(id);
                return deleted;
            }
        }
    };

    /**
     * Records (docs/records.md): the `user.*` collections the owner keeps by talking, made while running, their fields
     * kept as JSON Schema in their record in collection 0 and their words in its `info`. The queries take the collection's
     * name, and refuse any that isn't `user.*`: nothing here reaches Jarvis's own. Each write is one change, with who made it.
     */
    readonly records = {
        /** Every `user.*` collection, in the order they were made. */
        collections: (): StoredRecordCollection[] => this.ledger.listCollections().flatMap((info) => (isUserCollection(info.name) ? [this.storedCollection(info)] : [])),

        /** One, by its whole name; `null` when there is none. */
        collection: (name: string): StoredRecordCollection | null => {
            const info = isUserCollection(name) ? this.ledger.listCollections().find((item) => item.name === name) : undefined;
            return info ? this.storedCollection(info) : null;
        },

        /** Makes a collection, its schema and words in its record; kept for ever, loaded at start. */
        create: async (name: string, stored: { schema: Record<string, unknown>; info: RecordInfo }): Promise<ChangeInfo | null> =>
            this.writeCollection('records.create', name, (ledger) => ledger.createCollection(name, { schema: stored.schema, info: stored.info, history: 'forever', load: 'start' })),

        /**
         * Its words (`info`), and its fields: a new schema with the steps from the version before, which carries the records
         * over and checks each, in the same change (a schema's change isn't undone).
         */
        update: async (name: string, change: { info?: RecordInfo; schema?: RecordSchemaChange }): Promise<ChangeInfo | null> =>
            this.writeCollection('records.update', name, (ledger) =>
                ledger.updateCollection(name, {
                    ...(change.info ? { info: change.info } : {}),
                    ...(change.schema ? { schema: change.schema.schema, migrate: change.schema.steps } : {})
                })
            ),

        /** Renames it: its number stays, no record is touched. */
        rename: async (from: string, to: string): Promise<ChangeInfo | null> => this.writeCollection('records.rename', from, (ledger) => ledger.renameCollection(from, this.userName(to))),

        /** Deletes it and every record, in one change: undone like any. */
        drop: async (name: string): Promise<ChangeInfo | null> => this.writeCollection('records.drop', name, (ledger) => ledger.dropCollection(name)),

        /** Gone from the file, every version: never undone. */
        purge: async (name: string): Promise<ChangeInfo | null> => this.writeCollection('records.purge', name, (ledger) => ledger.purgeCollection(name)),

        /** Its records, as stored. */
        all: async (name: string): Promise<RecordRow[]> => this.ledger.collection<RecordRow>(this.userName(name)).find(),

        /** One record; `null` when there is none. */
        get: async (name: string, id: Id): Promise<RecordRow | null> => (await this.ledger.collection<RecordRow>(this.userName(name)).get(id)) ?? null,

        /** When the newest record was added: its first version's change; `null` when there is none. */
        lastAdded: async (name: string): Promise<Date | null> => {
            const collection = this.ledger.collection(this.userName(name));
            const [newest] = await collection.entries({ order: -1, limit: 1 });
            if (!newest) return null;
            return (await collection.versions(newest.id))[0]?.at ?? null;
        },

        /** Adds them, in one change; their ids. The ledger checks each against the collection's schema. */
        insertMany: async (name: string, records: Record<string, unknown>[]): Promise<Id[]> => this.write('records.insertMany', async (tx) => tx.collection(this.userName(name)).insertMany(records)),

        /** Writes each as it is now, in one change; `false` when one isn't there (and nothing is written). */
        replaceMany: async (name: string, records: RecordRow[]): Promise<boolean> =>
            this.write('records.replaceMany', async (tx) => {
                const collection = tx.collection(this.userName(name));
                for (const record of records) if (!(await collection.get(record._id))) return false;
                for (const record of records) await collection.replaceOne(record._id, record);
                return true;
            }),

        /** Deletes them, in one change (each a version with no body, undone like any); how many were there. */
        deleteMany: async (name: string, ids: Id[]): Promise<number> =>
            this.write('records.deleteMany', async (tx) => {
                const collection = tx.collection(this.userName(name));
                let count = 0;
                for (const id of ids) if (await collection.deleteOne(id)) count++;
                return count;
            })
    };

    /**
     * The changes themselves (docs/undo.md): read, undone, redone (an undo undone) and a record put back to a version.
     * Undo and revert are changes no model made: the database's own lists, and then the models that follow these
     * records (`follow`), are brought in step before they resolve.
     */
    readonly change = {
        /** The changes, newest first (`before`: the next page's cursor). */
        list: async (options: ListChangesOptions): Promise<ChangeInfo[]> => this.ledger.listChanges(options),

        findOne: async (id: Id): Promise<ChangeInfo | null> => (await this.ledger.getChange(id)) ?? null,

        /** A record's versions, oldest first, from the index (no body read): empty when there is none. */
        versions: async (collection: string, id: Id): Promise<VersionEntry[]> => this.ledger.collection(collection).versions(id),

        /** One version of a record: `null` a delete, `undefined` not kept. */
        version: async (collection: string, id: Id, v: number): Promise<unknown> => this.ledger.collection(collection).version(id, v),

        /** The latest change still in effect that passes `test` (its meta, and the records it wrote). */
        latestUndoable: async (test: UndoableTest): Promise<ChangeInfo | null> => this.ledger.latestUndoable(test),

        /**
         * Takes a change back, whole, as a new change (redo: an undo's undo). Throws the ledger's refusals (`conflict`,
         * `not-undoable`, `not-found`), or a preparer's.
         */
        undo: async (id: Id): Promise<ChangeInfo> => {
            const change = await this.ledger.getChange(id);
            if (change) await this.prepared(change.records.map((record) => ({ collection: record.collection, id: record.id, to: record.v - 1, wrote: record.v })));
            return this.followed(await this.ledger.as(this.meta('system.change.undo')).undo(id));
        },

        /** Writes version `v` of a record again as its newest (a delete, if it was one). `null` when there is no such version, or it is what the record is now. */
        revert: async (collection: string, id: Id, v: number): Promise<ChangeInfo | null> => {
            await this.prepared([{ collection, id, to: v }]);
            let found = false;
            const change = await this.ledger.change({ ...this.meta('system.change.revert') }, async (tx) => {
                found = await tx.collection(collection).revert(id, v);
            });
            return found && change ? this.followed(change) : null;
        },

        /** Calls `listener` after each change, for each record it wrote (the ledger's `watch`), on this file and any opened after. */
        watch: (listener: (event: ChangeEvent) => void): void => {
            this.watchers.add(listener);
        },

        /** Calls `follow` after each undo, redo or revert that wrote a record of these collections. */
        follow: (collections: readonly string[], follow: ChangeFollower): void => {
            this.followers.push({ collections: new Set(collections), follow });
        },

        /** Calls `prepare` before each undo, redo or revert of a record of these collections; what it throws refuses it. */
        prepare: (collections: readonly string[], prepare: UndoPreparer): void => {
            this.preparers.push({ collections: new Set(collections), prepare });
        }
    };

    /**
     * The workspace's files' history (docs/ledger-db.md, The workspace's history): a record per file (`workspace.file`),
     * read when asked for, its versions kept for the days set; each version's bytes a record of `workspace.content`,
     * written once, the same bytes stored once. The files themselves stay on disk: the workspace model writes them.
     */
    readonly workspace = {
        file: {
            /** Every file's record now. Each is read from the file. */
            findAll: async (): Promise<WorkspaceFile[]> => this.ledger.collection(WorkspaceFiles).find(),

            findOne: async (id: Id): Promise<WorkspaceFile | null> => (await this.ledger.collection(WorkspaceFiles).get(id)) ?? null,

            /** Whether a file was ever recorded: the first start records them all. */
            any: async (): Promise<boolean> => {
                const files = this.ledger.collection(WorkspaceFiles);
                return (await files.entries({ limit: 1 })).length > 0 || (await files.entries({ deleted: true, limit: 1 })).length > 0;
            },

            /** The files deleted, each as its last version before the delete: to bring the record back when a file comes back at its path. */
            deleted: async (): Promise<WorkspaceFile[]> => (await this.workspace.file.deletions()).map((deletion) => deletion.record),

            /** The files deleted, each its last version before the delete, with when and by which change (the delete's): the Trash's. */
            deletions: async (): Promise<WorkspaceDeletion[]> => {
                const files = this.ledger.collection(WorkspaceFiles);
                const out: WorkspaceDeletion[] = [];
                for (const entry of await files.entries({ deleted: true })) {
                    const versions = await files.versions(entry.id);
                    const last = [...versions].reverse().find((version) => !version.deleted);
                    const record = last ? await files.version(entry.id, last.v) : null;
                    const gone = versions.at(-1);
                    if (record) out.push({ record, at: gone?.at ?? null, change: gone?.change ?? 0 });
                }
                return out;
            },

            /**
             * Forgets deleted files for good, every version (Empty trash, docs/workspace.md): a change of its own, which can't
             * be undone. The contents only they pointed to go at the next compaction.
             */
            purge: async (ids: Id[]): Promise<void> => {
                if (ids.length) await this.ledger.as(this.meta('workspace.purge')).collection(WorkspaceFiles).purge(ids);
            },

            /** A file's versions, oldest first, from the index. */
            versions: async (id: Id): Promise<VersionEntry[]> => this.ledger.collection(WorkspaceFiles).versions(id),

            /** One version: `null` a delete, `undefined` not kept. */
            version: async (id: Id, v: number): Promise<WorkspaceFile | null | undefined> => this.ledger.collection(WorkspaceFiles).version(id, v),

            /**
             * Writes these files' new versions as one change, with who made it: each with its content (the same bytes stored
             * once), or a delete. What is the same as now writes nothing. The records as they are after it, in the order given.
             */
            write: async (action: string, items: WorkspaceWrite[]): Promise<{ change: ChangeInfo | null; files: (WorkspaceFile | { _id: Id; deleted: true })[] }> => {
                const byHash = await this.contentIndex();
                const added = new Map<string, Id>();
                const files: (WorkspaceFile | { _id: Id; deleted: true })[] = [];
                const meta = this.meta(action);
                const change = await this.ledger.change({ ...meta }, async (tx) => {
                    const records = tx.collection(WorkspaceFiles);
                    const contents = tx.collection(WorkspaceContents);
                    const trash = tx.collection(WorkspaceTrashCollection);
                    for (const item of items) {
                        if ('deleted' in item) {
                            await records.deleteOne(item.id);
                            if (item.trash) await trash.insertOne(this.trashRecord(item.trash, item.id, meta));
                            files.push({ _id: item.id, deleted: true });
                            continue;
                        }
                        if (item.untrash !== undefined) await trash.deleteOne(item.untrash);
                        let content: Id | null = null;
                        if (item.data) {
                            // Held already (and not let go by a compaction since), or made now.
                            const known = added.get(item.file.hash) ?? byHash.get(item.file.hash);
                            if (known !== undefined && (added.has(item.file.hash) || (await contents.versions(known)).length > 0)) content = known;
                            else {
                                content = await contents.insertOne(new Uint8Array(item.data));
                                added.set(item.file.hash, content);
                            }
                        }
                        const record = { ...item.file, content };
                        const id = await records.upsert(item.id !== undefined ? { ...record, _id: item.id } : record);
                        files.push({ ...record, _id: id });
                    }
                });
                for (const [hash, id] of added) byHash.set(hash, id);
                if (change) this.noted(change);
                return { change, files };
            }
        },

        content: {
            /** A content's bytes; `null` when it isn't there (let go by a compaction). */
            get: async (id: Id): Promise<Buffer | null> => {
                const bytes = await this.ledger.collection(WorkspaceContents).get(id);
                return bytes ? Buffer.from(bytes) : null;
            }
        },

        /**
         * The files moved to the trash (docs/workspace.md, Trash): a record each while it is in `system/trash/`. Added with
         * the file's delete (`file.write`), or on its own when an undo moves a file there; no history.
         */
        trash: {
            findAll: async (): Promise<WorkspaceTrash[]> => this.ledger.collection(WorkspaceTrashCollection).find(),

            /** A file moved to the trash by an undo or a redo: who made that change, and when. */
            add: async (input: WorkspaceTrashInput, file: Id): Promise<void> => {
                const meta = this.meta('workspace.trash');
                await this.ledger.change({ ...meta }, async (tx) => {
                    await tx.collection(WorkspaceTrashCollection).insertOne(this.trashRecord(input, file, meta));
                });
            },

            /** The records of files gone from the trash (restored, emptied, or let go by age). */
            remove: async (ids: Id[]): Promise<void> => {
                if (!ids.length) return;
                await this.ledger.change({ ...this.meta('workspace.trash.remove') }, async (tx) => {
                    const trash = tx.collection(WorkspaceTrashCollection);
                    for (const id of ids) await trash.deleteOne(id);
                });
            }
        },

        /** How long old versions are kept (the setting `workspace.history.days`): the collection's rule, let go of at the next compaction. */
        setDays: async (days: number): Promise<void> => {
            await this.ledger.as({ by: 'system', action: 'workspace.days' }).updateCollection(WorkspaceFiles.name, { history: { days } });
        }
    };

    /** Each plugin's own data (docs/plugins.md): values by key, JSON, under the plugin's id. */
    readonly plugins = {
        /** A copy of the value, or undefined when it was never set. */
        get: async (plugin: string, key: string): Promise<unknown> => (await this.ledger.collection(PluginValues).findOne({ plugin, key }))?.value,

        /** Sets the value, as JSON (a `Date` becomes its ISO string); writes nothing when it is the same. `undefined` removes it. */
        set: async (plugin: string, key: string, value: unknown): Promise<void> => {
            const json = value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as PluginValue['value']);
            await this.write('plugins.set', async (tx) => {
                const values = tx.collection(PluginValues);
                const stored = await values.findOne({ plugin, key });
                if (JSON.stringify(stored?.value) === JSON.stringify(json)) return;
                if (json === undefined) await values.deleteOne(idOf(stored));
                else await this.upsertBy(values, { plugin, key }, { plugin, key, value: json });
            });
        }
    };

    /**
     * The settings set in the app (docs/settings.md), as written: a record per section, per engine and per plugin, each
     * change kept with who made it. They are checked by the settings model, not here: this only keeps them.
     */
    readonly settings = {
        /** Every setting as written. */
        findAll: async (): Promise<StoredSettings> => {
            const sections: StoredSettings['sections'] = {};
            for (const record of await this.ledger.collection(SettingSections).find()) sections[record.key] = record.value;
            const engines = (await this.ledger.collection(EngineSettings).find({}, { sort: { _id: 1 } })).map((record) => ({ ...record.entry, id: record.id }));
            const plugins: StoredSettings['plugins'] = {};
            for (const record of await this.ledger.collection(PluginSettings).find()) plugins[record.plugin] = record.value;
            return { sections, engines, plugins };
        },

        /** Sets a section; `null` removes it (its defaults then). Writes nothing when it is the same. */
        setSection: async (key: SettingSection, value: JsonObject | null): Promise<void> => {
            await this.write('settings.setSection', async (tx) => this.putSection(tx, key, value));
        },

        /** Sets an engine by its id (a new one goes last, a changed one keeps its place); `null` removes it. */
        setEngine: async (id: string, entry: JsonObject | null): Promise<void> => {
            await this.write('settings.setEngine', async (tx) => {
                const engines = tx.collection(EngineSettings);
                const stored = await engines.findOne({ id });
                const value = entry === null ? null : asJson({ ...entry, id });
                if (value === null) {
                    if (stored) await engines.deleteOne(idOf(stored));
                } else if (!stored) await engines.insertOne({ id, entry: value } as never);
                else if (!sameJson(stored.entry, value)) await engines.replaceOne(idOf(stored), { id, entry: value } as never);
            });
        },

        /** Sets a plugin's settings; `null` removes them. */
        setPlugin: async (plugin: string, value: JsonObject | null): Promise<void> => {
            await this.write('settings.setPlugin', async (tx) => this.putPlugin(tx, plugin, value));
        },

        /**
         * Puts these settings in place of every one, in one change (an import): what is the same isn't written, what is
         * missing is removed. Engines whose order changed are written again in the new order.
         */
        replaceAll: async (settings: StoredSettings): Promise<void> => {
            await this.write('settings.replaceAll', async (tx) => {
                const sections = tx.collection(SettingSections);
                for (const record of await sections.find()) if (!(record.key in settings.sections)) await sections.deleteOne(idOf(record));
                for (const [key, value] of Object.entries(settings.sections)) await this.putSection(tx, key as SettingSection, value ?? null);

                const engines = tx.collection(EngineSettings);
                const stored = await engines.find({}, { sort: { _id: 1 } });
                const wanted = settings.engines.map((entry) => asJson(entry));
                const ids = (list: { id?: unknown }[]) => list.map((item) => item.id).join('\n');
                if (ids(stored) !== ids(wanted)) {
                    for (const record of stored) await engines.deleteOne(idOf(record));
                    for (const entry of wanted) await engines.insertOne({ id: entry.id, entry } as never);
                } else {
                    for (const [index, record] of stored.entries())
                        if (!sameJson(record.entry, wanted[index])) await engines.replaceOne(idOf(record), { id: record.id, entry: wanted[index] } as never);
                }

                const plugins = tx.collection(PluginSettings);
                for (const record of await plugins.find()) if (!(record.plugin in settings.plugins)) await plugins.deleteOne(idOf(record));
                for (const [plugin, value] of Object.entries(settings.plugins)) await this.putPlugin(tx, plugin, value);
            });
        }
    };

    /** The Vault (docs/vault.md): its key, wrapped, and its accounts, their secrets as stored (encrypted). */
    readonly vault = {
        key: {
            /** The vault key as kept (wrapped), or null before it is made. */
            get: async (): Promise<VaultKeyRecord | null> => {
                const found = await this.ledger.collection(VaultKeys).findOne();
                return found ? withoutId(found) : null;
            },

            /** Keeps the vault key (made, or wrapped again with another passphrase). */
            set: async (key: VaultKeyRecord): Promise<void> => {
                await this.write('vault.key.set', (tx) => this.upsertBy(tx.collection(VaultKeys), {}, key));
            }
        },
        account: {
            /** Every account, deleted ones too, oldest first. */
            findAll: async (): Promise<VaultAccountRecord[]> => (await this.ledger.collection(VaultAccounts).find()).map(withoutId),

            findOne: async (id: string): Promise<VaultAccountRecord | null> => {
                const found = await this.ledger.collection(VaultAccounts).findOne({ id });
                return found ? withoutId(found) : null;
            },

            insertOne: async (account: VaultAccountRecord): Promise<void> => {
                await this.write('vault.account.insertOne', async (tx) => {
                    const accounts = tx.collection(VaultAccounts);
                    if (await accounts.findOne({ id: account.id })) throw new Error(`There is already a Vault account "${account.id}".`);
                    await accounts.insertOne(account);
                });
            },

            /** Replaces the account with its id; `false` when there is none. */
            replaceOne: async (account: VaultAccountRecord): Promise<boolean> =>
                this.write('vault.account.replaceOne', async (tx) => {
                    const accounts = tx.collection(VaultAccounts);
                    const stored = await accounts.findOne({ id: account.id });
                    return stored ? accounts.replaceOne(idOf(stored), account) : false;
                }),

            /** Sets `usedAt`; `false` when there is no such account. */
            updateUsedAt: async (id: string, usedAt: Date): Promise<boolean> =>
                this.write('vault.account.updateUsedAt', async (tx) => {
                    const accounts = tx.collection(VaultAccounts);
                    const stored = await accounts.findOne({ id });
                    return stored ? accounts.updateOne(idOf(stored), { usedAt: new Date(usedAt) }) : false;
                })
        },
        /** The API keys (docs/vault.md, API keys), their values sealed. */
        apiKey: {
            /** Every API key, removed ones too. */
            findAll: async (): Promise<VaultApiKeyRecord[]> => (await this.ledger.collection(VaultApiKeys).find()).map(withoutId),

            findOne: async (id: string): Promise<VaultApiKeyRecord | null> => {
                const found = await this.ledger.collection(VaultApiKeys).findOne({ id });
                return found ? withoutId(found) : null;
            },

            /** Adds the key, or replaces the one with its id. */
            upsertOne: async (key: VaultApiKeyRecord): Promise<void> => {
                await this.write('vault.apiKey.upsertOne', (tx) => this.upsertBy(tx.collection(VaultApiKeys), { id: key.id }, key));
            }
        },
        /**
         * Reset (a forgotten passphrase): every account and API key and their history gone for good, purged from the file at
         * once, and a new key. Returns how many accounts went.
         */
        reset: async (key: VaultKeyRecord): Promise<number> => {
            const author = this.ledger.as(this.meta('vault.reset'));
            const accounts = await author.collection(VaultAccounts).ids();
            const apiKeys = await author.collection(VaultApiKeys).ids();
            const keys = await author.collection(VaultKeys).ids();
            if (accounts.length) await author.collection(VaultAccounts).purge(accounts);
            if (apiKeys.length) await author.collection(VaultApiKeys).purge(apiKeys);
            if (keys.length) await author.collection(VaultKeys).purge(keys);
            await author.collection(VaultKeys).insertOne(key);
            return accounts.length;
        }
    };

    /** Applications: the texts kept to read aloud (docs/reading.md). Where reading stopped is the reading model's, in memory. */
    readonly app = {
        reading: {
            /** Every text's summary, in no order. */
            findAllSummaries: async (): Promise<ReadingSummary[]> => structuredClone([...this.readingSummaries.values()]),

            /** The text; `null` when there is no such text. */
            findOne: async (id: Id): Promise<ReadingRecord | null> => (await this.ledger.collection(Readings).get(id)) ?? null,

            /** Throws when the id is taken. */
            insertOne: async (reading: ReadingRecord): Promise<Id> =>
                this.write('app.reading.insertOne', async (tx) => {
                    if (await tx.collection(Readings).get(reading._id)) throw new Error(`There is a text ${reading._id} already.`);
                    await tx.collection(Readings).insertOne(structuredClone(reading));
                    this.readingSummaries.set(reading._id, summarizeReading(reading));
                    return reading._id;
                }),

            /** Sets any of its title, text, pin and `updatedAt`. `false` when there is no such text; a change that changes nothing writes nothing. */
            update: async (id: Id, change: Partial<Omit<ReadingRecord, '_id' | 'createdAt'>>): Promise<boolean> =>
                this.write('app.reading.update', async (tx) => {
                    const readings = tx.collection(Readings);
                    const stored = await readings.get(id);
                    if (!stored) return false;
                    const changed = Object.fromEntries(Object.entries(structuredClone(change)).filter(([, value]) => value !== undefined));
                    const reading: ReadingRecord = { ...stored, ...changed };
                    if (!sameJson(reading, stored)) {
                        await readings.replaceOne(id, reading);
                        this.readingSummaries.set(id, summarizeReading(reading));
                    }
                    return true;
                }),

            /** Deletes the text; `false` when there is no such text. */
            deleteOne: async (id: Id): Promise<boolean> => {
                const deleted = await this.write('app.reading.deleteOne', (tx) => tx.collection(Readings).deleteOne(id));
                this.readingSummaries.delete(id);
                return deleted;
            }
        }
    };

    /** The open ledger. */
    private get ledger(): LedgerDB {
        if (!this.ledgerDb) throw new Error('The database is not open.');
        return this.ledgerDb;
    }

    /** A trash's record, with who deleted the file (the change's author) and when. */
    private trashRecord(input: WorkspaceTrashInput, file: Id, meta: ChangeMeta): Omit<WorkspaceTrash, '_id'> {
        const conversationId = meta.conversationId;
        return { ...input, file, deletedAt: new Date(), by: meta.by, ...(typeof conversationId === 'number' ? { conversationId } : {}) };
    }

    /** The meta of a change made now: who is making it (`change-meta.ts`), and the query. */
    private meta(action: string): ChangeMeta & Record<string, unknown> {
        const author = changeAuthor();
        return { ...author, action: author.action ?? action };
    }

    /**
     * One change: every write `build` makes through `tx` is written whole or not at all, with who made it. A record its
     * schema refuses throws and changes nothing. A change that changes nothing writes nothing.
     */
    private async write<R>(action: string, build: (tx: ChangeScope) => Promise<R>): Promise<R> {
        let result!: R;
        const change = await this.ledger.change({ ...this.meta(action) }, async (tx) => {
            result = await build(tx);
        });
        if (change) this.noted(change);
        return result;
    }

    /** A change that can be undone is noted in the context that made it: a request answers with it (`Jarvis-Change`). */
    private noted(change: ChangeInfo): void {
        if (change.records.some((record) => isKept(record.collection))) noteChange(change.id);
    }

    /** A `user.*` collection's name, or a refusal: Records' queries reach nothing of Jarvis's. */
    private userName(name: string): string {
        if (!isUserCollection(name)) throw new Error(`Records keeps only user.* collections, not ${name}.`);
        return name;
    }

    /** One change to a `user.*` collection's record, with who made it, noted for the request's `Jarvis-Change`. */
    private async writeCollection(action: string, name: string, write: (ledger: LedgerDB) => Promise<ChangeInfo | null>): Promise<ChangeInfo | null> {
        this.userName(name);
        const change = await write(this.ledger.as(this.meta(action)));
        if (change) this.noted(change);
        return change;
    }

    /** A collection as the ledger lists it, as Records reads it. */
    private storedCollection(info: { name: string; schema: unknown; info?: Record<string, unknown>; version: number; documents: number }): StoredRecordCollection {
        const words = RecordInfoSchema.safeParse(info.info ?? {});
        return { name: info.name, schema: info.schema, info: words.success ? words.data : { description: '' }, version: info.version, count: info.documents };
    }

    /**
     * How a `user.*` collection's records are named (docs/records.md, Naming for Undo): its noun and title field from its
     * info; one since deleted, from its name.
     */
    private userNaming(collection: string): CollectionNaming {
        const stored = this.ledgerDb ? this.records.collection(collection) : null;
        const fields = stored ? storedToFields(stored.schema, stored.info) : [];
        const title = titleFieldOf(fields, stored?.info.title);
        const kind = fields.find((field) => field.name === title)?.kind;
        return {
            noun: 'record',
            nounText: stored?.info.noun ?? nounFromName(collection),
            app: 'record',
            title: (record) => {
                const value = title ? (record as Record<string, unknown>)[title] : undefined;
                if (typeof value !== 'string') return value === undefined || value === null ? '' : String(value);
                if (kind === 'date') return formatDay(value, new Date());
                if (kind === 'datetime') return formatMoment(value, new Date());
                return value;
            }
        };
    }

    /**
     * A change no model made, written: the lists kept here (the conversations', the texts') read again for its records,
     * then each model following them told, in turn. One that fails is logged; the others are still told.
     */
    private async followed(change: ChangeInfo): Promise<ChangeInfo> {
        this.noted(change);
        const conversations = new Set<Id>();
        for (const record of change.records) {
            if (record.collection === Conversations.name) conversations.add(record.id);
            else if (record.collection === Messages.name) {
                const message = ((await this.ledger.collection(Messages).version(record.id, record.v)) ?? (await this.ledger.collection(Messages).version(record.id, record.v - 1))) as
                    MessageRecord | null | undefined;
                if (message) conversations.add(message.conversationId);
            } else if (record.collection === Readings.name) {
                const reading = await this.ledger.collection(Readings).get(record.id);
                if (reading) this.readingSummaries.set(reading._id, summarizeReading(reading));
                else this.readingSummaries.delete(record.id);
            }
        }
        for (const id of conversations) await this.loadThread(id);
        const touched = new Set(change.records.map((record) => record.collection));
        for (const follower of this.followers) {
            if (![...follower.collections].some((name) => touched.has(name))) continue;
            try {
                await follower.follow(change);
            } catch (error) {
                this.logger.warn({ err: error, change: change.id }, 'A model could not follow a change it didn’t make.');
            }
        }
        return change;
    }

    /** The preparers of these records told, in turn, before an undo or a revert; what one throws refuses it. */
    private async prepared(targets: UndoTarget[]): Promise<void> {
        for (const preparer of this.preparers) {
            const mine = targets.filter((target) => preparer.collections.has(target.collection));
            if (mine.length) await preparer.prepare(mine);
        }
    }

    /**
     * The files' content by the hash of its bytes, from every version of every file (one read each), the first time it is
     * needed; kept in step by `workspace.file.write`. A content a compaction let go of since is found missing when used.
     */
    private async contentIndex(): Promise<Map<string, Id>> {
        if (this.contentByHash) return this.contentByHash;
        const index = new Map<string, Id>();
        const files = this.ledger.collection(WorkspaceFiles);
        const ids = [...(await files.entries()), ...(await files.entries({ deleted: true }))].map((entry) => entry.id);
        for (const id of ids) {
            for (const version of await files.versions(id)) {
                if (version.deleted) continue;
                const record = await files.version(id, version.v);
                if (record?.content) index.set(record.hash, record.content);
            }
        }
        this.contentByHash = index;
        return index;
    }

    /** Adds a record whose `_id` must be new; throws `exists` when it isn't. */
    private async insertNew<T extends { _id: number }>(action: string, declaration: CollectionDeclaration<T>, record: T, exists: string): Promise<Id> {
        return this.write(action, async (tx) => {
            const collection = tx.collection(declaration);
            if (await collection.get(record._id)) throw new Error(exists);
            return collection.insertOne(record as never);
        });
    }

    /** Replaces every field except `_id` and `createdAt`; `false` when there is no such record. */
    private async replaceKeepingCreatedAt<T extends { _id: number; createdAt: Date }>(action: string, declaration: CollectionDeclaration<T>, record: T): Promise<boolean> {
        return this.write(action, async (tx) => {
            const collection = tx.collection(declaration);
            const stored = await collection.get(record._id);
            if (!stored) return false;
            return collection.replaceOne(record._id, { ...record, createdAt: stored.createdAt } as never);
        });
    }

    /** Replaces the record that matches `filter` (one found by a field of its own, not `_id`), or adds it. */
    private async upsertBy<T>(collection: Collection<T>, filter: Partial<Record<keyof T & string, unknown>>, record: Omit<T, '_id'>): Promise<void> {
        const stored = await collection.findOne(filter);
        if (stored) await collection.replaceOne(idOf(stored), record as never);
        else await collection.insertOne(record as never);
    }

    private async getSetting<K extends SettingKey>(key: K, fallback: SettingValue<K>): Promise<SettingValue<K>> {
        const found = await this.ledger.collection(Settings).findOne({ key });
        return found ? (found.value as SettingValue<K>) : structuredClone(fallback);
    }

    /** Keeps a setting; writes nothing when it is what is there (or the default, when none is). */
    private async setSetting<K extends SettingKey>(action: string, key: K, value: SettingValue<K>, fallback: SettingValue<K> | undefined): Promise<void> {
        await this.write(action, async (tx) => {
            const settings = tx.collection(Settings);
            const stored = await settings.findOne({ key });
            if (JSON.stringify(stored ? stored.value : fallback) === JSON.stringify(value)) return;
            await this.upsertBy(settings, { key }, { key, value } as never);
        });
    }

    private async putSection(tx: ChangeScope, key: SettingSection, value: JsonObject | null): Promise<void> {
        const sections = tx.collection(SettingSections);
        const stored = await sections.findOne({ key });
        if (value === null) {
            if (stored) await sections.deleteOne(idOf(stored));
        } else if (!stored) await sections.insertOne({ key, value: asJson(value) } as never);
        else if (!sameJson(stored.value, value)) await sections.replaceOne(idOf(stored), { key, value: asJson(value) } as never);
    }

    private async putPlugin(tx: ChangeScope, plugin: string, value: JsonObject | null): Promise<void> {
        const plugins = tx.collection(PluginSettings);
        const stored = await plugins.findOne({ plugin });
        if (value === null) {
            if (stored) await plugins.deleteOne(idOf(stored));
        } else if (!stored) await plugins.insertOne({ plugin, value: asJson(value) } as never);
        else if (!sameJson(stored.value, value)) await plugins.replaceOne(idOf(stored), { plugin, value: asJson(value) } as never);
    }

    /** Writes the parts of a transcript that changed: its record, its tally. `false` when there is no such transcript. */
    private async putTranscript(tx: ChangeScope, transcript: Transcript): Promise<boolean> {
        const stored = await tx.collection(Transcripts).get(transcript._id);
        if (!stored) return false;
        const { record, tally } = splitTranscript(transcript);
        if (!sameJson(record, stored)) await tx.collection(Transcripts).replaceOne(record._id, record);
        const storedTally = await tx.collection(TranscriptTallies).get(transcript._id);
        if (!storedTally) await tx.collection(TranscriptTallies).insertOne(tally);
        else if (!sameJson(tally, storedTally)) await tx.collection(TranscriptTallies).replaceOne(tally._id, tally);
        return true;
    }

    /** A conversation's summary: its record, and what the list needs of its messages. */
    private summaryOf(record: ConversationRecord): ConversationSummary {
        const thread = this.threads.get(record._id);
        return {
            _id: record._id,
            title: record.title,
            pinned: record.pinned,
            createdAt: new Date(record.createdAt),
            updatedAt: later(record.updatedAt, thread?.lastAt ?? null),
            messageCount: thread?.count ?? 0,
            preview: thread?.preview ?? ''
        };
    }

    /**
     * Reads what the list needs of a conversation's messages: their count from the index, and two or three of them (the
     * first from the user, the last). None when the conversation is gone.
     */
    private async loadThread(id: Id): Promise<void> {
        if (!(await this.ledger.collection(Conversations).get(id))) {
            this.threads.delete(id);
            return;
        }
        const messages = this.ledger.collection(Messages);
        const ids = (await messages.childIds(id)).sort((a, b) => a - b);
        const thread: Thread = { count: ids.length, preview: '', previewFound: false, lastAt: null };
        for (const messageId of ids) {
            const message = await messages.get(messageId);
            if (message?.role !== 'user') continue;
            thread.preview = previewOf(message);
            thread.previewFound = true;
            break;
        }
        const last = ids.length ? await messages.get(ids.at(-1)!) : undefined;
        if (last) thread.lastAt = new Date(last.createdAt);
        this.threads.set(id, thread);
    }

    /**
     * A change to a conversation's messages: `build` changes its thread, which is kept when the change is written. Writes run
     * one at a time, so the next one sees it. One that fails reads the thread again from the file.
     */
    private async writeThread<R>(id: Id, action: string, build: (tx: ChangeScope, thread: Thread) => Promise<R>): Promise<R> {
        try {
            return await this.write(action, async (tx) => {
                const thread: Thread = { ...(this.threads.get(id) ?? { count: 0, preview: '', previewFound: false, lastAt: null }) };
                const result = await build(tx, thread);
                this.threads.set(id, thread);
                return result;
            });
        } catch (error) {
            if (this.ledgerDb) await this.loadThread(id).catch(() => undefined);
            throw error;
        }
    }
}

/** Messages added at the end of a conversation: its count, its preview (the first from the user), and its last time. */
function added(thread: Thread, messages: ConversationMessage[]): void {
    thread.count += messages.length;
    if (!thread.previewFound) {
        const user = messages.find((message) => message.role === 'user');
        if (user) {
            thread.preview = previewOf(user);
            thread.previewFound = true;
        }
    }
    const last = messages.at(-1);
    if (last) thread.lastAt = new Date(last.createdAt);
}
