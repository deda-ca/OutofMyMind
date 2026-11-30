import ApiClient from '@jarvis/api';

/** One client for the app. In development Vite proxies `/api` to the server. */
export const api = new ApiClient({ baseUrl: '/api/v1' });
