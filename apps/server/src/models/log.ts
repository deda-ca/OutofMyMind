import { LOG_LEVELS, type LogEntry, type Logger, type LoggerOptions, type LogLevel } from '../utility/index.ts';
import type { LogQuery, LogRecord, LogStreamQuery, LogStreamStart, LogView } from '../types/index.ts';

/** How many live streams may be open at once. */
export const LOG_STREAMS = 5;

/** Where a live stream's messages go: the route writes them to the HTTP response. */
export interface LogStreamOutput {
    start(start: LogStreamStart): void;
    /** `seq`: the record's number in the buffer, null when it isn't buffered; `live`: below the server's level, not on disk. */
    record(record: LogRecord, seq: number | null, live: boolean): void;
    end(): void;
}

/** What the log model receives: any logger of the tree (they all read the root's buffer and files), and the log settings. */
export interface LogContext {
    logger: Logger;
    /** The logger's options (`config.log`): the buffer size and whether there's a file. Omitted: the logger's defaults. */
    log?: Pick<LoggerOptions, 'bufferSize' | 'file'>;
}

/** The level names, highest value first, to name a level number. */
const LEVELS_DOWN = (Object.entries(LOG_LEVELS) as [LogLevel, number][]).sort((a, b) => b[1] - a[1]);

/** The name of a level number: the highest level at or below it (`trace` below them all). */
export function levelName(level: number): LogLevel {
    return LEVELS_DOWN.find(([, value]) => level >= value)?.[0] ?? 'trace';
}

/** A record as written, in the viewer's shape: the level name, the time as a Date, the module, the rest as fields. */
export function toLogRecord(entry: LogEntry): LogRecord {
    const { level, time, msg, module, ...fields } = entry;
    const named = typeof module === 'string' && module !== '';
    // A module that isn't a name (not expected) stays visible among the fields.
    if (!named && module !== undefined) fields.module = module;
    return { time: new Date(time), level: levelName(level), module: named ? module : null, msg, fields };
}

/**
 * The log viewer (docs/logger.md, Log viewer): the latest records from the logger's memory buffer, older ones from its
 * files a page at a time, and live streams. Reading is the logger's; this only shapes the records for the page.
 */
export class LogModel {
    private readonly logger: Logger;
    private readonly bufferSize: number;
    private readonly hasFile: boolean;

    constructor(ctx: LogContext) {
        this.logger = ctx.logger;
        this.bufferSize = Math.max(0, Math.floor(ctx.log?.bufferSize ?? 5000)) || 0;
        this.hasFile = Boolean(ctx.log?.file);
    }

    /** Called when the server starts. */
    public start(): void {}

    /** Called when the server stops. The server ends the open streams (`logger.endStreams()`) before it closes. */
    public stop(): void {}

    /**
     * No `before`: the buffer, newest first (once the start-up refill is done). With `before`: up to `bufferSize`
     * records from the files at or before it, leaving out the `skip` newest at exactly `before` (already shown).
     */
    public async list(query: LogQuery): Promise<LogView> {
        const view = { enabled: this.bufferSize > 0, level: this.logger.level };
        if (!view.enabled) return { ...view, records: [], more: false };

        if (!query.before) {
            await this.logger.ready();
            const entries = this.logger.recent();
            // A buffer that isn't full holds everything the files had at start-up and everything since.
            return { ...view, records: entries.map(toLogRecord), more: this.hasFile && entries.length >= this.bufferSize };
        }

        const page = await this.logger.readOlder({ before: query.before, skip: query.skip ?? 0, limit: this.bufferSize });
        return { ...view, records: page.entries.map(toLogRecord), more: page.more };
    }

    /** How many live streams are open. */
    public get streams(): number {
        return this.logger.streams;
    }

    /**
     * Opens a live stream: `start`, the buffered records the levels allow (only those after `after` when `since` is
     * this server's start), then each new one. Returns what closes it.
     */
    public async open(query: LogStreamQuery, out: LogStreamOutput): Promise<() => void> {
        // The first replay holds the records refilled from the files too.
        await this.logger.ready();
        const startedAt = this.logger.startedAt.toISOString();
        out.start({ startedAt, level: this.logger.level, enabled: this.bufferSize > 0, more: this.hasFile });
        const written = LOG_LEVELS[this.logger.level];
        return this.logger.subscribe({
            levels: query.levels,
            after: query.since === startedAt ? query.after : undefined,
            record: (line, seq) => {
                const entry = JSON.parse(line) as LogEntry;
                out.record(toLogRecord(entry), seq, entry.level < written);
            },
            end: () => out.end()
        });
    }
}
