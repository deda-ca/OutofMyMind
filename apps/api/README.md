# @jarvis/api

The TypeScript client for the Jarvis REST API.

```ts
import ApiClient from '@jarvis/api';

const api = new ApiClient({ baseUrl: 'https://localhost:6080/api/v1' });

const health = await api.health();
const info = await api.system.info();
```

Requests and responses are plain JSON. A failed response is thrown as `ApiError` with the server's `statusCode` and `key`; a call that never reached the server is status 0 with the key `api.error.network`.

## Adding a call

Add its types to `src/types.ts`, then a method to `ApiClient` in `src/api.ts` (grouped by area, like `system`) that calls `this.fetch`. Export new types from `index.ts`.
