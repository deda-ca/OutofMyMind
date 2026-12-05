import path from 'node:path';
import z from 'zod';
import { LedgerDB, type ChangeScope, type Collection, type CollectionDeclaration } from '@jarvis/ledger-db';

import { generateId, initIdGenerator, type Logger } from '../utility/index.ts';
import {
    ConversationSchema,
    DEFAULT_TOOL_EFFECTS,
    ReadingSchema,
    ScriptRecordSchema,
    TranscriptRowSchema,
    TranscriptSchema,
    summarizeConversation,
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
    type Notification,
    type Person,
    type Reading,
    type ReadingSummary,
    type Schedule,
    type ScribeState,
    type ScriptFolder,
    type ScriptRecord,
    type ScriptRule,
    type ScriptRun,
    type Session,
    type Skill,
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
    type VoiceClip
} from '../types/index.ts';
import { changeAuthor, type ChangeMeta } from './change-meta.ts';
import {
    Agents,
    AudioPresets,
    COLLECTIONS,
    Devices,
    EngineRuns,
    Keys,
    Memories,
    ModuleValues,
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
    States,
    TodoLists,
    Todos,
    ToolStates,
    Users,
    VaultAccounts,
    VaultApiKeys,
    VaultKeys,
    VoiceClips,
    type ModuleValue,
    type SettingKey,
    type SettingSection,
    type SettingValue,
    EngineSettings,
    ModuleSettings,
    SettingSections
} from './collections.ts';
import { FileCollection } from './file-collection.ts';
import { JsonFile } from './json-file.ts';
import { JsonlFile } from './jsonl-file.ts';

/**
 * The transcripts' list (docs/scribe.md), `<transcriptDir>/index.json`: a file of its own until transcripts move into
 * the ledger, because a line said changes it (its count, its end, who was in it), and only this small file is written
 * for that, a few seconds later.
 */
/** A JSON object, as a settings record holds one. */
export type JsonObject = Record<string, unknown>;

/**
 * The settings set in the app, as written (docs/settings.md): each section's value, the engines in their order, each
 * module's. What isn't there is its defaults.
 */
export interface StoredSettings {
    sections: Partial<Record<SettingSection, JsonObject>>;
    engines: JsonObject[];
    modules: Record<string, JsonObject>;
}

