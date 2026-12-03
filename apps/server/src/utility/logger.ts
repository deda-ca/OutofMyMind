import fs from 'node:fs';
import path from 'node:path';

/** Log levels, ordered by severity (higher = more severe). */
export const LOG_LEVELS = {
    trace: 10,
    debug: 20,
    info: 30,
    warn: 40,
    error: 50,
    fatal: 60
} as const;

/** A valid log level name. */
export type LogLevel = keyof typeof LOG_LEVELS;

/**
 * The pino-compatible logger interface. Every level method accepts the same
 * parameters as its pino equivalent: `msg` first, or an object of fields
 * (with an optional `msg`) followed by a string message.
 */
export interface Logger {
    /** The current minimum level that will be emitted. */
    readonly level: LogLevel;

    /** Whether a call at `level` is built: at or above `level`, or wanted by an open stream for this logger's module. */
    isEnabled(level: LogLevel): boolean;

    /** Log at `trace` level. */
    trace(msg?: string | object, ...args: unknown[]): void;
    /** Log at `debug` level. */
    debug(msg?: string | object, ...args: unknown[]): void;
    /** Log at `info` level. */
    info(msg?: string | object, ...args: unknown[]): void;
    /** Log at `warn` level. */
    warn(msg?: string | object, ...args: unknown[]): void;
    /** Log at `error` level. */
    error(msg?: string | object, ...args: unknown[]): void;
    /** Log at `fatal` level. */
    fatal(msg?: string | object, ...args: unknown[]): void;

    /** Return a child logger with bound fields merged into every record. */
    child(bindings: Record<string, unknown>): Logger;

    /** Flush any pending writes to their destinations. */
    flush(): void;

    /** Close the logger and release underlying resources (e.g. file handles). */
    $shutdown(): Promise<void>;

    /** The records in the memory buffer (see `bufferSize`), newest first. Empty when the buffer is off. */
    recent(): LogEntry[];

    /**
     * Reads records from the log files, newest first, older than the given time (see `ReadOlderOptions`). Without
     * a log file, returns no entries and `more: false`. Never throws: a file that can't be read is skipped.
     */
    readOlder(options: ReadOlderOptions): Promise<ReadOlderResult>;

    /** Resolves once the buffer has been refilled from the log files at start-up (at once when there's nothing to refill). */
    ready(): Promise<void>;

    /** When the root logger was made: a stream's client that sees it change knows `seq` started again. */
    readonly startedAt: Date;

    /**
     * Opens a live stream (see `LogStream`): replays the buffered records it wants, then gets each new one. Below
     * `level`, its records go to the streams only. Returns what closes it.
     */
    subscribe(stream: LogStream): () => void;

    /** How many streams are open. */
    readonly streams: number;

    /** Ends and closes every stream (calls each one's `end`), e.g. at shutdown. */
    endStreams(): void;
}

/** A live stream of records (see `Logger.subscribe`). */
export interface LogStream {
    /**
     * The level wanted per module: a module name, `-` for records without a module, `*` for every record. A record
     * not covered is not sent.
     */
    levels: Record<string, LogLevel>;
    /** Replays only the buffered records numbered after this; unset: every buffered record the levels allow. */
    after?: number;
    /** Gets each record as its JSON line; `seq` is the record's number in the buffer, null when it isn't buffered. */
    record(line: string, seq: number | null): void;
    /** Called by `endStreams()`. */
    end?(): void;
}

/** A record as written: the level number, the ISO time, the message, and every other field. */
export interface LogEntry {
    level: number;
    time: string;
    msg: string;
    [field: string]: unknown;
}

/** Which records `readOlder()` returns. */
export interface ReadOlderOptions {
    /** Only records at or before this time. */
    before: Date;
    /**
     * How many records at exactly `before` (the same millisecond) to leave out: the newest ones, already shown by
     * the caller. Default 0.
     */
    skip?: number;
    /** The most records returned. */
    limit: number;
    /**
     * Stop after walking this many bytes of records at or before `before` (default 10 MB), so one call never reads
     * all the files. Records newer than `before` are passed over without counting.
     */
    maxBytes?: number;
}

/** What `readOlder()` returns. */
export interface ReadOlderResult {
    /** Newest first. */
    entries: LogEntry[];
    /** Older records may still be in the files: the call stopped at `limit` or `maxBytes`. */
    more: boolean;
}

