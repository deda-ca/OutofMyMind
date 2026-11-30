import z from 'zod';

/** What `GET /api/v1/system/info` returns. */
export const SystemInfoSchema = z.object({
    name: z.string(),
    version: z.string(),
    env: z.enum(['development', 'production', 'test']),
    startedAt: z.iso.datetime(),
    uptimeSeconds: z.number().int().nonnegative()
});

export type SystemInfo = z.infer<typeof SystemInfoSchema>;
