import type { ModuleLogger, ModuleStore } from '@jarvis/module';

/** A logger that writes nothing. */
export function quietLogger(): ModuleLogger {
    const logger: ModuleLogger = { trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => logger };
    return logger;
}

/** A module store in memory, as the host's: copies in and out, and how many writes it had. */
export function memoryStore(): ModuleStore & { writes: number } {
    const values = new Map<string, unknown>();
    const store = {
        writes: 0,
        get: async (key: string) => structuredClone(values.get(key)),
        set: async (key: string, value: unknown) => {
            if (JSON.stringify(values.get(key)) === JSON.stringify(value)) return;
            store.writes++;
            values.set(key, structuredClone(value));
        }
    };
    return store;
}
