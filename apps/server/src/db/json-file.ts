import fs from 'node:fs';
import path from 'node:path';
import z from 'zod';

/**
 * One JSON file, read and written whole through a schema. The schema does the conversions (an `IsoDate` is a `Date` in
 * memory and an ISO string in the file) and the checks: a value that doesn't match it is never written, and a file that
 * doesn't match it is never read as valid.
 *
 * - **Writes are safe.** The text goes to `<file>.tmp`, which is then renamed over the file, so a crash mid-write can't
 *   leave half a file. The file is mode `600`; a folder it creates is `700`.
 * - **Writes queue.** `write`, `update` and `delete` run one after another, in the order they were called, so two never
 *   overlap and none is lost. `update` reads the file inside the queue, so it always changes the latest.
 * - **A damaged file is never overwritten by a read.** `read` throws, and the caller decides what to do.
 *
 * `Database` keeps the transcripts' list with one, and each conversation and text to read aloud with another. Only `db/` uses it: models call the
 * database's queries, never a file.
 */
export class JsonFile<S extends z.ZodType> {
    readonly file: string;
    private readonly schema: S;
    /** The writes in line: each runs after the one before, so two never overlap. */
    private queue: Promise<unknown> = Promise.resolve();

    constructor(file: string, schema: S) {
        this.file = file;
        this.schema = schema;
    }

    /** The value in the file, or `null` when there is no file. Throws when it isn't valid JSON or doesn't match the schema. */
    async read(): Promise<z.output<S> | null> {
        let text: string;
        try {
            text = await fs.promises.readFile(this.file, 'utf8');
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
        }
        let json: unknown;
        try {
            json = JSON.parse(text);
        } catch (error: unknown) {
            throw new Error(`${this.file} is not valid JSON: ${(error as Error).message}`, { cause: error });
        }
        const decoded = this.schema.safeDecode(json as z.input<S>);
        if (!decoded.success) throw new Error(`${this.file} is not valid: ${z.prettifyError(decoded.error)}`);
        return decoded.data;
    }

    /**
     * Writes `value` over the file, after the writes already in line. It is checked now, so an invalid value throws at
     * once and nothing is written. Resolves with the bytes written.
     */
    write(value: z.output<S>): Promise<number> {
        const text = this.serialize(value);
        return this.enqueue(() => this.writeText(text));
    }

    /**
     * Reads the file, applies `change`, and writes it back, all in the queue, so two updates at once both apply. Resolves
     * with the bytes written, or `null` when there is no file (nothing is written). A change that would make the value
     * invalid throws and writes nothing.
     */
    update(change: (value: z.output<S>) => void): Promise<number | null> {
        return this.enqueue(async () => {
            const value = await this.read();
            if (value === null) return null;
            change(value);
            return this.writeText(this.serialize(value));
        });
    }

    /** Deletes the file, after the writes in line. `false` when there was none. */
    delete(): Promise<boolean> {
        return this.enqueue(async () => {
            try {
                await fs.promises.unlink(this.file);
                return true;
            } catch (error: unknown) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
                throw error;
            }
        });
    }

    /** Waits for the writes in line. */
    async settled(): Promise<void> {
        await this.queue;
    }

    /** The file's text for `value`. Throws when the value doesn't match the schema. */
    private serialize(value: z.output<S>): string {
        return JSON.stringify(this.schema.encode(value), null, 4) + '\n';
    }

    /** Runs `task` after the ones in line. The next waits for this one, whether or not it worked. */
    private enqueue<T>(task: () => Promise<T>): Promise<T> {
        const run = this.queue.then(task);
        this.queue = run.catch(() => undefined);
        return run;
    }

    private async writeText(text: string): Promise<number> {
        const temp = `${this.file}.tmp`;
        await fs.promises.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(temp, text, { mode: 0o600 });
        await fs.promises.rename(temp, this.file);
        return Buffer.byteLength(text);
    }
}
