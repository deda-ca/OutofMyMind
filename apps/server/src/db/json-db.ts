import fs from 'node:fs';
import path from 'node:path';
import z from 'zod';

import type { Logger } from '../utility/index.ts';
import { CryptoKeySchema, SessionSchema, UserSchema, type CryptoKey, type Id, type Session, type User } from '../types/index.ts';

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
    sessions: z.array(SessionSchema).default([])
});

/** The data in memory: dates are `Date`s. */
type DbData = z.infer<typeof DbDataSchema>;

/** What a new `db.json` holds. */
function emptyDb(): DbData {
    return { version: 1, user: null, keys: [], sessions: [] };
}

/** A deep copy, so what goes in or comes out of the database can't be changed from outside it. Keeps `Date`s. */
const copy = <T>(value: T): T => structuredClone(value);

/**
 * The database: one JSON file, `db.json`. All of it is held in memory and every read comes from memory; a change writes the
 * whole file back (to a temporary file renamed over the old one, so a crash mid-write can't leave half a file). There is
 * little in it, so this stays fast.
 *
 * Queries are grouped by area, then entity, like `db.auth.user.findOne(id)`, and are async so a slower storage could take
 * its place. Records go in and come out as the types in `types/`, and as copies: changing what you got changes nothing
 * stored. A query that changes nothing doesn't write. Models call these queries and never touch the file.
 */
export class JsonDB {
    /** The file. */
    readonly file: string;
    private readonly logger: Logger;
    private current: DbData = emptyDb();
    /** The writes in line: each runs after the one before, so two never overlap. */
    private writing: Promise<void> = Promise.resolve();

    constructor(file: string, logger: Logger) {
        this.file = file;
        this.logger = logger;
    }

    /**
     * Reads the file, or creates it when there is none. A file that can't be read or isn't valid stops the server: it is
     * never overwritten, so nothing in it is lost.
     */
    async connect(): Promise<void> {
        let text: string;
        try {
            text = fs.readFileSync(this.file, 'utf8');
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            this.logger.info({ file: this.file }, 'No database file; creating it.');
            this.current = emptyDb();
            await this.save();
            return;
        }
        let json: unknown;
        try {
            json = JSON.parse(text);
        } catch (error: unknown) {
            throw new Error(`The database ${this.file} is not valid JSON: ${(error as Error).message}. It was left as is.`, { cause: error });
        }
        const decoded = DbDataSchema.safeDecode(json as z.input<typeof DbDataSchema>);
        if (!decoded.success) throw new Error(`The database ${this.file} is not valid: ${z.prettifyError(decoded.error)}. It was left as is.`);
        this.current = decoded.data;
        this.logger.debug({ file: this.file }, 'Database loaded.');
    }

    /** Waits for the writes in line. Call on shutdown. */
    async disconnect(): Promise<void> {
        await this.writing;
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

    /** Writes the whole file, after any write already in line. The data is read when its turn comes, so it's the latest. */
    private save(): Promise<void> {
        const run = this.writing.then(() => this.write());
        // The next write waits for this one, whether or not it worked.
        this.writing = run.catch(() => undefined);
        return run;
    }

    private async write(): Promise<void> {
        const text = JSON.stringify(DbDataSchema.encode(this.current), null, 4) + '\n';
        const temp = `${this.file}.tmp`;
        await fs.promises.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
        // The file holds the password hash and the signing key: the owner only.
        await fs.promises.writeFile(temp, text, { mode: 0o600 });
        await fs.promises.rename(temp, this.file);
    }
}
