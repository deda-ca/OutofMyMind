import z from 'zod';
import { LOG_MODULES } from '@jarvis/shared';

/** The level names, lowest first. */
export const LOG_LEVEL_NAMES = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;

/** A level name. */
export type LogLevelName = (typeof LOG_LEVEL_NAMES)[number];

/** GET /system/log: no `before` for the memory buffer; `before` (and `skip`) for the page of older records from the log files. */
export const LogQuerySchema = z
    .object({
        /** The time of the oldest record the page shows. */
        before: z.coerce.date().optional(),
        /** How many records the page shows at exactly `before` (the same millisecond). */
        skip: z.coerce.number().int().min(0).max(1_000_000).optional()
    })
    .strict();
export type LogQuery = z.infer<typeof LogQuerySchema>;

/** What a live stream may name: a module, `-` for records without one, `*` for all. */
const LOG_STREAM_KEYS = new Set<string>([...LOG_MODULES, '-', '*']);

/**
 * GET /system/log/stream (docs/logger.md, Log viewer). `levels`: `Auth:trace,DB:debug` or `*:info`; `after`: the last record
 * number the client has; `since`: the server start it saw.
 */
export const LogStreamQuerySchema = z
    .object({
        levels: z
            .string()
            .max(1000)
            .transform((text, ctx) => {
                const levels: Record<string, LogLevelName> = {};
                for (const pair of text.split(',')) {
                    const [key, level] = pair.split(':');
                    if (!LOG_STREAM_KEYS.has(key) || !(LOG_LEVEL_NAMES as readonly string[]).includes(level)) {
                        ctx.addIssue({ code: 'custom', message: 'api.log.streamLevels', params: { pair } });
                        return z.NEVER;
                    }
                    levels[key] = level as LogLevelName;
                }
                return levels;
            }),
        after: z.coerce.number().int().min(0).optional(),
        since: z.string().max(40).optional()
    })
    .strict();
export type LogStreamQuery = z.infer<typeof LogStreamQuerySchema>;

/** One log record, for the log viewer. */
export interface LogRecord {
    time: Date;
    /** The level's name; a level number between names takes the name below it. */
    level: LogLevelName;
    /** The record's module (see LOG_MODULES); null when it has none. */
    module: string | null;
    msg: string;
    /** Every other field: bindings, call fields, err/error, `truncated` on a record cut in the buffer. */
    fields: Record<string, unknown>;
}

/** GET /system/log. */
export interface LogView {
    /** False: the server keeps no records for the viewer (`log.bufferSize` is 0). */
    enabled: boolean;
    /** The server's `log.level`: records below it were never written. */
    level: LogLevelName;
    /** Newest first. */
    records: LogRecord[];
    /** Older records may be in the log files: ask with `before` (and `skip`). */
    more: boolean;
}

/** The first message of a live stream. */
export interface LogStreamStart {
    /** When the server started: a new one means record numbers started again. */
    startedAt: string;
    /** The server's `log.level`: records below it are live only, never on disk. */
    level: LogLevelName;
    /** False: no buffer (`log.bufferSize` 0), so nothing is replayed. */
    enabled: boolean;
    /** There's a log file: Load older can read further back. */
    more: boolean;
}
