# API Client

`@jarvis/api` (`apps/api`): the typed TypeScript client for the REST API. It has no UI and no Vue; it works in the browser and in Node.

```typescript
import ApiClient from '@jarvis/api';

const api = new ApiClient({ baseUrl: 'https://localhost:6080/api/v1' });
const health = await api.health();
const info = await api.system.info();
```

Most calls need the signed-in user's access token. The client gets and renews it itself (see [Authentication](auth.md)); a call that must not send one (`health`, the sign-in routes) passes `{ bearerToken: false }`.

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

## Sessions and tokens

- **`api.auth`**: `signIn(email, password, rememberMe?)`, `signOut()`, `getProfile()`, `refresh()`, `changePassword({ currentPassword, newPassword })`.
- **The token** is kept in memory, renewed a minute before it expires, and shared between calls made together: they trigger one refresh, not many. `getAccessToken()` is the one place that does it.
- **A refused token** (`401`) is dropped and the call retried once with a new one. If the session itself is gone (the server restarted, or it expired), the refresh fails with `401`, the client forgets the user and emits **`auth.loggedOut`**.
- **Events:** `api.on(Events.authenticated, (profile) => …)` and `api.on(Events.loggedOut, () => …)`. The web client listens to keep `user` current and to go to the sign-in page.
- **`api.userProfile`** is the profile from the last sign-in or `getProfile`.
- The session is a cookie the browser handles. There is no cookie handling for Node: a script using this client from Node would need to carry the cookie itself.