/** Options for creating a logger. */
// @todo rename to LoggerConfig .
export interface LoggerOptions {
    /** Minimum level to emit. Defaults to `debug`. */
    level?: LogLevel;
    /** Base fields merged into every record. */
    base?: Record<string, unknown>;
    /** Whether to write to the console (stdout/stderr). Defaults to true. */
    console?: boolean;
    /** Path to a rotating log file. When omitted, no file output is used. */
    file?: string;
    /** Maximum size of a single log file before it rotates. Defaults to `'10m'`. */
    fileSize?: string;
    /** How often to rotate regardless of size: `'daily'` or `'hourly'`. Defaults to `'daily'`. */
    frequency?: 'daily' | 'hourly';
    /** Maximum number of rotated files to keep. Defaults to `14`. */
    fileLimit?: number;
    /**
     * Number of the latest records kept in memory, for `recent()`. Defaults to `5000`; `0` turns the buffer off.
     * With a `file`, the buffer is refilled from the newest log files at start-up.
     */
    bufferSize?: number;
    /** Field names written as `"***"` at any depth, everywhere (console, file, buffer, streams). */
    redact?: string[];
    /** Applied to every record as written, everywhere: the Vault's passwords replaced by their names (docs/vault.md, Never to the model). */
    filter?: (text: string) => string;
}

/** Parse a human-readable size string like `'10m'`, `'500k'`, or `'1g'` into bytes. */
export function parseSize(size: string): number {
    const match = /^(\d+(?:\.\d+)?)\s*([bkmg]?)$/i.exec(size.trim());
    if (!match) throw new Error(`Invalid size: "${size}" (expected e.g. "10m", "500k", "1g")`);
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    const multipliers: Record<string, number> = { b: 1, k: 1024, m: 1024 * 1024, g: 1024 * 1024 * 1024 };
    return Math.round(value * (multipliers[unit] ?? 1));
}

/** Format a Date as `yyyy-mm-dd`. */
function dateStamp(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/** Escape a string so it matches literally inside a RegExp. */
function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Format a Date as `HH:MM:ss`. */
function timeStamp(date: Date): string {
    const h = String(date.getHours()).padStart(2, '0');
    const m = String(date.getMinutes()).padStart(2, '0');
    const s = String(date.getSeconds()).padStart(2, '0');
    return `${h}:${m}:${s}`;
}

/** The field types copied from an Error's own fields (see `serializeError`). */
const ERROR_FIELD_TYPES = new Set(['string', 'number', 'boolean', 'bigint']);

/**
 * Convert an Error into a plain object, since `JSON.stringify` writes Errors as `{}`. Own fields
 * with simple values (e.g. Node's `code`, `errno`, `syscall`, `port`) and an Error or simple-value
 * `cause` are kept. Object fields are dropped: libraries attach things like `response`, `config`
 * or `request` to errors, which can be large and carry credentials.
 */
function serializeError(error: Error): Record<string, unknown> {
    const serialized: Record<string, unknown> = { type: error.name, message: error.message, stack: error.stack };
    for (const [key, value] of Object.entries(error)) {
        // `name` is often an own field (custom errors set `this.name`); it's already written as `type`.
        if (key === 'name' || key in serialized || !ERROR_FIELD_TYPES.has(typeof value)) continue;
        serialized[key] = value;
    }
    // A cause that's an Error is serialized the same way; a plain object is dropped like the fields above.
    const cause = error.cause;
    if (cause instanceof Error || ERROR_FIELD_TYPES.has(typeof cause)) serialized.cause = cause;
    return serialized;
}

/**
 * `JSON.stringify` that never throws on log data: BigInts are written as strings, Errors as
 * `{ type, message, stack, ... }` and circular references as `"[Circular]"`. An object referenced
 * twice without a cycle is written both times.
 */
function safeStringify(value: unknown, redact?: ReadonlySet<string>): string {
    // The chain of objects from the root down to the one being serialized, as JSON.stringify walks
    // them (an Error's serialized replacement), alongside the values they came from for cycle checks.
    const holders: object[] = [];
    const originals: object[] = [];
    return JSON.stringify(value, function (this: unknown, key: string, val: unknown) {
        if (redact?.has(key) && val !== undefined) return '***';
        if (typeof val === 'bigint') return val.toString();
        if (typeof val !== 'object' || val === null) return val;
        // `this` is the object holding the current key; drop ancestors we've already left.
        while (holders.length > 0 && holders[holders.length - 1] !== this) {
            holders.pop();
            originals.pop();
        }
        if (originals.includes(val)) return '[Circular]';
        const out = val instanceof Error ? serializeError(val) : val;
        holders.push(out);
        originals.push(val);
        return out;
    });
}

/** The ANSI color code for each level (used when the console supports color). */
const LEVEL_COLORS: Record<LogLevel, string> = {
    trace: '\x1b[90m',
    debug: '\x1b[36m',
    info: '\x1b[32m',
    warn: '\x1b[33m',
    error: '\x1b[31m',
    fatal: '\x1b[41;97m'
};
/** The ANSI color code for the module name. */
const MODULE_COLOR = '\x1b[35m';
const RESET = '\x1b[0m';

/** How many times a failed deletion of an old log file is retried before giving up. */
const MAX_DELETE_RETRIES = 3;

/** The longest record kept as is in the memory buffer, in characters. A longer one is cut (see `truncateRecord`). */
export const MAX_BUFFERED_LINE = 16 * 1024;
/** The longest message kept in a cut record, and the longest other string field. */
const TRUNCATED_MSG_LENGTH = 4096;
const TRUNCATED_FIELD_LENGTH = 200;
/** `readOlder()`'s default `maxBytes`. */
const DEFAULT_READ_BYTES = 10 * 1024 * 1024;
/** The size of each read when walking a log file backwards. */
const READ_CHUNK = 64 * 1024;
/** How much of a file's start is read to find its first record's time. */
const FIRST_LINE_BYTES = 64 * 1024;

/** Parses one log file line into a record, or undefined when it isn't one (half-written, damaged, not ours). */
function parseEntry(line: string): LogEntry | undefined {
    try {
        const value: unknown = JSON.parse(line);
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
        const entry = value as Record<string, unknown>;
        if (typeof entry.level !== 'number' || typeof entry.time !== 'string' || Number.isNaN(Date.parse(entry.time))) return undefined;
        if (typeof entry.msg !== 'string') entry.msg = '';
        return entry as LogEntry;
    } catch {
        return undefined;
    }
}

/**
 * The short form of a record too long for the buffer: its numbers, booleans and short strings (level, time, module,
 * IDs), the message cut to 4096 characters, and `truncated: true`. Objects (errors, payloads) are dropped.
 */
function truncateRecord(record: Record<string, unknown>, redact?: ReadonlySet<string>): string {
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
        if (key === 'msg' || redact?.has(key)) continue;
        if (typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value.length <= TRUNCATED_FIELD_LENGTH)) kept[key] = value;
    }
    kept.msg = String(record.msg ?? '').slice(0, TRUNCATED_MSG_LENGTH);
    kept.truncated = true;
    return JSON.stringify(kept);
}

