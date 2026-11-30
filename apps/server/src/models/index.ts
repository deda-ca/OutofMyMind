import type { LogModule } from '@jarvis/shared';
import type { Config } from '../config.ts';
import type { Logger } from '../utility/index.ts';
import { SystemModel } from './system.ts';

export * from './system.ts';

/** Every model. Add each new one here and in `createModels`. */
export interface Model {
    system: SystemModel;
}

/** Creates every model. Call `start()` on each when the server starts. */
export function createModels(config: Config, rootLogger: Logger, version: string): Model {
    // Each model logs with its module name (see LOG_MODULES), so the log can be filtered on it.
    const log = (module: LogModule) => rootLogger.child({ module });
    return {
        system: new SystemModel({ logger: log('System'), config, version })
    };
}
