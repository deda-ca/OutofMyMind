import z from 'zod';

// The backups (docs/backup.md). Dates here are ISO strings, as they're only read and sent, never computed with.

/** What the last run did. The status file keeps it, so it survives a restart. */
export const BackupLastRunSchema = z.object({
    /** When the run ended (ISO). */
    at: z.iso.datetime(),
    ok: z.boolean(),
    durationMs: z.number().int().nonnegative(),
    /** The zip's file name, when it worked. */
    archive: z.string().optional(),
    /** The file names deleted by the pruning. */
    deleted: z.array(z.string()).optional(),
    /** The zip's bytes. */
    bytes: z.number().int().nonnegative().optional(),
    /** What went wrong, when it didn't. */
    error: z.string().optional()
});

export type BackupLastRun = z.infer<typeof BackupLastRunSchema>;

/** The status file (`<backup dir>/status.json`): the last run, pass or fail, and when the last successful one ended. */
export const BackupStatusFileSchema = z.object({
    lastRun: BackupLastRunSchema.nullable(),
    /** ISO; null before any run worked. The schedule counts from it. */
    lastSuccess: z.iso.datetime().nullable()
});

export type BackupStatusFile = z.infer<typeof BackupStatusFileSchema>;

/** How many copies each tier keeps (see `tiersOf` in utility/backup.ts). */
export const BackupKeepSchema = z.object({
    daily: z.number().int().positive(),
    weekly: z.number().int().positive(),
    monthly: z.number().int().positive()
});

export type BackupKeep = z.infer<typeof BackupKeepSchema>;

/** The zips on disk, as the Maintenance page shows them. */
export const BackupCopiesSchema = z.object({
    count: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    /** The oldest and newest copy's date, `YYYY-MM-DD`; null with none. */
    oldest: z.string().nullable(),
    newest: z.string().nullable(),
    /** How many dates each tier keeps (a date can be in more than one). */
    tiers: z.object({ daily: z.number().int(), weekly: z.number().int(), monthly: z.number().int() })
});

export type BackupCopies = z.infer<typeof BackupCopiesSchema>;

/** The backup state, as the Maintenance page shows it. */
export const BackupViewSchema = z.object({
    enabled: z.boolean(),
    running: z.boolean(),
    /** The next scheduled run, ISO; null when backups are off. */
    nextRun: z.iso.datetime().nullable(),
    lastRun: BackupLastRunSchema.nullable(),
    dir: z.string(),
    keep: BackupKeepSchema,
    copies: BackupCopiesSchema
});

export type BackupView = z.infer<typeof BackupViewSchema>;

/** What `POST /system/maintenance/backup` returns: the zip's name (not its path), the names deleted, its bytes and the time taken. */
export const BackupRunSchema = z.object({
    archive: z.string(),
    deleted: z.array(z.string()),
    bytes: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative()
});

export type BackupRun = z.infer<typeof BackupRunSchema>;