/** Yields a file's lines from the last to the first, each with its size in bytes (newline included), reading 64 KB at a time. */
async function* readLinesBackward(file: string): AsyncGenerator<{ text: string; bytes: number }> {
    const handle = await fs.promises.open(file, 'r');
    try {
        let position = (await handle.stat()).size;
        // The start of a line whose beginning is in a chunk not read yet.
        let carry = Buffer.alloc(0);
        while (position > 0) {
            const size = Math.min(READ_CHUNK, position);
            position -= size;
            const chunk = Buffer.alloc(size);
            await handle.read(chunk, 0, size, position);
            const data = Buffer.concat([chunk, carry]);
            // Each newline ends the line before it; the bytes after the last one found are a whole line.
            let end = data.length;
            let newline = end > 0 ? data.lastIndexOf(0x0a, end - 1) : -1;
            while (newline >= 0) {
                if (end > newline + 1) yield { text: data.subarray(newline + 1, end).toString('utf8'), bytes: end - newline };
                end = newline;
                newline = end > 0 ? data.lastIndexOf(0x0a, end - 1) : -1;
            }
            carry = data.subarray(0, end);
        }
        if (carry.length > 0) yield { text: carry.toString('utf8'), bytes: carry.length + 1 };
    } finally {
        await handle.close();
    }
}

/** The time (ms) of a file's first record, or undefined when it can't be read from the file's first 64 KB. */
async function firstRecordTime(file: string): Promise<number | undefined> {
    const handle = await fs.promises.open(file, 'r');
    try {
        const buffer = Buffer.alloc(FIRST_LINE_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, FIRST_LINE_BYTES, 0);
        const newline = buffer.subarray(0, bytesRead).indexOf(0x0a);
        if (newline < 0) return undefined;
        const entry = parseEntry(buffer.subarray(0, newline).toString('utf8'));
        return entry ? Date.parse(entry.time) : undefined;
    } finally {
        await handle.close();
    }
}

/** A record in the memory buffer. */
interface Buffered {
    line: string;
    /** Its number, counting up from 1 since start-up; null for a record refilled from the files. */
    seq: number | null;
    level: number;
    moduleKey: string;
}

