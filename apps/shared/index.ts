/** The response of `GET /api/health`. */
export interface HealthResponse {
    status: 'ok';
    version: string;
}

/** The port the API server listens on. */
export const DEFAULT_SERVER_PORT = 6080;
