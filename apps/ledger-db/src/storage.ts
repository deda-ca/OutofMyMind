/** Where the log's bytes are: a file, or memory in tests (which can fail part-way, as a crash would). */
import fs from 'node:fs';
import path from 'node:path';

import { LedgerError } from './errors.ts';

export interface LedgerStorage {
    /** Opens it, creating it when there is none. A leftover `.compact` from a crashed compaction is deleted. */
    open(): Promise<void>;
    size(): number;
    /** Up to `length` bytes at `offset`: fewer only at the end. */
    readAt(offset: number, length: number): Promise<Buffer>;
    /** Writes every byte at the end, then syncs (`fdatasync`). */
    append(bytes: Buffer): Promise<void>;
    truncate(size: number): Promise<void>;
    /** Writes the chunks to a new copy, syncs it, and puts it in place in one step (a rename). */
    rewrite(chunks: AsyncIterable<Buffer>): Promise<void>;
    close(): Promise<void>;
}

/** The log in a file, mode `600`; a folder it creates is `700`. `readOnly`: opened only to read (dump, check), never made or changed. */
export class FileStorage implements LedgerStorage {
    readonly file: string;
    readonly readOnly: boolean;
    private handle: fs.promises.FileHandle | null = null;
    private bytes = 0;

    constructor(file: string, options: { readOnly?: boolean } = {}) {
        this.file = file;
        this.readOnly = options.readOnly ?? false;
    }

    async open(): Promise<void> {
        if (this.readOnly) {
            this.handle = await fs.promises.open(this.file, 'r');
            this.bytes = (await this.handle.stat()).size;
            return;
        }
        await fs.promises.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
        await fs.promises.rm(`${this.file}.compact`, { force: true });
        this.handle = await fs.promises.open(this.file, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600);
        this.bytes = (await this.handle.stat()).size;
    }

    size(): number {
        return this.bytes;
    }

    async readAt(offset: number, length: number): Promise<Buffer> {
        const wanted = Math.max(0, Math.min(length, this.bytes - offset));
        const buffer = Buffer.alloc(wanted);
        let done = 0;
        while (done < wanted) {
            const { bytesRead } = await this.handleOf().read(buffer, done, wanted - done, offset + done);
            if (bytesRead === 0) break;
            done += bytesRead;
        }
        return done === wanted ? buffer : buffer.subarray(0, done);
    }

    async append(bytes: Buffer): Promise<void> {
        await writeAll(this.handleOf(), bytes, this.bytes);
        await this.handleOf().datasync();
        this.bytes += bytes.length;
    }

    async truncate(size: number): Promise<void> {
        await this.handleOf().truncate(size);
        await this.handleOf().datasync();
        this.bytes = size;
    }

    async rewrite(chunks: AsyncIterable<Buffer>): Promise<void> {
        const temp = `${this.file}.compact`;
        const out = await fs.promises.open(temp, 'w', 0o600);
        let size = 0;
        try {
            let batch: Buffer[] = [];
            let batched = 0;
            for await (const chunk of chunks) {
                batch.push(chunk);
                batched += chunk.length;
                if (batched < 1 << 20) continue;
                await writeAll(out, Buffer.concat(batch), size);
                size += batched;
                batch = [];
                batched = 0;
            }
            await writeAll(out, Buffer.concat(batch), size);
            size += batched;
            await out.datasync();
        } catch (error) {
            await out.close();
            await fs.promises.rm(temp, { force: true });
            throw error;
        }
        await out.close();
        await fs.promises.rename(temp, this.file);
        await syncFolder(path.dirname(this.file));
        await this.handle?.close();
        this.handle = await fs.promises.open(this.file, fs.constants.O_RDWR);
        this.bytes = size;
    }

    async close(): Promise<void> {
        await this.handle?.close();
        this.handle = null;
    }

    private handleOf(): fs.promises.FileHandle {
        if (!this.handle) throw new LedgerError('closed', `${this.file} is not open`);
        return this.handle;
    }
}

async function writeAll(handle: fs.promises.FileHandle, bytes: Buffer, position: number): Promise<void> {
    let done = 0;
    while (done < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, done, bytes.length - done, position + done);
        if (bytesWritten === 0) throw new Error('nothing written');
        done += bytesWritten;
    }
}

/** Syncs a folder, so a rename in it is on disk. */
async function syncFolder(folder: string): Promise<void> {
    let handle: fs.promises.FileHandle | undefined;
    try {
        handle = await fs.promises.open(folder, 'r');
        await handle.sync();
    } catch {
        // Not every system syncs a folder; the rename is still atomic.
    } finally {
        await handle?.close();
    }
}

/** The log in memory, for tests: it can stop part-way through a write, as a crash would. */
export class MemoryStorage implements LedgerStorage {
    data: Buffer;
    /** Every byte read, counted: what a start reads, for the tests. */
    bytesRead = 0;
    /** The next append writes this many bytes, then fails. */
    failAppendAfter: number | null = null;
    /** Truncating fails (so a failed append can't be taken back). */
    failTruncate = false;
    /** The next rewrite fails before its copy is put in place. */
    failRewrite = false;

    constructor(data: Buffer = Buffer.alloc(0)) {
        this.data = data;
    }

    async open(): Promise<void> {}

    size(): number {
        return this.data.length;
    }

    async readAt(offset: number, length: number): Promise<Buffer> {
        const out = Buffer.from(this.data.subarray(offset, Math.min(offset + length, this.data.length)));
        this.bytesRead += out.length;
        return out;
    }

    async append(bytes: Buffer): Promise<void> {
        if (this.failAppendAfter !== null) {
            const written = Math.min(this.failAppendAfter, bytes.length);
            this.failAppendAfter = null;
            this.data = Buffer.concat([this.data, bytes.subarray(0, written)]);
            throw new Error(`a crash after ${written} bytes`);
        }
        this.data = Buffer.concat([this.data, bytes]);
    }

    async truncate(size: number): Promise<void> {
        if (this.failTruncate) throw new Error('truncate failed');
        this.data = Buffer.from(this.data.subarray(0, size));
    }

    async rewrite(chunks: AsyncIterable<Buffer>): Promise<void> {
        const all: Buffer[] = [];
        for await (const chunk of chunks) all.push(chunk);
        if (this.failRewrite) {
            this.failRewrite = false;
            throw new Error('a crash during the rewrite');
        }
        this.data = Buffer.concat(all);
    }

    async close(): Promise<void> {}
}
