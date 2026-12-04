import type { ModuleLogger } from '@jarvis/module';

/** A logger that writes nothing. */
export function quietLogger(): ModuleLogger {
    const logger: ModuleLogger = { trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => logger };
    return logger;
}