/** The module a record's fields name, or `-` without one. */
function moduleKeyOf(fields: Record<string, unknown>): string {
    return typeof fields.module === 'string' && fields.module !== '' ? fields.module : '-';
}

/** Whether a stream wants a record at `level` from module key `moduleKey` (its own entry, or `*`). */
function wants(stream: LogStream, moduleKey: string, level: number): boolean {
    const own = stream.levels[moduleKey];
    const all = stream.levels['*'];
    return (own != null && level >= LOG_LEVELS[own]) || (all != null && level >= LOG_LEVELS[all]);
}

/** Hands a record to a stream; a stream that throws doesn't break logging. */
function send(stream: LogStream, line: string, seq: number | null): void {
    try {
        stream.record(line, seq);
    } catch {
        // The stream's own problem: its owner closes it.
    }
}

/**
 * A simple, dependency-free logger with a pino-compatible API. It writes to
 * the console and (optionally) to a rotating log file in parallel.
 */
class SimpleLogger implements Logger {
    readonly level: LogLevel;
    private readonly base: Record<string, unknown>;
    private readonly consoleEnabled: boolean;
    private readonly useColor: boolean;
    /** The logger that owns the file output. Children write through it so there is a single stream and rotation state. */
    private root: SimpleLogger = this;

    // Rotating-file state (only used on the root logger).
    private readonly filePath?: string;
    private readonly maxFileSize: number = Number.POSITIVE_INFINITY;
    private readonly frequency: 'daily' | 'hourly' = 'daily';
    private readonly fileLimit: number = 14;
    private stream?: fs.WriteStream;
    private currentFile = '';
    private lastRotationStamp = '';
    private bytesWritten = 0;
    /** The number of file writes that have been issued but not yet acknowledged. */
    private pendingWrites = 0;
    /** The current period's file number, so size-based rotations within a period get distinct filenames. Reset to 0 on a new period. */
    private sequence = 0;
    /** The log file paths, oldest first: files left by earlier runs (found on startup) followed by the ones this logger created. Used for pruning, since `createWriteStream` opens files lazily and `readdirSync` may not yet see them. */
    private readonly rotatedFiles: string[] = [];
    /** Files whose deletion failed, with the number of failed retries. Retried on each prune, up to `MAX_DELETE_RETRIES`. */
    private readonly pendingDeletions: Map<string, number> = new Map();

    // Memory buffer (only used on the root logger).
    /** The most records kept in `buffer`; 0: no buffer. */
    private readonly bufferSize: number = 0;
    /** The latest records, oldest first: the JSON line (no newline), its number (null when refilled), level and module key. */
    private readonly buffer: Buffered[] = [];
    /** The number of the last record buffered. */
    private seq = 0;
    /** The open streams, and the lowest level any of them wants per module key (`-`, `*`, or a module). */
    private readonly subscribers = new Set<LogStream>();
    private live = new Map<string, number>();
    private redact?: ReadonlySet<string>;
    private filter: (text: string) => string = (text) => text;
    /** This logger's module (from its bindings), or `-`: which streams' levels apply to its records. */
    private readonly moduleKey: string;
    private readonly createdAt = new Date();
    /** The refill of the buffer from the log files, started by the constructor. */
    private refill: Promise<void> = Promise.resolve();

    constructor(options: LoggerOptions = {}) {
        this.level = options.level ?? 'debug';
        this.base = options.base ?? {};
        this.consoleEnabled = options.console ?? true;
        this.useColor = process.stdout.isTTY === true && process.env.NO_COLOR === undefined;
        this.bufferSize = Math.max(0, Math.floor(options.bufferSize ?? 5000)) || 0;
        this.moduleKey = moduleKeyOf(this.base);
        if (options.redact && options.redact.length > 0) this.redact = new Set(options.redact);
        if (options.filter) this.filter = options.filter;

        if (options.file) {
            this.filePath = options.file;
            this.maxFileSize = parseSize(options.fileSize ?? '10m');
            this.frequency = options.frequency ?? 'daily';
            this.fileLimit = options.fileLimit ?? 14;
            fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
            // Pick up files from earlier runs so `fileLimit` applies across restarts, then prune them.
            const existing = this.findExistingFiles();
            this.rotatedFiles.push(...existing.map((found) => found.file));
            // Resume the current period's numbering, so we reopen its newest file (rotating from there
            // if it's full) instead of appending to app-<stamp>.log and each full -N file in turn.
            const stamp = this.rotationStamp(new Date());
            this.sequence = Math.max(0, ...existing.filter((found) => found.stamp === stamp).map((found) => found.sequence));
            this.openStream(stamp);
            this.pruneOldFiles();
            // Refill the buffer with the records before this moment (not the ones logged from now on), without
            // holding up the constructor or any writes.
            if (this.bufferSize > 0) this.refill = this.refillBuffer(new Date(Date.now() - 1));
        }
    }

