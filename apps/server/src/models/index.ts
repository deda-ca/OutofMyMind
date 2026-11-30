import type { LogModule } from '@jarvis/shared';
import type { Config } from '../config.ts';
import type { Logger } from '../utility/index.ts';
import type { JsonDB } from '../db/index.ts';
import { SystemModel } from './system.ts';
import { AuthModel } from './auth.ts';

export * from './system.ts';
export * from './auth.ts';

/** Every model. Add each new one here and in `createModels`. */
export interface Model {
    system: SystemModel;
    /** Sign-in, sessions and the signing key (docs/auth.md). */
    auth: AuthModel;
}

/** Creates every model. Call `start()` on each when the server starts. */
export function createModels(config: Config, rootLogger: Logger, db: JsonDB, version: string): Model {
    // Each model logs with its module name (see LOG_MODULES), so the log can be filtered on it.
    const log = (module: LogModule) => rootLogger.child({ module });
    return {
        system: new SystemModel({ logger: log('System'), config, version }),
        auth: new AuthModel({ config: config.auth, logger: log('Auth'), db })
    };
}
