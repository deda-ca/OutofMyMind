import fs from 'node:fs';
import path from 'node:path';
import z from 'zod';

import { initIdGenerator, type Logger } from '../utility/index.ts';
import {
    AgentSchema,
    AudioPresetSchema,
    ConversationSchema,
    CryptoKeySchema,
    EngineRunSchema,
    LlamaPresetStoredSchema,
    SessionSchema,
    UserSchema,
    VoiceChoiceSchema,
    summarizeConversation,
    type Agent,
    type Conversation,
    type AudioPreset,
    type ConversationChange,
    type ConversationMessage,
    type ConversationSummary,
    type CryptoKey,
    type EngineRun,
    type LlamaPreset,
    normalizePreset,
    type Id,
    type Session,
    type User,
    type VoiceChoice
} from '../types/index.ts';
import { JsonFile } from './json-file.ts';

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
     * presets, and the speech model and voice chosen to speak with (docs/voices.md).
     */
    ai: z
        .object({
            engines: z.array(EngineRunSchema),
            presets: z.array(LlamaPresetStoredSchema).default([]),
            audioPresets: z.array(AudioPresetSchema).default([]),
            voiceChoice: VoiceChoiceSchema.default({ model: null, voice: null, speed: 1 })
        })
        .default({ engines: [], presets: [], audioPresets: [], voiceChoice: { model: null, voice: null, speed: 1 } }),
    /** The assistant's agents and the instructions they share (docs/agents.md). `sharedPrompt` is null until first set. */
    assistant: z.object({ agents: z.array(AgentSchema), sharedPrompt: z.string().nullable() }).default({ agents: [], sharedPrompt: null })
});

/** The data in memory: dates are `Date`s. */
type DbData = z.infer<typeof DbDataSchema>;

/** What a new `db.json` holds. */
function emptyDb(): DbData {
    return {
        version: 1,
        user: null,
        keys: [],
        sessions: [],
        ai: { engines: [], presets: [], audioPresets: [], voiceChoice: { model: null, voice: null, speed: 1 } },
        assistant: { agents: [], sharedPrompt: null }
    };
}

/** A deep copy, so what goes in or comes out of the database can't be changed from outside it. Keeps `Date`s. */
const copy = <T>(value: T): T => structuredClone(value);

/** A conversation file larger than this logs a warning on each write: full rewrites may need revisiting. */
export const CONVERSATION_FILE_WARN_BYTES = 1024 * 1024;

/** A conversation's file name: its id. */
const CONVERSATION_FILE = /^(\d+)\.json$/;

