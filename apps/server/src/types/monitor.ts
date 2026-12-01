import z from 'zod';

/** One graphics card. A figure the card or its driver doesn't report is null. */
export const GpuSchema = z.object({
    /** Unique across vendors: `nvidia:0`, `amd:1`. */
    id: z.string(),
    vendor: z.enum(['nvidia', 'amd']),
    /** The card's number within its vendor (nvidia-smi's index, or the amdgpu cards in order). */
    index: z.number().int().nonnegative(),
    name: z.string(),
    memoryUsedMb: z.number().nonnegative(),
    memoryTotalMb: z.number().nonnegative(),
    temperatureC: z.number().nullable(),
    utilizationPct: z.number().nullable(),
    powerDrawW: z.number().nullable(),
    pcieGen: z.number().int().nullable(),
    pcieWidth: z.number().int().nullable()
});

export type Gpu = z.infer<typeof GpuSchema>;

/** The machine's CPU, memory and disk. */
export const SystemStatsSchema = z.object({
    cpu: z.object({
        /** The average of the cores, 0 to 100. */
        overallPercent: z.number(),
        coreCount: z.number().int().nonnegative(),
        /** Cores above 5%. */
        activeCores: z.number().int().nonnegative(),
        perCore: z.array(z.number())
    }),
    ram: z.object({ usedBytes: z.number().nonnegative(), totalBytes: z.number().nonnegative() }),
    /** The disk the data folder is on. The throughput is null until two samples exist, and off Linux. */
    disk: z.object({
        usedBytes: z.number().nonnegative(),
        totalBytes: z.number().nonnegative(),
        readMBs: z.number().nullable(),
        writeMBs: z.number().nullable()
    })
});

export type SystemStats = z.infer<typeof SystemStatsSchema>;

/** What `GET /system/monitor` returns: the machine now, and each graphics card (none when no driver reports one). */
export const MonitorViewSchema = z.object({
    system: SystemStatsSchema,
    gpus: z.array(GpuSchema)
});

export type MonitorView = z.infer<typeof MonitorViewSchema>;
