import type { PluginLogger } from '@jarvis/plugin';

/** A logger that writes nothing. */
export function quietLogger(): PluginLogger {
    const logger: PluginLogger = { trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => logger };
    return logger;
}
