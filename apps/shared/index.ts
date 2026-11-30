/** The response of `GET /api/health`. */
export interface HealthResponse {
    status: 'ok';
    version: string;
}

/** The port the API server listens on. */
export const DEFAULT_SERVER_PORT = 6080;

/**
 * The `module` every server log record carries, set once per class with `logger.child({ module })`. Add a name here
 * for each new class that logs.
 */
export const LOG_MODULES = ['Server', 'Routes', 'System', 'Auth', 'DB'] as const;

/** One of `LOG_MODULES`. */
export type LogModule = (typeof LOG_MODULES)[number];
