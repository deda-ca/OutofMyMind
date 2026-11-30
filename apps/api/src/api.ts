import { ApiError, type AccessToken, type AuthEvents, type PasswordChange, type SuccessResponse, type UserProfile, type ApiConfig, type ApiErrorBody, type ApiMethod, type FetchOptions, type Health, type SystemInfo } from './types.ts';

/** How long before an access token expires to get a new one. */
const REFRESH_BUFFER_MS = 60_000;

export const Events = {
    authenticated: 'auth.authenticated',
    loggedOut: 'auth.loggedOut'
} as const satisfies Record<string, keyof AuthEvents>;

/** Reads `exp` (seconds) from a JWT payload, as ms. The signature is not checked; the server does that. */
function tokenExpiry(jwt: string): number | null {
    const part = jwt.split('.')[1];
    if (part == null || part === '') return null;
    try {
        const payload = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown };
        return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
    } catch {
        return null;
    }
}

function queryString(query?: Record<string, string | number | boolean>): string {
    if (query == null) return '';
    const parts = Object.entries(query)
        .filter((entry) => entry[1] != null)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/**
 * The Jarvis REST client. The session is a cookie the server sets (the browser handles it: `credentials: 'include'`).
 * Every other call sends a short-lived access token, which the client gets from the session and renews a minute before
 * it expires. There is one user, so one token.
 */
export default class ApiClient {
    readonly config: ApiConfig;

    /** The profile from the last sign-in or `auth.getProfile`. */
    userProfile: UserProfile | null = null;

    private token: AccessToken | null = null;
    private refreshing: Promise<string> | null = null;
    private readonly authenticated = new Set<(profile: UserProfile) => void>();
    private readonly loggedOut = new Set<() => void>();

    constructor(config: ApiConfig) {
        this.config = { baseUrl: config.baseUrl.replace(/\/$/, '') };
    }

    on(name: 'auth.authenticated', listener: (profile: UserProfile) => void): void;
    on(name: 'auth.loggedOut', listener: () => void): void;
    on(name: keyof AuthEvents, listener: ((profile: UserProfile) => void) | (() => void)): void {
        if (name === 'auth.authenticated') this.authenticated.add(listener as (profile: UserProfile) => void);
        else this.loggedOut.add(listener as () => void);
    }

    private emit(name: 'auth.authenticated', profile: UserProfile): void;
    private emit(name: 'auth.loggedOut'): void;
    private emit(name: keyof AuthEvents, profile?: UserProfile): void {
        if (name === 'auth.authenticated' && profile != null) for (const listener of this.authenticated) listener(profile);
        else if (name === 'auth.loggedOut') for (const listener of this.loggedOut) listener();
    }

    /** Forgets the profile and the token, and tells the listeners. */
    private endSession(): void {
        this.userProfile = null;
        this.token = null;
        this.refreshing = null;
        this.emit('auth.loggedOut');
    }

    /**
     * A valid access token. Gets one from the session cookie when there is none, or it is within
     * {@link REFRESH_BUFFER_MS} of expiring. Calls made together share one request. When the server no longer knows the
     * session (401), the session has ended: `auth.loggedOut` is emitted and the call fails.
     */
    async getAccessToken(): Promise<string> {
        if (this.token != null && Date.now() <= this.token.exp - REFRESH_BUFFER_MS) return this.token.jwt;
        this.refreshing ??= this.auth
            .refresh()
            .then(({ jwt }) => {
                const exp = tokenExpiry(jwt);
                if (exp == null) throw new ApiError(0, 'api.auth.invalidToken');
                this.token = { jwt, exp };
                return jwt;
            })
            .catch((error: unknown) => {
                if (error instanceof ApiError && error.statusCode === 401) this.endSession();
                throw error;
            })
            .finally(() => {
                this.refreshing = null;
            });
        return this.refreshing;
    }

    /** The server's status and version. Public. */
    health(): Promise<Health> {
        return this.fetch<Health>('GET', '/health', undefined, { bearerToken: false });
    }

    auth = {
        /** Signs in. Sets the session cookie and returns the profile. */
        signIn: async (email: string, password: string, rememberMe = false): Promise<UserProfile> => {
            const result = await this.fetch<{ success: true; profile: UserProfile }>('POST', '/auth/sign-in', { email, password, rememberMe }, { bearerToken: false });
            this.userProfile = result.profile;
            this.emit('auth.authenticated', result.profile);
            return result.profile;
        },

        /** Ends the session, clears the cookie, and drops the token. */
        signOut: async (): Promise<SuccessResponse> => {
            try {
                return await this.fetch<SuccessResponse>('DELETE', '/auth/sign-out', undefined, { bearerToken: false });
            } finally {
                this.endSession();
            }
        },

        /** The signed-in user, from the session cookie. Fails with 401 when not signed in. */
        getProfile: async (): Promise<UserProfile> => {
            this.userProfile = await this.fetch<UserProfile>('GET', '/auth/profile', undefined, { bearerToken: false });
            this.emit('auth.authenticated', this.userProfile);
            return this.userProfile;
        },

        /** An access token for the session. Use `getAccessToken`, which keeps one. */
        refresh: (): Promise<{ success: true; jwt: string }> => {
            return this.fetch<{ success: true; jwt: string }>('GET', '/auth/refresh', undefined, { bearerToken: false });
        },

        /** Sets a new password. The other devices are signed out; this one stays. */
        changePassword: (change: PasswordChange): Promise<SuccessResponse> => {
            return this.fetch<SuccessResponse>('PUT', '/auth/password', change);
        }
    };

    system = {
        /** The server's name, version, environment and uptime. */
        info: (): Promise<SystemInfo> => this.fetch<SystemInfo>('GET', '/system/info')
    };

    /**
     * Calls the API. Resolves with the JSON answer (or an ArrayBuffer with `options.binary`); a failed response is
     * thrown as an {@link ApiError} with the server's status and key.
     */
    async fetch<T>(method: ApiMethod, path: string, body?: object, options: FetchOptions = {}, retried = false): Promise<T> {
        const url = this.config.baseUrl + path + queryString(options.query);
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (body != null) headers['Content-Type'] = 'application/json';
        if (options.bearerToken !== false) headers.Authorization = `Bearer ${await this.getAccessToken()}`;

        let response: Response;
        try {
            response = await fetch(url, { method, credentials: 'include', headers, body: body != null ? JSON.stringify(body) : undefined });
        } catch {
            throw new ApiError(0, 'api.error.network');
        }

        if (response.ok) return (options.binary ? await response.arrayBuffer() : await response.json()) as T;

        // The token was refused (the server restarted, or the session ended): get a new one once. If the session is gone,
        // getting it fails with 401, which ends the session and tells the listeners.
        if (response.status === 401 && options.bearerToken !== false && !retried) {
            this.token = null;
            return this.fetch<T>(method, path, body, options, true);
        }

        const error = (await response.json().catch(() => null)) as Partial<ApiErrorBody> | null;
        const key = error?.key ?? (response.status >= 500 ? 'api.error.network' : 'api.error.unknown');
        throw new ApiError(error?.statusCode ?? response.status, key, error ?? {});
    }
}