/** Whether two JSON values are the same. */
function sameJson(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** A JSON copy, as a settings record keeps it. */
function asJson<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

const TranscriptIndexSchema = z.object({ version: z.literal(1), transcripts: z.array(TranscriptSchema) });

/** How long after a line the transcripts' list is written (several lines, one write). A crash loses no line: the counts are checked against the files at start. */
const TRANSCRIPT_INDEX_DELAY_MS = 10_000;

/** What `db.ledger` holds before anything sets them. */
const DEFAULT_VOICE_CHOICE: VoiceChoice = { model: null, voice: null, speed: 1, stt: null };

/** The meta Ledger DB gives the changes it makes on its own at open (the collections brought in step, migrations). */
const SYSTEM_META: ChangeMeta = { by: 'system', action: 'ledger.collections' };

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
 * Conversations, texts to read aloud and transcripts are still kept apart, one file each in their own folder, until
 * they move into the ledger too (docs/ledger-db.md, Order of work).
 *
 * Queries are grouped by area, then entity, like `db.auth.user.findOne(id)`, and are async. Records go in and come out
 * as the types in `types/`, and as copies: changing what you got changes nothing stored. A query that changes nothing
 * doesn't write. Models call these queries and never touch the file.
 */
export class Database {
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
    private ledgerDb: LedgerDB | null = null;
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
        // The transcripts' list: a damaged one stops the server and is left as it is.
        try {
            this.transcripts = (await this.transcriptIndex.read())?.transcripts ?? [];
        } catch (error: unknown) {
            throw new Error(`The transcripts' list ${(error as Error).message}. It was left as is.`, { cause: error });
        }
        // Ids continue after the largest stored one, so a clock set back can't reissue one.
        const ledgerIds = await Promise.all(COLLECTIONS.map(async (declaration) => Math.max(0, ...(await this.ledger.collection(declaration as CollectionDeclaration).ids()))));
        initIdGenerator(Math.max(await this.conversations.load(), await this.readings.load(), ...this.transcripts.map((item) => item._id), ...ledgerIds));
    }

    /** Waits for the writes in line, and closes the file. Call on shutdown. */
    async disconnect(): Promise<void> {
        if (this.transcriptIndexTimer) await this.saveTranscripts();
        await Promise.all([this.conversations.settled(), this.readings.settled(), this.transcriptIndex.settled(), ...[...this.transcriptFiles.values()].map((file) => file.settled())]);
        const ledger = this.ledgerDb;
        this.ledgerDb = null;
        await ledger?.close();
    }

    /** The file's size and the bytes still wanted in it (the rest goes at the next compaction). */
    stats(): { size: number; wanted: number } {
        const { size, wanted } = this.ledger.stats();
        return { size, wanted };
    }

    /** Compacts the file when over a third of it is no longer wanted (old versions let go, deleted records): each night. `true` when it did. */
    async compactIfWorthIt(): Promise<boolean> {
        const { size, wanted } = this.ledger.stats();
        if (size === 0 || (size - wanted) / size < COMPACT_RATIO) return false;
        await this.ledger.compact();
        this.logger.info({ before: size, after: this.ledger.stats().size }, 'Database compacted.');
        return true;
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
                    // A memory for this agent only isn't widened to every agent: it is switched off, and says so in its history (docs/memory.md).
                    const memories = tx.collection(Memories);
                    const now = new Date();
                    for (const memory of await memories.find((item) => item.agents.includes(id))) {
                        memory.agents = memory.agents.filter((item) => item !== id);
                        if (memory.agents.length === 0) memory.enabled = false;
                        memory.updatedAt = now;
                        const { text, kind, topic, mode, agents, until, enabled } = memory;
                        memory.history.push({ text, kind, topic, mode, agents: [...agents], until, enabled, at: now, action: 'changed', by: 'user', deleted: memory.deletedAt !== null });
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

        /** What Jarvis is told to remember (docs/memory.md). Nothing is deleted from here: a memory's `deletedAt` is set instead. */
        memory: {
            /** Every memory, deleted ones too, in no order. */
            findAll: async (): Promise<Memory[]> => this.ledger.collection(Memories).find(),

            findOne: async (id: Id): Promise<Memory | null> => (await this.ledger.collection(Memories).get(id)) ?? null,

            insertOne: async (memory: Memory): Promise<Id> => this.insertNew('assistant.memory.insertOne', Memories, memory, `There is a memory ${memory._id} already.`),

            /** Replaces a memory as a whole (the model changes it, appending to its history). `false` when there is no such memory. */
            replaceOne: async (memory: Memory): Promise<boolean> => this.write('assistant.memory.replaceOne', (tx) => tx.collection(Memories).replaceOne(memory._id, memory))
        },

        /**
         * The transcripts (docs/scribe.md): the list in `<transcriptDir>/index.json`, each one's lines in
         * `<transcriptDir>/<id>.jsonl`, appended and never rewritten. Nothing is deleted: a transcript's `deletedAt` is set
         * instead.
         */
        transcript: {
            /** Every transcript, deleted ones too, oldest first. */
            findAll: async (): Promise<Transcript[]> => structuredClone(this.transcripts),

            findOne: async (id: Id): Promise<Transcript | null> => structuredClone(this.transcripts.find((item) => item._id === id) ?? null),

            /** Written at once. */
            insertOne: async (transcript: Transcript): Promise<Id> => {
                if (this.transcripts.some((item) => item._id === transcript._id)) throw new Error(`There is a transcript ${transcript._id} already.`);
                TranscriptSchema.encode(transcript);
                this.transcripts.push(structuredClone(transcript));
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
                this.transcripts[at] = structuredClone(transcript);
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
            append: async (id: Id, row: TranscriptRow): Promise<void> => this.transcriptFile(id).append(structuredClone(row)),

            /** A transcript's rows, in order, and how many lines of its file couldn't be read (left as they are). */
            rows: async (id: Id): Promise<{ rows: TranscriptRow[]; bad: number }> => this.transcriptFile(id).read()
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
            deleteOne: async (id: Id): Promise<boolean> => this.write('assistant.todoList.deleteOne', (tx) => tx.collection(TodoLists).deleteOne(id))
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
            }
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
            findAllSummaries: async (): Promise<ConversationSummary[]> => structuredClone(this.conversations.allSummaries()),

            /** The conversation with its messages, read from its file; `null` when there is no such conversation. */
            findOne: async (id: Id): Promise<Conversation | null> => this.conversations.read(id),

            /** Throws when the id is taken. */
            insertOne: async (conversation: Conversation): Promise<Id> => {
                await this.conversations.insert(structuredClone(conversation));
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
                const added = structuredClone(messages);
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
                const added = structuredClone(message);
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
        get: async (module: string, key: string): Promise<unknown> => (await this.ledger.collection(ModuleValues).findOne({ module, key }))?.value,

        /** Sets the value, as JSON (a `Date` becomes its ISO string); writes nothing when it is the same. `undefined` removes it. */
        set: async (module: string, key: string, value: unknown): Promise<void> => {
            const json = value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as ModuleValue['value']);
            await this.write('modules.set', async (tx) => {
                const values = tx.collection(ModuleValues);
                const stored = await values.findOne({ module, key });
                if (JSON.stringify(stored?.value) === JSON.stringify(json)) return;
                if (json === undefined) await values.deleteOne(idOf(stored));
                else await this.upsertBy(values, { module, key }, { module, key, value: json });
            });
        }
    };

    /**
     * The settings set in the app (docs/settings.md), as written: a record per section, per engine and per module, each
     * change kept with who made it. They are checked by the settings model, not here: this only keeps them.
     */
    readonly settings = {
        /** Every setting as written. */
        findAll: async (): Promise<StoredSettings> => {
            const sections: StoredSettings['sections'] = {};
            for (const record of await this.ledger.collection(SettingSections).find()) sections[record.key] = record.value;
            const engines = (await this.ledger.collection(EngineSettings).find({}, { sort: { _id: 1 } })).map((record) => ({ ...record.entry, id: record.id }));
            const modules: StoredSettings['modules'] = {};
            for (const record of await this.ledger.collection(ModuleSettings).find()) modules[record.module] = record.value;
            return { sections, engines, modules };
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

        /** Sets a module's settings; `null` removes them. */
        setModule: async (module: string, value: JsonObject | null): Promise<void> => {
            await this.write('settings.setModule', async (tx) => this.putModule(tx, module, value));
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

                const modules = tx.collection(ModuleSettings);
                for (const record of await modules.find()) if (!(record.module in settings.modules)) await modules.deleteOne(idOf(record));
                for (const [module, value] of Object.entries(settings.modules)) await this.putModule(tx, module, value);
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

    /** Applications: the texts kept to read aloud, one file each (docs/reading.md). */
    readonly app = {
        reading: {
            /** Every text's summary, in no order. */
            findAllSummaries: async (): Promise<ReadingSummary[]> => structuredClone(this.readings.allSummaries()),

            /** The text, read from its file; `null` when there is no such text. */
            findOne: async (id: Id): Promise<Reading | null> => this.readings.read(id),

            /** Throws when the id is taken. */
            insertOne: async (reading: Reading): Promise<Id> => {
                await this.readings.insert(structuredClone(reading));
                return reading._id;
            },

            /** Sets any of its title, text, sentence and `updatedAt`. `false` when there is no such text. */
            update: async (id: Id, change: Partial<Omit<Reading, '_id' | 'createdAt'>>): Promise<boolean> => {
                const changed = Object.fromEntries(Object.entries(structuredClone(change)).filter(([, value]) => value !== undefined));
                return this.readings.change(id, (reading) => void Object.assign(reading, changed));
            },

            /** Deletes the text and its file; `false` when there is no such text. */
            deleteOne: async (id: Id): Promise<boolean> => this.readings.delete(id)
        }
    };

    /** The open ledger. */
    private get ledger(): LedgerDB {
        if (!this.ledgerDb) throw new Error('The database is not open.');
        return this.ledgerDb;
    }

    /** The meta of a change made now: who is making it (`change-meta.ts`), and the query. */
    private meta(action: string): ChangeMeta & Record<string, unknown> {
        return { ...changeAuthor(), action };
    }

    /**
     * One change: every write `build` makes through `tx` is written whole or not at all, with who made it. A record its
     * schema refuses throws and changes nothing. A change that changes nothing writes nothing.
     */
    private async write<R>(action: string, build: (tx: ChangeScope) => Promise<R>): Promise<R> {
        let result!: R;
        await this.ledger.change({ ...this.meta(action) }, async (tx) => {
            result = await build(tx);
        });
        return result;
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

    private async putModule(tx: ChangeScope, module: string, value: JsonObject | null): Promise<void> {
        const modules = tx.collection(ModuleSettings);
        const stored = await modules.findOne({ module });
        if (value === null) {
            if (stored) await modules.deleteOne(idOf(stored));
        } else if (!stored) await modules.insertOne({ module, value: asJson(value) } as never);
        else if (!sameJson(stored.value, value)) await modules.replaceOne(idOf(stored), { module, value: asJson(value) } as never);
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
}
