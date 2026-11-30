# API Client

`@jarvis/api` (`apps/api`): the typed TypeScript client for the REST API. It has no UI and no Vue; it works in the browser and in Node.

```typescript
import ApiClient from '@jarvis/api';

const api = new ApiClient({ baseUrl: 'https://localhost:6080/api/v1' });
const health = await api.health();
const info = await api.system.info();
```

The web client creates one instance (`apps/client/src/api/index.ts`) with `baseUrl: '/api/v1'`; in development Vite proxies `/api` to the server.

## Files

| File             | Role                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------- |
| `src/api.ts`     | The `ApiClient` class: one method per route, grouped by domain, over a shared `fetch`. |
| `src/types.ts`   | The wire types (plain interfaces), `ApiError`, `ApiMethod`, `FetchOptions`.            |
| `index.ts`       | The public exports. A type the client needs must be exported here.                     |
| `tests/`         | Tests that stub `fetch`.                                                               |

## Rules

- **One method per route**, named for what it does, grouped under the domain: `api.skill.list()`, `api.skill.update(id, input)`. A single-route domain can be top-level (`api.health()`).
- **Types are written by hand** as plain interfaces matching what the server sends: ids are numbers, dates are ISO strings, nothing is a `Date`. There is no zod here; the server validates, and the client trusts the server's shape. Keep them in step with the server's schemas.
- **Methods return the parsed JSON and let errors through.** A failed response is thrown as `ApiError` with the server's `statusCode`, `key`, `params`, `issues`, `data` and `id`. A call that never arrived is status `0`, key `api.error.network`. Callers decide what to show: `errorMessage(error)` in the web client.
- **`fetch<T>(method, path, body?, { query, binary })`** is the one place that talks HTTP. Paths are relative to `baseUrl` and start with `/`. A body is sent as JSON; `query` values are URL-encoded; `binary: true` resolves an `ArrayBuffer` for a file.
- **Browser cookies** travel with `credentials: 'include'`.

## Adding a call

1. Add the types to `src/types.ts`.
2. Add the method to `ApiClient`.
3. Export new types from `index.ts`.
4. Add a test in `tests/api.test.ts`: the URL, method and body it sends.

The full walk-through is [Adding a module](adding-a-module.md#6-api-client).

## When sign-in exists

JustWash's client holds the signed-in profile, emits `auth.authenticated` and `auth.loggedOut` events, and fetches short-lived access tokens per tenant, refreshed a minute before they expire and shared between concurrent calls. Add that to `ApiClient` (as a `bearerToken` option on `fetch`, and an `auth` group) when auth is built, rather than in each screen.
