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

/** One of Jarvis's processes, or a group of them, by resident memory (Linux). */
const MemoryUsageProcessSchema = z.object({
    /** An engine (its whole process group), or Jarvis's other children by command name (MCP servers, scripts, a browser). */
    kind: z.enum(['engine', 'other']),
    /** The engine's id; null for the others. */
    id: z.string().nullable(),
    name: z.string(),
    /** How many processes it is. */
    count: z.number().int().positive(),
    /** VmRSS, summed: pages shared between them are counted in each. */
    rssBytes: z.number().int().nonnegative(),
    /** The part of it that is files mapped in (RssFile): a model loaded with mmap. */
    fileBytes: z.number().int().nonnegative()
});

/** One collection's share of the database in memory. */
const MemoryUsageCollectionSchema = z.object({
    name: z.string(),
    load: z.enum(['start', 'demand']),
    records: z.number().int().nonnegative(),
    /** Held decoded in memory (a collection loaded at start); 0 for one read when asked for. */
    held: z.number().int().nonnegative(),
    /** Those held records' size in the file, exactly; decoded they take about 2–3 times that. */
    heldBodyBytes: z.number().int().nonnegative()
});

/** A sample of the memory over time, held in the server's memory only. */
export const MemoryUsageSampleSchema = z.object({
    at: z.iso.datetime(),
    /** The machine's memory in use (total less available). */
    machineUsedBytes: z.number().int().nonnegative(),
    /** Jarvis's server and its processes (resident). */
    jarvisBytes: z.number().int().nonnegative()
});

export type MemoryUsageSample = z.infer<typeof MemoryUsageSampleSchema>;

/** What `GET /system/maintenance/memory` returns: the machine's memory, Jarvis's share, and the database's estimate. */
export const MemoryUsageViewSchema = z.object({
    machine: z.object({
        totalBytes: z.number().int().nonnegative(),
        availableBytes: z.number().int().nonnegative(),
        /** Total less available. */
        usedBytes: z.number().int().nonnegative(),
        /** True: the kernel's `MemAvailable` (Linux); false: only the free memory, which counts the page cache as used. */
        availableExact: z.boolean(),
        swap: z.object({ totalBytes: z.number().int().nonnegative(), usedBytes: z.number().int().nonnegative() }).nullable()
    }),
    /** The server's own process (`process.memoryUsage()`). */
    server: z.object({
        pid: z.number().int(),
        rssBytes: z.number().int().nonnegative(),
        heapUsedBytes: z.number().int().nonnegative(),
        heapTotalBytes: z.number().int().nonnegative(),
        externalBytes: z.number().int().nonnegative(),
        arrayBuffersBytes: z.number().int().nonnegative()
    }),
    /** The engines and the other processes Jarvis started; null where the host has no `/proc` (not Linux). */
    processes: z.array(MemoryUsageProcessSchema).nullable(),
    /** The server and its processes, resident: the sum of their RSS. */
    jarvisBytes: z.number().int().nonnegative(),
    /** The Ledger DB's share of the server's heap (docs/ledger-db.md, In memory). */
    database: z.object({
        fileBytes: z.number().int().nonnegative(),
        records: z.number().int().nonnegative(),
        versions: z.number().int().nonnegative(),
        changes: z.number().int().nonnegative(),
        changeBodies: z.number().int().nonnegative(),
        /** An estimate: the index's entries times a per-entry figure measured once. */
        indexBytes: z.number().int().nonnegative(),
        collections: z.array(MemoryUsageCollectionSchema)
    }),
    /** Samples, oldest first, one every `sampleSeconds`, for as long as the server has run (up to an hour). */
    history: z.array(MemoryUsageSampleSchema),
    sampleSeconds: z.number().int().positive()
});

export type MemoryUsageView = z.infer<typeof MemoryUsageViewSchema>;
