import type { Config } from '../config.ts';
import type { Logger } from '../utility/index.ts';
import type { SystemInfo } from '../types/index.ts';

/** What the system model receives. */
export interface SystemContext {
    logger: Logger;
    config: Config;
    version: string;
}

/** The server's own facts: its name, version, environment and uptime. */
export class SystemModel {
    private readonly logger: Logger;
    private readonly config: Config;
    private readonly version: string;
    private startedAt = new Date();

    constructor(ctx: SystemContext) {
        this.logger = ctx.logger;
        this.config = ctx.config;
        this.version = ctx.version;
    }

    /** Called once the server is ready to take requests. */
    public start(): void {
        this.startedAt = new Date();
        this.logger.debug('System model started.');
    }

    /** Called when the server stops. */
    public stop(): void {}

    /** The server's info. */
    public info(): SystemInfo {
        return {
            name: 'jarvis',
            version: this.version,
            env: this.config.env,
            startedAt: this.startedAt.toISOString(),
            uptimeSeconds: Math.floor((Date.now() - this.startedAt.getTime()) / 1000)
        };
    }
}
