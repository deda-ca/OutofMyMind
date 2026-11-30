export const ApiMethod = {
    GET: 'GET',
    POST: 'POST',
    PUT: 'PUT',
    PATCH: 'PATCH',
    DELETE: 'DELETE'
} as const;

export type ApiMethod = (typeof ApiMethod)[keyof typeof ApiMethod];

export interface ApiConfig {
    /** The API origin and prefix, for example `https://localhost:6080/api/v1`. No trailing slash. */
    baseUrl: string;
}

/** A row id. The server sends it as a JSON number. */
export type Id = number;

export interface SuccessResponse {
    success: true;
}

/** `GET /health`. */
export interface Health {
    status: 'ok';
    /** The server package's version. */
    version: string;
}

/** `GET /system/info`. Dates are ISO strings. */
export interface SystemInfo {
    name: string;
    version: string;
    env: 'development' | 'production' | 'test';
    /** When the server started. */
    startedAt: string;
    /** Whole seconds the server has been up. */
    uptimeSeconds: number;
}

/** The body of an error response, as the server sends it. */
export interface ApiErrorBody {
    statusCode: number;
    key: string;
    id?: string;
    params?: unknown;
    issues?: unknown;
    data?: unknown;
}

/** Options for `ApiClient.fetch`. */
export interface FetchOptions {
    query?: Record<string, string | number | boolean>;
    /** The answer is a file: resolved as an ArrayBuffer instead of JSON. */
    binary?: boolean;
}

/**
 * A failed call: the server's `statusCode` and i18n `key` (`api.<domain>.<leaf>`). A call that never reached the server
 * is status 0 with the key `api.error.network`.
 */
export class ApiError extends Error {
    readonly statusCode: number;
    readonly key: string;
    readonly params?: unknown;
    readonly issues?: unknown;
    readonly data?: unknown;
    readonly id?: string;

    constructor(statusCode: number, key: string, body: Partial<ApiErrorBody> = {}) {
        super(key);
        this.statusCode = statusCode;
        this.key = key;
        this.params = body.params;
        this.issues = body.issues;
        this.data = body.data;
        this.id = body.id;
    }
}
