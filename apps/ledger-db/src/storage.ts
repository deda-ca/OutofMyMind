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
    /** Writes the chunks to a new file of their own beside the log, named for `label`, and syncs it: bytes kept before they are cut. Returns where. */
    keep(label: string, chunks: AsyncIterable<Buffer>): Promise<string>;
    close(): Promise<void>;
}

/**
 * The log in a file, mode `600`; a folder it creates is `700`. `readOnly`: opened only to read (dump, check), never made
 * or changed, and without the lock.
 *
 * Opened to write, it holds `<file>.lock`, which names its process: a second open, in this process or another, would
 * append at the same place and write over the first's changes, so it is refused (`locked`). A lock left by a process
 * that is gone is taken over. Compaction renames a new data file into place and leaves the lock as it is.
 */
/** How long an open waits for a lock held by a live process (ms), and how often it looks again. */
const LOCK_WAIT_MS = 5000;
const LOCK_POLL_MS = 100;

export class FileStorage implements LedgerStorage {
    readonly file: string;
    readonly readOnly: boolean;
    private readonly log: { warn?(message: string, data?: object): void };
    /** How long an open waits for a lock held by a live process to go (ms), before it fails with `locked`. */
    private readonly lockWait: number;
    private handle: fs.promises.FileHandle | null = null;
    private bytes = 0;
    private locked = false;
    /** The file was changed by someone else: nothing more is written to it, not even a truncate. */
    private changed = false;

    constructor(file: string, options: { readOnly?: boolean; log?: { warn?(message: string, data?: object): void }; lockWait?: number } = {}) {
        this.file = file;
        this.readOnly = options.readOnly ?? false;
        this.log = options.log ?? {};
        this.lockWait = options.lockWait ?? LOCK_WAIT_MS;
    }

    get lockFile(): string {
        return `${this.file}.lock`;
    }

    async open(): Promise<void> {
        if (this.readOnly) {
            this.handle = await fs.promises.open(this.file, 'r');
            this.bytes = (await this.handle.stat()).size;
            return;
        }
        const madeFolder = await fs.promises.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
        await this.lock();
        try {
            // Only after the lock: the `.compact` could be another open's compaction, still running.
            await fs.promises.rm(`${this.file}.compact`, { force: true });
            const made = !(await fs.promises.stat(this.file).then(
                () => true,
                () => false
            ));
            this.handle = await fs.promises.open(this.file, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600);
            this.bytes = (await this.handle.stat()).size;
            // A new file's entry is in its folder, and a new folder's in its parent: synced, or a power cut soon after could
            // lose the file, though its own bytes were synced.
            if (made) {
                const top = madeFolder ? path.dirname(madeFolder) : path.dirname(this.file);
                for (let folder = path.dirname(this.file); ; folder = path.dirname(folder)) {
                    await syncFolder(folder);
                    if (folder === top || path.dirname(folder) === folder) break;
                }
            }
        } catch (error) {
            await this.handle?.close();
            this.handle = null;
            await this.unlock();
            throw error;
        }
        this.changed = false;
    }

    /**
     * Takes `<file>.lock`. It is written whole to a file of its own, then linked into place, which fails if one is there:
     * so a lock is never seen half-written, and of two opens taking it at once, one wins. A lock held by a live process
     * is waited for, up to `lockWait`: a server restarting may start before the one it replaces has closed the file.
     */
    private async lock(): Promise<void> {
        const temp = `${this.lockFile}.${process.pid}.${Math.random().toString(36).slice(2)}`;
        const until = Date.now() + this.lockWait;
        let tookOver = false;
        await fs.promises.writeFile(temp, `${process.pid}\n`, { mode: 0o600, flag: 'wx' });
        try {
            for (;;) {
                try {
                    await fs.promises.link(temp, this.lockFile);
                    this.locked = true;
                    return;
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || tookOver) throw lockError(this.file, error);
                }
                const text = await fs.promises.readFile(this.lockFile, 'utf8').catch(() => '');
                const pid = Number(text.trim());
                if (Number.isSafeInteger(pid) && pid > 0 && running(pid)) {
                    if (Date.now() >= until) {
                        throw new LedgerError('locked', `${this.file} is open in process ${pid}; close it there first (or delete ${this.lockFile} if that process isn't Ledger DB)`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
                    continue;
                }
                this.log.warn?.('Ledger DB: a lock left by a process that is gone was taken over', { file: this.lockFile, pid: text.trim() });
                await fs.promises.rm(this.lockFile, { force: true });
                tookOver = true;
            }
        } finally {
            await fs.promises.rm(temp, { force: true });
        }
    }

    private async unlock(): Promise<void> {
        if (!this.locked) return;
        this.locked = false;
        await fs.promises.rm(this.lockFile, { force: true });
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
        await this.checkUnchanged();
        await writeAll(this.handleOf(), bytes, this.bytes);
        await this.handleOf().datasync();
        this.bytes += bytes.length;
    }

    /**
     * Before a write: the file is still the one opened, at the size last written. If not, something else wrote it (the
     * lock deleted by hand, a copy over it), and writing at the end we know would write over its bytes. Writes stop,
     * truncates too, so the database goes `broken` rather than cut what the other wrote.
     */
    private async checkUnchanged(): Promise<void> {
        if (!this.changed) {
            const [open, named] = await Promise.all([this.handleOf().stat(), fs.promises.stat(this.file).catch(() => null)]);
            if (open.size === this.bytes && named && named.ino === open.ino && named.dev === open.dev) return;
            this.changed = true;
        }
        throw new LedgerError('broken', `${this.file} was changed by something else while open; open it again`);
    }

    async truncate(size: number): Promise<void> {
        if (this.changed) throw new LedgerError('broken', `${this.file} was changed by something else while open; open it again`);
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

    /** `<file>.<label>`, mode `600`, never over a file already there (`-2`, `-3`… added); it and its folder synced. */
    async keep(label: string, chunks: AsyncIterable<Buffer>): Promise<string> {
        let target = `${this.file}.${label}`;
        let out: fs.promises.FileHandle;
        for (let attempt = 2; ; attempt++) {
            try {
                out = await fs.promises.open(target, 'wx', 0o600);
                break;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                target = `${this.file}.${label}-${attempt}`;
            }
        }
        try {
            let size = 0;
            for await (const chunk of chunks) {
                await writeAll(out, chunk, size);
                size += chunk.length;
            }
            await out.sync();
        } finally {
            await out.close();
        }
        await syncFolder(path.dirname(this.file));
        return target;
    }

    async close(): Promise<void> {
        await this.handle?.close();
        this.handle = null;
        await this.unlock();
    }

    private handleOf(): fs.promises.FileHandle {
        if (!this.handle) throw new LedgerError('closed', `${this.file} is not open`);
        return this.handle;
    }
}

/** Whether a process is running: signal 0 checks without sending. `EPERM`: it is, but another user's. */
function running(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

function lockError(file: string, error: unknown): Error {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return new LedgerError('locked', `${file} is being opened by another process at the same time`);
    return error as Error;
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
/** Syncs a folder, so a file made, renamed or deleted in it lasts a power cut. */
export async function syncFolder(folder: string): Promise<void> {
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

    /** What `keep` was given, by label. */
    kept = new Map<string, Buffer>();

    async keep(label: string, chunks: AsyncIterable<Buffer>): Promise<string> {
        const all: Buffer[] = [];
        for await (const chunk of chunks) all.push(chunk);
        this.kept.set(label, Buffer.concat(all));
        return label;
    }

    async close(): Promise<void> {}
}
