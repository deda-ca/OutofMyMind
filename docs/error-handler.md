# Error Handling Specification

How the server reports errors: what the client receives and what gets logged.

- **Source:** `apps/server/src/utility/error.ts`
- **Tests:** `apps/server/tests/health.test.ts` (the basics)

## Two kinds of errors

| Kind             | Cause                                                       | Client receives                          | Logged                                        |
| ---------------- | ----------------------------------------------------------- | ---------------------------------------- | --------------------------------------------- |
| **API error**    | The request: invalid input, not allowed, not found, conflict | Its status code and i18n key (4xx)       | No                                            |
| **Server error** | Anything else: a bug, a failed dependency                    | `500` `api.error.unknown` with an **ID** | `error`, with the request, user, error and ID |

- An `AppError` is one of ours, created on purpose. Anything that isn't one is a server error.
- The client never receives a message, stack trace or cause. The ID links a user's report to the log entry.

## `AppError`

```typescript
throw new AppError(StatusCode.NotFound, 'api.skill.notFound');
throw new AppError(StatusCode.Conflict, 'api.skill.nameTaken', { params: { name } });
```

`new AppError(statusCode, key, { params?, issues?, data?, cause? })`

- `key`: i18n key `api.<domain>.<leaf>`, never English text.
- `params`: values for the translated message. `data`: extra data for the client.
- `cause`: the underlying error; logged, never sent.
- `id`: set automatically on 5xx (a UUID).
- `toClientResponse()`: the response body. Send it, never the AppError itself: `response.json(appError.toClientResponse())`.

| `StatusCode`         | Code | Use                                 |
| -------------------- | ---- | ----------------------------------- |
| `BadRequest`         | 400  | Validation failed, malformed request |
| `Unauthorized`       | 401  | Not signed in                       |
| `Forbidden`          | 403  | Signed in, but not allowed          |
| `NotFound`           | 404  | Missing                             |
| `Conflict`           | 409  | Duplicate or protected record       |
| `PayloadTooLarge`    | 413  | Request body too large              |
| `TooManyRequests`    | 429  | Rate limited (`api.error.tooManyRequests`) |
| `ServerError`        | 500  | Unexpected server error             |
| `ServiceUnavailable` | 503  | A dependency (e.g. a device) is down |

## Converting errors: `toAppError()`

| Error                                                                 | Status | Key                         |
| --------------------------------------------------------------------- | ------ | --------------------------- |
| `AppError`                                                            | its own | its own                    |
| Zod error (any flavor)                                                | 400    | `api.error.validation`      |
| `express.json()` body too large                                       | 413    | `api.error.payloadTooLarge` |
| Other `express.json()` client error (malformed JSON, bad charset, …) | 400    | `api.error.badRequest`      |
| `SyntaxError`                                                         | 400    | `api.error.badRequest`      |
| Anything else                                                         | 500    | `api.error.unknown`         |

Every converted error keeps the original as `cause`.

## Response format

Only `statusCode`, `key`, `id`, `params`, `issues` and `data`, omitted when empty:

```json
{ "statusCode": 404, "key": "api.skill.notFound" }
{ "statusCode": 500, "key": "api.error.unknown", "id": "3f0c9a3e-2b4d-4c1e-9f6a-0d8e7b5c4a21" }
```

`params`, `issues` and `data` are cleaned before sending: Errors, `stack` keys and stack-trace strings are dropped, BigInts become strings, circular references become `"[Circular]"`.

## Validation (zod)

- Handlers parse with zod (`Schema.parse(request.body)`); a failure becomes `400` `api.error.validation` with zod's issues (`z.core.$ZodIssue`).
- Issues are language independent: the client translates each by its `code` and fields; `message` is an English fallback.
- The submitted value is never included (zod omits `input` by default).
- Custom checks pass an i18n key as the message and values as `params`:

```typescript
z.string().refine((name) => name.length <= 100, { message: 'api.skill.nameTooLong', params: { max: 100 } });
```

```json
{ "statusCode": 400, "key": "api.error.validation", "issues": [{ "code": "too_small", "origin": "string", "minimum": 1, "inclusive": true, "path": ["name"], "message": "Too small: …" }] }
```

## Express error handler: `expressErrorHandler(logger)`

Registered last, after the routes and the client: `this.express.use(expressErrorHandler(this.logger.child({ module: 'Routes' })))` in `server.ts`.

- Converts with `toAppError()` and sends `toClientResponse()` with the status code.
- **Server errors:** logged at `error` with `id`, `statusCode`, `key`, `method`, `url`, `userId` (from `request.ctx`, set by `authenticate`), `ip` and the original error (with its stack trace) as `err`.
- **Client errors:** not logged.
- **Response already started:** logged (`error`, or `warn` for a client error), then the connection is closed.
- **Sending fails:** the connection is closed. Not logged, so a client can't flood the log.

## Process error handler: `processErrorHandler(logger)`

Registered in the `Server` constructor right after the logger is created (replacing the listeners of an earlier server); removed in `Server.destroy()`.

| Event                | Logged at | Then                                            |
| -------------------- | --------- | ----------------------------------------------- |
| `unhandledRejection` | `error`   | The process keeps running                       |
| `uncaughtException`  | `fatal`   | The logger is flushed, then the process exits 1 |

Each is logged with its own ID. After an uncaught exception Node can't safely continue; the process manager restarts it.

## Shared i18n keys

In the client's catalog, `apps/client/src/i18n/en.ts`. Jarvis is English only: there are no other locales.

| Key                         | Meaning                                      |
| --------------------------- | -------------------------------------------- |
| `api.error.validation`      | The request failed validation (see `issues`) |
| `api.error.badRequest`      | The request was malformed                    |
| `api.error.payloadTooLarge` | The request body was too large               |
| `api.error.unknown`         | Unexpected server error (show the `id`)      |

## Rules

- Throw `AppError` for every expected failure.
- Use i18n keys, never English text, for `key` and custom zod messages.
- Never put secrets in `params` or `data`; they're sent to the client.
- Pass the underlying error as `cause` when wrapping one.
- Don't catch errors just to log them; let them reach the handlers.

## Known limitations

- Any `SyntaxError` is a 400, including one thrown by our own code (e.g. `JSON.parse` of bad stored data); it isn't logged.
- Stack traces in strings are detected by V8's `\n    at ` lines only.

## On the client

The `ApiClient` throws every failed call as `ApiError` (`@jarvis/api`) with the response's `statusCode`, `key`, `params`, `issues`, `data` and `id`; a call that never arrived is status `0`, key `api.error.network`. `errorMessage(error)` (`apps/client/src/api/errors.ts`) turns one into a sentence in the active language, filling `{name}`-style placeholders from `params`. Show the `id` of a `500` so a report can be matched to the log.