    isEnabled(level: LogLevel): boolean {
        return this.written(level) || LOG_LEVELS[level] >= this.liveLevel();
    }

    /** Whether `level` is at or above the logger's own level: written to the console, the file and the buffer. */
    private written(level: LogLevel): boolean {
        return LOG_LEVELS[level] >= LOG_LEVELS[this.level];
    }

    /** The lowest level an open stream wants for this logger's module; Infinity with none. */
    private liveLevel(): number {
        const live = this.root.live;
        if (live.size === 0) return Number.POSITIVE_INFINITY;
        return Math.min(live.get(this.moduleKey) ?? Number.POSITIVE_INFINITY, live.get('*') ?? Number.POSITIVE_INFINITY);
    }

    trace(msg?: string | object, ...args: unknown[]): void {
        this.log('trace', msg, args);
    }

    debug(msg?: string | object, ...args: unknown[]): void {
        this.log('debug', msg, args);
    }

    info(msg?: string | object, ...args: unknown[]): void {
        this.log('info', msg, args);
    }

    warn(msg?: string | object, ...args: unknown[]): void {
        this.log('warn', msg, args);
    }

    error(msg?: string | object, ...args: unknown[]): void {
        this.log('error', msg, args);
    }

    fatal(msg?: string | object, ...args: unknown[]): void {
        this.log('fatal', msg, args);
    }

    child(bindings: Record<string, unknown>): Logger {
        // The child has no file or buffer options of its own: its file writes and buffered records go through the root logger.
        const child = new SimpleLogger({
            level: this.level,
            base: { ...this.base, ...bindings },
            console: this.consoleEnabled,
            bufferSize: 0
        });
        child.root = this.root;
        return child;
    }

    get startedAt(): Date {
        return this.root.createdAt;
    }

    get streams(): number {
        return this.root.subscribers.size;
    }

    subscribe(stream: LogStream): () => void {
        const root = this.root;
        // Replayed and added in one go: no record can fall between the two.
        for (const buffered of root.buffer) {
            if (stream.after != null && (buffered.seq == null || buffered.seq <= stream.after)) continue;
            if (wants(stream, buffered.moduleKey, buffered.level)) send(stream, buffered.line, buffered.seq);
        }
        root.subscribers.add(stream);
        root.updateLive();
        return () => {
            if (root.subscribers.delete(stream)) root.updateLive();
        };
    }

    endStreams(): void {
        const root = this.root;
        const streams = [...root.subscribers];
        root.subscribers.clear();
        root.updateLive();
        for (const stream of streams) {
            try {
                stream.end?.();
            } catch {
                // A stream's own failure doesn't stop the others ending.
            }
        }
    }

    /** Works out the lowest level wanted per module key again, after a stream opened or closed. */
    private updateLive(): void {
        const live = new Map<string, number>();
        for (const stream of this.subscribers) {
            for (const [key, level] of Object.entries(stream.levels)) {
                const value = LOG_LEVELS[level];
                if (value != null) live.set(key, Math.min(live.get(key) ?? Number.POSITIVE_INFINITY, value));
            }
        }
        this.live = live;
    }

    flush(): void {
        // Write streams are synchronous to the OS for our purposes; nothing to drain.
    }

    recent(): LogEntry[] {
        const entries: LogEntry[] = [];
        const buffer = this.root.buffer;
        for (let i = buffer.length - 1; i >= 0; i--) {
            const entry = parseEntry(buffer[i].line);
            if (entry) entries.push(entry);
        }
        return entries;
    }

    async readOlder(options: ReadOlderOptions): Promise<ReadOlderResult> {
        const { entries, more } = await this.root.readLines(options);
        return { entries: entries.map((found) => found.entry), more };
    }

    ready(): Promise<void> {
        return this.root.refill;
    }

    async $shutdown(): Promise<void> {
        // A child doesn't own the file; it only waits for pending writes and leaves the stream open for the root.
        if (this.root !== this) return this.root.waitForWrites();

        // Don't close the file under the refill's reads.
        await this.refill;

        // Wait for all pending file writes (and any rotations they trigger) to
        // complete before closing the stream, so no records or rotations are lost.
        if (this.filePath) await this.waitForWrites();
        await new Promise<void>((resolve) => {
            if (!this.stream) return resolve();
            const stream = this.stream;
            this.stream = undefined;
            stream.end(() => resolve());
        });
        // Final prune now that all files are flushed to disk, so pending deletions
        // (queued because of lazy stream creation) can be completed.
        if (this.filePath) this.pruneOldFiles();
    }

