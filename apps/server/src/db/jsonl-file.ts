import fs from 'node:fs';
import path from 'node:path';
import z from 'zod';

/**
 * One JSON-lines file: a row per line, appended and never rewritten (docs/scribe.md, Storage), for data that grows all
 * day (a transcript). Each row goes through the schema, as `JsonFile`'s value does: checked before it is written (an
 * invalid one throws and writes nothing), decoded when read.
 *
 * - **Appends queue.** They run one after another, in the order they were called, so two never interleave.
 * - **A damaged row is skipped, never rewritten.** `read` returns the rows it could read, and how many it couldn't (a
 *   crash mid-append leaves at most the last one half written); the file is left as it is.
 * - The file is mode `600`; a folder it creates is `700`.
 *
 * Only `db/` uses it: models call the database's queries. It is the seam for a JSON-lines database, if more of Jarvis's
 * data comes to be kept this way.
 */
export class JsonlFile<S extends z.ZodType> {
    readonly file: string;
    private readonly schema: S;
    private queue: Promise<unknown> = Promise.resolve();
    /** The file's end was checked: a row left half written by a crash is ended, so the next one starts on its own line. */
    private ended = false;

    constructor(file: string, schema: S) {
        this.file = file;
        this.schema = schema;
    }

    /** The rows, in order, and how many lines couldn't be read. No file: none. */
    async read(): Promise<{ rows: z.output<S>[]; bad: number }> {
        await this.queue;
        let text: string;
        try {
            text = await fs.promises.readFile(this.file, 'utf8');
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { rows: [], bad: 0 };
            throw error;
        }
        const rows: z.output<S>[] = [];
        let bad = 0;
        for (const line of text.split('\n')) {
            if (!line.trim()) continue;
            try {
                const decoded = this.schema.safeDecode(JSON.parse(line) as z.input<S>);
                if (decoded.success) rows.push(decoded.data);
                else bad++;
            } catch {
                bad++;
            }
        }
        return { rows, bad };
    }

    /** Appends a row, after the ones in line. Checked now: an invalid row throws, and nothing is written. */
    append(row: z.output<S>): Promise<void> {
        const text = JSON.stringify(this.schema.encode(row)) + '\n';
        const run = this.queue.then(async () => {
            await fs.promises.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
            const start = this.ended ? '' : await this.lastLineOpen();
            this.ended = true;
            await fs.promises.appendFile(this.file, start + text, { mode: 0o600 });
        });
        this.queue = run.catch(() => undefined);
        return run;
    }

    /** A newline when the file doesn't end with one (a row half written), so the next row is whole; '' otherwise. */
    private async lastLineOpen(): Promise<string> {
        let handle: fs.promises.FileHandle;
        try {
            handle = await fs.promises.open(this.file, 'r');
        } catch {
            return '';
        }
        try {
            const { size } = await handle.stat();
            if (!size) return '';
            const last = Buffer.alloc(1);
            await handle.read(last, 0, 1, size - 1);
            return last[0] === 0x0a ? '' : '\n';
        } finally {
            await handle.close();
        }
    }

    /** Waits for the appends in line. */
    async settled(): Promise<void> {
        await this.queue;
    }
}
