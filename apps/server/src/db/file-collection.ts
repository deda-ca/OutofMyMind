import fs from 'node:fs';
import path from 'node:path';
import z from 'zod';

import type { Logger } from '../utility/index.ts';
import type { Id } from '../types/index.ts';
import { JsonFile } from './json-file.ts';

/** A record's file name: its id. */
const RECORD_FILE = /^(\d+)\.json$/;

/** A record file larger than this logs a warning on each write: full rewrites may need revisiting. */
export const RECORD_FILE_WARN_BYTES = 1024 * 1024;

export interface FileCollectionOptions<S extends z.ZodType<{ _id: Id }>, Summary> {
    /** The folder: one `<id>.json` per record. */
    dir: string;
    schema: S;
    /** What the list shows of a record: kept in memory, so the list needs no file read. */
    summarize(record: z.output<S>): Summary;
    /** The largest id a record holds (its own, and any inside it), so ids continue after it. Default: its `_id`. */
    maxId?(record: z.output<S>): number;
    logger: Logger;
    /** What a record is, in the log: "conversation". */
    noun: string;
}

/**
 * Records kept one file each, `<dir>/<id>.json`, for data that grows (conversations, texts to read aloud): only their
 * summaries are in memory, and a change rewrites that one record's file through a `JsonFile` (checked first, written to a
 * temporary file and renamed, writes queued). A damaged file is logged and left out, never overwritten, and doesn't stop
 * the server. Only `Database` uses it; its queries hand out copies.
 */
export class FileCollection<S extends z.ZodType<{ _id: Id }>, Summary> {
    readonly dir: string;
    private readonly options: FileCollectionOptions<S, Summary>;
    private readonly summaries = new Map<Id, Summary>();
    /** Each record's file, made when first needed, so its writes share one queue. */
    private readonly files = new Map<Id, JsonFile<S>>();

    constructor(options: FileCollectionOptions<S, Summary>) {
        this.dir = options.dir;
        this.options = options;
    }

    /**
     * Reads every file once, for the summaries. A file that can't be read, isn't valid, or whose record isn't the id in its
     * name is logged and left out (and left as it is). Resolves with the largest id found (0 when none).
     */
    async load(): Promise<number> {
        this.summaries.clear();
        this.files.clear();
        let names: string[];
        try {
            names = await fs.promises.readdir(this.dir);
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
            throw error;
        }
        let maxId = 0;
        for (const name of names) {
            const id = Number(RECORD_FILE.exec(name)?.[1] ?? NaN);
            if (!Number.isSafeInteger(id) || id <= 0) continue;
            try {
                const record = await this.file(id).read();
                if (record === null) continue;
                if (record._id !== id) throw new Error(`it holds ${this.options.noun} ${record._id}, not ${id}`);
                this.summaries.set(id, this.options.summarize(record));
                maxId = Math.max(maxId, id, this.options.maxId?.(record) ?? id);
            } catch (error: unknown) {
                this.files.delete(id);
                this.options.logger.error({ file: path.join(this.dir, name), err: error }, `A ${this.options.noun} file could not be read; it is left out, and left as it is.`);
            }
        }
        this.options.logger.debug({ count: this.summaries.size }, `${this.options.noun[0]!.toUpperCase()}${this.options.noun.slice(1)}s loaded.`);
        return maxId;
    }

    /** Waits for the writes in line. */
    async settled(): Promise<void> {
        await Promise.all([...this.files.values()].map((file) => file.settled()));
    }

    has(id: Id): boolean {
        return this.summaries.has(id);
    }

    /** Every summary, in no order. Not copies: the caller copies. */
    allSummaries(): Summary[] {
        return [...this.summaries.values()];
    }

    /** The record, read from its file; `null` when there is none. */
    async read(id: Id): Promise<z.output<S> | null> {
        return this.summaries.has(id) ? this.file(id).read() : null;
    }

    /** Throws when the id is taken, or the record isn't valid (nothing is written). */
    async insert(record: z.output<S>): Promise<void> {
        if (this.summaries.has(record._id)) throw new Error(`There is a ${this.options.noun} ${record._id} already.`);
        const bytes = await this.file(record._id).write(record);
        this.written(record, bytes);
    }

    /** Changes a record (read, changed and written in its file's queue). `false` when there is none. */
    async change(id: Id, change: (record: z.output<S>) => void): Promise<boolean> {
        if (!this.summaries.has(id)) return false;
        let changed: z.output<S> | undefined;
        const bytes = await this.file(id).update((record) => {
            change(record);
            changed = record;
        });
        if (bytes === null || !changed) return false;
        this.written(changed, bytes);
        return true;
    }

    /** Deletes the record and its file. `false` when there is none. */
    async delete(id: Id): Promise<boolean> {
        if (!this.summaries.has(id)) return false;
        this.summaries.delete(id);
        await this.file(id).delete();
        this.files.delete(id);
        return true;
    }

    private file(id: Id): JsonFile<S> {
        let file = this.files.get(id);
        if (!file) {
            file = new JsonFile(path.join(this.dir, `${id}.json`), this.options.schema);
            this.files.set(id, file);
        }
        return file;
    }

    /** After a record is written: keeps its summary, and warns when its file has grown large. */
    private written(record: z.output<S>, bytes: number): void {
        this.summaries.set(record._id, this.options.summarize(record));
        if (bytes > RECORD_FILE_WARN_BYTES) this.options.logger.warn({ [`${this.options.noun}Id`]: record._id, bytes }, `A ${this.options.noun} file is over 1 MB; every change rewrites it.`);
    }
}