    /** Resolves once all issued file writes have been acknowledged. */
    private waitForWrites(): Promise<void> {
        if (this.pendingWrites === 0) return Promise.resolve();
        return new Promise<void>((resolve) => {
            const check = () => {
                if (this.pendingWrites === 0) resolve();
                else setImmediate(check);
            };
            check();
        });
    }

    // --- internals -------------------------------------------------------

    private log(level: LogLevel, msg?: string | object, args: unknown[] = []): void {
        // Below the logger's level, a record is built only when an open stream wants it, and then goes to the streams only.
        const written = this.written(level);
        if (!written && LOG_LEVELS[level] < this.liveLevel()) return;
        const redact = this.root.redact;

        const now = new Date();
        const record: Record<string, unknown> = {
            level: LOG_LEVELS[level],
            time: now.toISOString(),
            ...this.base
        };

        // Normalize pino-style call signatures into { msg, ...fields }.
        let message = '';
        if (msg instanceof Error) {
            message = msg.message;
            record.err = serializeError(msg);
        } else if (typeof msg === 'string') {
            message = msg;
        } else if (msg && typeof msg === 'object') {
            Object.assign(record, msg);
            if (typeof (msg as Record<string, unknown>).msg === 'string') {
                message = (msg as Record<string, unknown>).msg as string;
            }
        }

        // Append any extra arguments.
        for (const arg of args) {
            if (arg instanceof Error) {
                record.err = record.err ?? serializeError(arg);
            } else if (arg !== undefined && arg !== null) {
                message += `${message ? ' ' : ''}${typeof arg === 'object' ? safeStringify(arg, redact) : String(arg)}`;
            }
        }

        // Ensure the message is always present in the record.
        record.msg = message;

        const root = this.root;
        const jsonLine = root.filter(safeStringify(record, redact)) + '\n';
        // The buffer's and the streams' copy: a record too long is cut (see truncateRecord).
        const line = jsonLine.length - 1 > MAX_BUFFERED_LINE ? root.filter(truncateRecord(record, redact)) : jsonLine.slice(0, -1);

        if (!written) {
            root.publish(line, null, this.moduleKey, LOG_LEVELS[level]);
            return;
        }

        let seq: number | null = null;
        if (root.bufferSize > 0) {
            seq = ++root.seq;
            root.remember([{ line, seq, level: LOG_LEVELS[level], moduleKey: this.moduleKey }]);
        }
        root.publish(line, seq, this.moduleKey, LOG_LEVELS[level]);

        const output = root.filter(this.formatConsole(level, now, message, record));
        if (this.consoleEnabled) {
            // Errors and above go to stderr, everything else to stdout.
            const target = LOG_LEVELS[level] >= LOG_LEVELS.error ? process.stderr : process.stdout;
            target.write(output + '\n');
        }

        if (this.root.filePath) {
            this.root.writeToFile(jsonLine);
        }
    }

    private formatConsole(level: LogLevel, now: Date, message: string, record: Record<string, unknown>): string {
        // The module is shown after the level, so it's left out of the fields.
        const module = typeof record.module === 'string' && record.module ? record.module : undefined;
        const fields = Object.entries(record).filter(([k]) => !['level', 'time', 'msg', ...(module ? ['module'] : [])].includes(k));
        const fieldsStr = fields.length ? ` ${safeStringify(Object.fromEntries(fields), this.root.redact)}` : '';
        const body = `${message}${fieldsStr}`;

        if (!this.useColor) return `[${now.toISOString()}] ${level.toUpperCase().padEnd(5)}${module ? ` [${module}]` : ''} ${body}`;
        const color = LEVEL_COLORS[level];
        const moduleStr = module ? ` ${MODULE_COLOR}[${module}]${RESET}` : '';
        return `[${timeStamp(now)}] ${color}${level.toUpperCase().padEnd(5)}${RESET}${moduleStr} ${body}`;
    }

    /** Sends a record to every open stream that wants it. */
    private publish(line: string, seq: number | null, moduleKey: string, level: number): void {
        for (const stream of this.subscribers) {
            if (wants(stream, moduleKey, level)) send(stream, line, seq);
        }
    }

    /** Adds records (oldest first) to the end of the buffer, dropping the oldest beyond `bufferSize`. */
    private remember(lines: Buffered[]): void {
        this.buffer.push(...lines);
        if (this.buffer.length > this.bufferSize) this.buffer.splice(0, this.buffer.length - this.bufferSize);
    }

