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

/** The signed-in user, as `POST /auth/sign-in` and `GET /auth/profile` return it. */
export interface UserProfile {
    _id: Id;
    email: string;
    firstName: string;
    lastName: string;
}

/** Body of `PUT /auth/password`. */
export interface PasswordChange {
    currentPassword: string;
    newPassword: string;
}

/** An access token and when it expires (ms since 1970), read from the token itself. */
export interface AccessToken {
    jwt: string;
    exp: number;
}

/** The events the client emits. */
export type AuthEvents = {
    /** Signed in, or the profile was read. */
    'auth.authenticated': (profile: UserProfile) => void;
    /** Signed out, or the server no longer knows the session (it restarted, or the session expired). */
    'auth.loggedOut': () => void;
};

/** `GET /health`. */
export interface Health {
    status: 'ok';
    /** The server package's version. */
    version: string;
    /** The repository's release version. */
    repoVersion: string | null;
    /** The deployed commit (`<commit>-dirty` with uncommitted changes), null from a checkout. */
    commit: string | null;
    /** When the deploy was built (ISO), null from a checkout. */
    builtAt: string | null;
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
    /** When false, the call does not send an access token (the health check and the sign-in routes). Defaults to true. */
    bearerToken?: boolean;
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
