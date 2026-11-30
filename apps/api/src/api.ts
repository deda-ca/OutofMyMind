import { ApiError, type ApiConfig, type ApiErrorBody, type ApiMethod, type FetchOptions, type Health, type SystemInfo } from './types.ts';

function queryString(query?: Record<string, string | number | boolean>): string {
    if (query == null) return '';
    const parts = Object.entries(query)
        .filter((entry) => entry[1] != null)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/** The Jarvis REST client. Browser cookies are handled by `credentials: 'include'`. */
export default class ApiClient {
    readonly config: ApiConfig;

    constructor(config: ApiConfig) {
        this.config = { baseUrl: config.baseUrl.replace(/\/$/, '') };
    }

    /** The server's status and version. */
    health(): Promise<Health> {
        return this.fetch<Health>('GET', '/health');
    }

    system = {
        /** The server's name, version, environment and uptime. */
        info: (): Promise<SystemInfo> => this.fetch<SystemInfo>('GET', '/system/info')
    };

    /**
     * Calls the API. Resolves with the JSON answer (or an ArrayBuffer with `options.binary`); a failed response is
     * thrown as an {@link ApiError} with the server's status and key.
     */
    async fetch<T>(method: ApiMethod, path: string, body?: object, options: FetchOptions = {}): Promise<T> {
        const url = this.config.baseUrl + path + queryString(options.query);
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (body != null) headers['Content-Type'] = 'application/json';

        let response: Response;
        try {
            response = await fetch(url, { method, credentials: 'include', headers, body: body != null ? JSON.stringify(body) : undefined });
        } catch {
            throw new ApiError(0, 'api.error.network');
        }

        if (response.ok) return (options.binary ? await response.arrayBuffer() : await response.json()) as T;

        const error = (await response.json().catch(() => null)) as Partial<ApiErrorBody> | null;
        const key = error?.key ?? (response.status >= 500 ? 'api.error.network' : 'api.error.unknown');
        throw new ApiError(error?.statusCode ?? response.status, key, error ?? {});
    }
}