    /**
     * Puts the records written before `before` back in the buffer, behind the ones logged since start-up, up to
     * `bufferSize` in all. Never rejects.
     */
    private async refillBuffer(before: Date): Promise<void> {
        try {
            const { entries } = await this.readLines({ before, limit: this.bufferSize });
            const older = entries.reverse().map(({ entry, text }) => ({
                line: text.length > MAX_BUFFERED_LINE ? truncateRecord(entry, this.redact) : text,
                seq: null,
                level: entry.level,
                moduleKey: moduleKeyOf(entry)
            }));
            this.buffer.unshift(...older);
            if (this.buffer.length > this.bufferSize) this.buffer.splice(0, this.buffer.length - this.bufferSize);
        } catch {
            // Nothing to refill from: the buffer starts with this run's records.
        }
    }

    /**
     * `readOlder()` on the root: walks the log files from the newest record back, keeping the line of each record
     * found. A file whose first record is after `before` is passed over without reading it.
     */
    private async readLines(options: ReadOlderOptions): Promise<{ entries: { entry: LogEntry; text: string }[]; more: boolean }> {
        const found: { entry: LogEntry; text: string }[] = [];
        if (!this.filePath || options.limit < 1) return { entries: found, more: false };

        const before = options.before.getTime();
        const maxBytes = options.maxBytes ?? DEFAULT_READ_BYTES;
        let skip = Math.max(0, options.skip ?? 0);
        let bytes = 0;

        let files: string[];
        try {
            files = this.findExistingFiles()
                .map((existing) => existing.file)
                .reverse();
        } catch {
            return { entries: found, more: false };
        }

        for (const file of files) {
            try {
                const first = await firstRecordTime(file);
                if (first !== undefined && first > before) continue;
                for await (const { text, bytes: size } of readLinesBackward(file)) {
                    const entry = parseEntry(text);
                    if (!entry) continue;
                    const time = Date.parse(entry.time);
                    if (time > before) continue;
                    bytes += size;
                    if (time === before && skip > 0) {
                        skip--;
                        continue;
                    }
                    found.push({ entry, text });
                    if (found.length >= options.limit || bytes >= maxBytes) return { entries: found, more: true };
                }
            } catch {
                // Pruned since it was listed, or unreadable: go on with the next file.
            }
        }
        return { entries: found, more: false };
    }

    private rotationStamp(date: Date): string {
        if (this.frequency === 'hourly') {
            const h = String(date.getHours()).padStart(2, '0');
            return `${dateStamp(date)}-${h}`;
        }
        return dateStamp(date);
    }

    private writeToFile(line: string): void {
        // Open the stream if we don't have one yet.
        if (!this.stream) this.openStream();

        // Rotate on a new period (daily/hourly) before picking the stream, so
        // the record goes to the new file rather than the one rotate() just ended.
        const stamp = this.rotationStamp(new Date());
        if (stamp !== this.lastRotationStamp) {
            this.rotate(stamp);
        }

        const stream = this.stream;
        if (!stream) return;

        this.pendingWrites++;
        stream.write(line, () => {
            this.pendingWrites--;
        });

        // Count the bytes and rotate when the write is issued, not when it is acknowledged, so a burst
        // of writes can't all land in one file before the size check runs. end() in rotate() still
        // flushes this record to the old file.
        this.bytesWritten += Buffer.byteLength(line);
        if (this.bytesWritten >= this.maxFileSize) {
            this.rotate(stamp);
        }
    }

    private openStream(stamp = this.rotationStamp(new Date())): void {
        this.currentFile = this.buildFileName(stamp);
        fs.mkdirSync(path.dirname(this.filePath!), { recursive: true });
        const file = this.currentFile;
        const stream = fs.createWriteStream(file, { flags: 'a' });
        // A file error (bad path, disk full, ...) must never crash the process: report it on
        // stderr and drop the stream so the next write tries to reopen the file.
        stream.on('error', (error) => {
            process.stderr.write(`[logger] Unable to write to "${file}": ${error.message}\n`);
            if (this.stream === stream) this.stream = undefined;
        });
        this.stream = stream;
        this.lastRotationStamp = stamp;

        // Track the file so pruning is reliable even though createWriteStream opens lazily.
        if (!this.rotatedFiles.includes(this.currentFile)) this.rotatedFiles.push(this.currentFile);

        // Recover the current size so we don't rotate immediately on restart.
        try {
            const stat = fs.statSync(this.currentFile);
            this.bytesWritten = stat.size;
        } catch {
            this.bytesWritten = 0;
        }
    }

