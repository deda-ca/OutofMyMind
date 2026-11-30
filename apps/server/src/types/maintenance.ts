import z from 'zod';
import { BackupViewSchema } from './backup.ts';

/** How a restart brings the server back (docs/restart.md). */
const RestartModeSchema = z.enum(['watch', 'exit', 'relaunch']);
/** What runs the server, when it's recognised. */
const RunnerSchema = z.enum(['node --watch', 'pm2', 'LiteSpeed', 'Passenger']).nullable();

/** A folder's size: the bytes counted, and whether the whole folder was counted in time. */
export const SizeSchema = z.object({
    bytes: z.number().int().nonnegative(),
    complete: z.boolean()
});

export type Size = z.infer<typeof SizeSchema>;

/** What `GET /system/maintenance` returns: the backups, the server, and the storage. */
export const MaintenanceViewSchema = z.object({
    backup: BackupViewSchema,
    server: z.object({
        version: z.string(),
        /** The repository's release version, the deployed commit and when it was built (null in a checkout). */
        repoVersion: z.string().nullable(),
        commit: z.string().nullable(),
        builtAt: z.string().nullable(),
        startedAt: z.iso.datetime(),
        uptimeSeconds: z.number().int().nonnegative(),
        node: z.string(),
        /** npm's version, or null when it can't be run. */
        npm: z.string().nullable(),
        env: z.enum(['development', 'production', 'test']),
        domain: z.string(),
        /** The host's first IPv4 address, or null when it has none. */
        address: z.string().nullable(),
        port: z.number().int(),
        logLevel: z.string(),
        /** How "Restart server" brings it back (docs/restart.md), and what runs it (null: nothing recognised). */
        restart: z.object({ mode: RestartModeSchema, runner: RunnerSchema })
    }),
    storage: z.object({
        /** The disk the data folder is on, when the host reports it. */
        disk: z.object({ free: z.number().nonnegative(), total: z.number().nonnegative() }).nullable(),
        /** The data folder, whole, and the parts it holds (inside the total, not added to it). */
        dataDir: SizeSchema,
        database: SizeSchema,
        /** The log folder; null when there's no log file. */
        logs: SizeSchema.nullable(),
        backups: SizeSchema
    })
});

export type MaintenanceView = z.infer<typeof MaintenanceViewSchema>;

/** What `POST /system/maintenance/restart` returns: how the server comes back, and the start time to wait to change. */
export const RestartStartedSchema = z.object({
    mode: RestartModeSchema,
    runner: RunnerSchema,
    /** This server's start time: the restart is done once `/health` reports another. */
    startedAt: z.iso.datetime()
});

export type RestartStarted = z.infer<typeof RestartStartedSchema>;