/**
 * The database: one JSON file, `db.json`. All of it is held in memory and every read comes from memory; a change writes the
 * whole file back (to a temporary file renamed over the old one, so a crash mid-write can't leave half a file). There is
 * little in it, so this stays fast.
 *
 * Conversations are kept apart, one file each in the conversations folder (`<id>.json`), because they grow: only their
 * summaries are in memory, and a change rewrites that one conversation's file. A damaged conversation file is logged and
 * left out, never overwritten, and doesn't stop the server.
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
    private readonly logger: Logger;
    private readonly store: JsonFile<typeof DbDataSchema>;
    private current: DbData = emptyDb();
    /** Every conversation's summary, by id: the list, without reading the files. */
    private readonly summaries = new Map<Id, ConversationSummary>();
    /** Each conversation's file, made when first needed, so its writes share one queue. */
    private readonly conversationFiles = new Map<Id, JsonFile<typeof ConversationSchema>>();

    /** `conversationDir` defaults to `conversations` beside the file. */
    constructor(file: string, logger: Logger, options: { conversationDir?: string } = {}) {
        this.file = file;
        this.conversationDir = options.conversationDir ?? path.join(path.dirname(file), 'conversations');
        this.logger = logger;
        this.store = new JsonFile(file, DbDataSchema);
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
        }
        await this.loadConversations();
    }

    /** Waits for the writes in line. Call on shutdown. */
    async disconnect(): Promise<void> {
        await Promise.all([this.store.settled(), ...[...this.conversationFiles.values()].map((file) => file.settled())]);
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

        /** The speech model, voice and speed chosen to speak with (docs/voices.md); nulls and 1 until chosen. */
        voiceChoice: {
            get: async (): Promise<VoiceChoice> => copy(this.current.ai.voiceChoice),
            set: async (choice: VoiceChoice): Promise<void> => {
                const now = this.current.ai.voiceChoice;
                if (now.model === choice.model && now.voice === choice.voice && now.speed === choice.speed) return;
                await this.update((data) => void (data.ai.voiceChoice = { model: choice.model, voice: choice.voice, speed: choice.speed }));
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

            /** Changes an agent's fields; `model: null` removes its model. `false` when there is no such agent. */
            update: async (id: Id, change: Partial<Omit<Agent, '_id' | 'model'>> & { model?: string | null }): Promise<boolean> => {
                if (!this.current.assistant.agents.some((agent) => agent._id === id)) return false;
                await this.update((data) => {
                    const agent = data.assistant.agents.find((item) => item._id === id)!;
                    const { model, ...rest } = copy(change);
                    Object.assign(agent, rest);
                    if (model === null) delete agent.model;
                    else if (model !== undefined) agent.model = model;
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
                await this.update((data) => void (data.assistant.agents = data.assistant.agents.filter((agent) => agent._id !== id)));
                return true;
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

        conversation: {
            /** Every conversation's summary, in no order. */
            findAllSummaries: async (): Promise<ConversationSummary[]> => copy([...this.summaries.values()]),

            /** The conversation with its messages, read from its file; `null` when there is no such conversation. */
            findOne: async (id: Id): Promise<Conversation | null> => (this.summaries.has(id) ? this.conversationFile(id).read() : null),

            /** Throws when the id is taken. */
            insertOne: async (conversation: Conversation): Promise<Id> => {
                if (this.summaries.has(conversation._id)) throw new Error(`There is a conversation ${conversation._id} already.`);
                const stored = copy(conversation);
                const bytes = await this.conversationFile(stored._id).write(stored);
                this.conversationWritten(stored, bytes);
                return stored._id;
            },

            /** Sets the title, the pin, the model (`null`: none), the agent or `updatedAt`; `false` when there is no such conversation. */
            update: async (id: Id, change: ConversationChange): Promise<boolean> =>
                this.changeConversation(id, (conversation) => {
                    if (change.title !== undefined) conversation.title = change.title;
                    if (change.pinned !== undefined) conversation.pinned = change.pinned;
                    if (change.model === null) delete conversation.model;
                    else if (change.model !== undefined) conversation.model = change.model;
                    if (change.agent !== undefined) conversation.agent = change.agent;
                    if (change.updatedAt !== undefined) conversation.updatedAt = new Date(change.updatedAt);
                }),

            /** Adds messages at the end; `updatedAt` becomes the last one's time. `false` when there is no such conversation. */
            appendMessages: async (id: Id, messages: ConversationMessage[]): Promise<boolean> => {
                if (messages.length === 0) return this.summaries.has(id);
                const added = copy(messages);
                return this.changeConversation(id, (conversation) => {
                    conversation.messages.push(...added);
                    conversation.updatedAt = new Date(added[added.length - 1]!.createdAt);
                });
            },

            /** Deletes the conversation and its file; `false` when there is no such conversation. */
            deleteOne: async (id: Id): Promise<boolean> => {
                if (!this.summaries.has(id)) return false;
                this.summaries.delete(id);
                await this.conversationFile(id).delete();
                this.conversationFiles.delete(id);
                return true;
            }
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

    /** Writes the whole file, after any write already in line. */
    private async save(): Promise<void> {
        await this.store.write(this.current);
    }

    /**
     * Reads every conversation file once, for the summaries. A file that can't be read, isn't valid, or whose record isn't
     * the id in its name is logged and left out (and left as it is). Ids continue after the largest found.
     */
    private async loadConversations(): Promise<void> {
        this.summaries.clear();
        this.conversationFiles.clear();
        let names: string[];
        try {
            names = await fs.promises.readdir(this.conversationDir);
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw error;
        }
        let maxId = 0;
        for (const name of names) {
            const id = Number(CONVERSATION_FILE.exec(name)?.[1] ?? NaN);
            if (!Number.isSafeInteger(id) || id <= 0) continue;
            try {
                const conversation = await this.conversationFile(id).read();
                if (conversation === null) continue;
                if (conversation._id !== id) throw new Error(`it holds conversation ${conversation._id}, not ${id}`);
                this.summaries.set(id, summarizeConversation(conversation));
                maxId = Math.max(maxId, id, ...conversation.messages.map((message) => message._id));
            } catch (error: unknown) {
                this.conversationFiles.delete(id);
                this.logger.error({ file: path.join(this.conversationDir, name), err: error }, 'A conversation file could not be read; it is left out, and left as it is.');
            }
        }
        initIdGenerator(maxId);
        this.logger.debug({ count: this.summaries.size }, 'Conversations loaded.');
    }

    /** A conversation's file (one per conversation, so its writes share a queue). */
    private conversationFile(id: Id): JsonFile<typeof ConversationSchema> {
        let file = this.conversationFiles.get(id);
        if (!file) {
            file = new JsonFile(path.join(this.conversationDir, `${id}.json`), ConversationSchema);
            this.conversationFiles.set(id, file);
        }
        return file;
    }

    /** After a conversation is written: keeps its summary, and warns when its file has grown large. */
    private conversationWritten(conversation: Conversation, bytes: number): void {
        this.summaries.set(conversation._id, summarizeConversation(conversation));
        if (bytes > CONVERSATION_FILE_WARN_BYTES) this.logger.warn({ conversationId: conversation._id, bytes }, 'A conversation file is over 1 MB; every change rewrites it.');
    }

    /** Changes a stored conversation (read, changed and written in its file's queue). `false` when there is no such conversation. */
    private async changeConversation(id: Id, change: (conversation: Conversation) => void): Promise<boolean> {
        if (!this.summaries.has(id)) return false;
        let changed: Conversation | undefined;
        const bytes = await this.conversationFile(id).update((conversation) => {
            change(conversation);
            changed = conversation;
        });
        if (bytes === null || !changed) return false;
        this.conversationWritten(changed, bytes);
        return true;
    }
}