    /**
     * Find the log files already in the directory from earlier runs, oldest first (by period stamp,
     * then sequence). Only names this logger would build for its frequency are matched, e.g.
     * `app-2026-01-01.log` and `app-2026-01-01-3.log` for daily rotation of `app.log`.
     */
    private findExistingFiles(): { file: string; stamp: string; sequence: number }[] {
        const dir = path.dirname(this.filePath!);
        const ext = path.extname(this.filePath!) || '.log';
        const baseName = path.basename(this.filePath!, ext);
        const stamp = this.frequency === 'hourly' ? '\\d{4}-\\d{2}-\\d{2}-\\d{2}' : '\\d{4}-\\d{2}-\\d{2}';
        const pattern = new RegExp(`^${escapeRegExp(baseName)}-(${stamp})(?:-(\\d+))?${escapeRegExp(ext)}$`);

        const found: { file: string; stamp: string; sequence: number }[] = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const match = entry.isFile() ? pattern.exec(entry.name) : null;
            if (match) found.push({ file: path.join(dir, entry.name), stamp: match[1], sequence: Number(match[2] ?? 0) });
        }
        return found.sort((a, b) => a.stamp.localeCompare(b.stamp) || a.sequence - b.sequence);
    }

    private buildFileName(stamp: string): string {
        const dir = path.dirname(this.filePath!);
        const ext = path.extname(this.filePath!) || '.log';
        const baseName = path.basename(this.filePath!, ext);
        // Include the sequence (only when > 0) so size-based rotations within a
        // single period produce distinct files: base-2026-01-01.log, base-2026-01-01-1.log, ...
        const suffix = this.sequence > 0 ? `-${this.sequence}` : '';
        return path.join(dir, `${baseName}-${stamp}${suffix}${ext}`);
    }

    private rotate(stamp: string): void {
        // Close the current stream. Once it has fully closed its file is guaranteed
        // to exist on disk, at which point we can safely prune old files.
        const oldStream = this.stream;
        this.stream = undefined;
        if (oldStream) {
            oldStream.end(() => this.pruneOldFiles());
        } else {
            this.pruneOldFiles();
        }
        // A size-based rotation in the same period takes the next number; a new period
        // starts again at the un-numbered file (app-2026-01-02.log, not app-2026-01-02-1.log).
        this.sequence = stamp === this.lastRotationStamp ? this.sequence + 1 : 0;
        this.openStream(stamp);
    }

    private pruneOldFiles(): void {
        // The files to keep are the newest `fileLimit` entries of the registry (oldest first: files
        // from earlier runs sorted by name, then the ones this logger created). Everything older is
        // a deletion candidate. Because createWriteStream opens files lazily, some candidates may not
        // exist on disk yet; we delete those that do and queue the rest for retry on later prunes.
        // The current file is always kept, so a limit below 1 behaves like 1. Otherwise trimming
        // the registry below would drop the current file and it would never be pruned later.
        const limit = Math.max(1, this.fileLimit);
        const keepFrom = Math.max(0, this.rotatedFiles.length - limit);
        const candidates = this.rotatedFiles.slice(0, keepFrom);

        for (const file of candidates) {
            if (file === this.currentFile) continue;
            try {
                fs.unlinkSync(file);
            } catch {
                // Possibly not on disk yet (lazy stream) - remember it to retry on later prunes.
                if (!this.pendingDeletions.has(file)) this.pendingDeletions.set(file, 0);
            }
        }

        // Retry previously-failed deletions. A lazily-created file shows up within a prune or two;
        // one that keeps failing (e.g. no permission) is reported once and given up on.
        for (const [file, retries] of [...this.pendingDeletions]) {
            if (file === this.currentFile || candidates.includes(file)) {
                if (file === this.currentFile) this.pendingDeletions.delete(file);
                continue;
            }
            try {
                fs.unlinkSync(file);
                this.pendingDeletions.delete(file);
            } catch (error) {
                if (retries + 1 < MAX_DELETE_RETRIES) {
                    this.pendingDeletions.set(file, retries + 1);
                } else {
                    this.pendingDeletions.delete(file);
                    process.stderr.write(`[logger] Unable to delete old log file "${file}": ${(error as Error).message}\n`);
                }
            }
        }

        // Drop registry entries that are no longer relevant (already deleted or kept).
        if (this.rotatedFiles.length > limit) {
            this.rotatedFiles.splice(0, this.rotatedFiles.length - limit);
        }
    }
}

/** Create a new logger with pino-compatible options. */
export function createLogger(options: LoggerOptions = {}): Logger {
    return new SimpleLogger(options);
}
