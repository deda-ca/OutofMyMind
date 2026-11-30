# Logger

A dependency-free logger with a pino-compatible API. It writes readable lines to the console and JSON lines to a rotating file, in parallel.

- **Source:** `apps/server/src/utility/logger.ts`

## Usage

```typescript
import { createLogger } from './utility/index.ts';

const logger = createLogger({ level: 'info', file: './.data/logs/app.log' });
logger.info('Server started');
logger.info({ port: 6080 }, 'Listening');
logger.error(error, 'Unable to start');

const log = logger.child({ module: 'Skill' });
await logger.$shutdown(); // flush and close the file
```

`Server` creates the root logger from `config.log` (`createLogger({ ...config.log })`) and hands each class a **child**.

## Modules

Every class that logs makes a child with its `module` name, so records can be filtered by where they came from:

```typescript
const log = (module: LogModule) => rootLogger.child({ module });
new SkillModel({ logger: log('Skill') });
```

The names are `LOG_MODULES` in `apps/shared/index.ts`. A new class that logs adds its name there; `LogModule` is a union of them, so a misspelled name fails to compile. A record without a module is a call that was missed.

## Options

`createLogger(options)`, all optional. The config's `log` section has the same names (see [Configuration](config.md)).

| Option       | Default   | Description                                                              |
| ------------ | --------- | ------------------------------------------------------------------------ |
| `level`      | `'debug'` | Minimum level written.                                                   |
| `base`       | `{}`      | Fields added to every record.                                            |
| `console`    | `true`    | Write to stdout/stderr.                                                  |
| `file`       | none      | Log file path; no file output when omitted.                              |
| `fileSize`   | `'10m'`   | Size that triggers a rotation (`500k`, `10m`, `1g`).                     |
| `frequency`  | `'daily'` | `'daily'` or `'hourly'`.                                                 |
| `fileLimit`  | `14`      | Files kept.                                                              |
| `bufferSize` | `5000`    | Latest records kept in memory for `recent()`; `0` turns it off.          |
| `redact`     | none      | Field names written as `"***"` at any depth, everywhere. Use it for tokens and secrets. |

## Levels

| Level   | Value | Console |
| ------- | ----- | ------- |
| `trace` | 10    | stdout  |
| `debug` | 20    | stdout  |
| `info`  | 30    | stdout  |
| `warn`  | 40    | stdout  |
| `error` | 50    | stderr  |
| `fatal` | 60    | stderr  |

A call below the logger's level is dropped before its arguments are built (`logger.isEnabled(level)` tells whether one would be). Use `debug` for detail, `info` for things worth knowing in production, `warn` for the recoverable, `error` for a failed request or job, `fatal` when the process can't go on.

## Call signatures

| Call                          | Message            | Fields |
| ----------------------------- | ------------------ | ------ |
| `info('text')`                | `text`             | none   |
| `info({ a: 1 })`              | empty              | `a`    |
| `info({ a: 1 }, 'text')`      | `text`             | `a`    |
| `info('text', 'more', 42)`    | `text more 42`     | none   |
| `error(err)`                  | `err.message`      | `err`  |
| `error({ err, id }, 'text')`  | `text`             | `err`, `id` |

Put the error in a field named **`err`**: it is serialized with its type, message, stack and `cause`. Never string-concatenate fields into the message; pass them as an object so they stay searchable.

## Record format

- **File:** one JSON object per line: `{"level":30,"time":"…","module":"Routes","port":6080,"msg":"Listening"}`.
- **Console:** `[<ISO time>] INFO  [Module] message {extra fields}`; colored on a terminal (not when `NO_COLOR` is set).

Serialization never throws: BigInt becomes a string, a circular reference `"[Circular]"`, and an Error `{ type, message, stack, …simple fields, cause }` (object-valued fields such as `response` are dropped, keeping payloads and credentials out of the log).

## Files

- Names: `<base>-<yyyy-mm-dd>[-<n>].log` (daily) or `…-<HH>` (hourly). A size rotation adds `-<n>`.
- Rotation by time at the first record of a new period; by size when a write reaches `fileSize`.
- On start-up, existing files of the current frequency count toward `fileLimit`; the newest `fileLimit` are kept, the rest deleted (on start, after a rotation, and on shutdown). Other files are never touched.
- Children write through the root: one stream, one rotation state.

## API

- `trace | debug | info | warn | error | fatal(msg?, ...args)`
- `child(bindings)`: a logger whose records include `bindings`.
- `isEnabled(level)`, `level`
- `recent()`: the in-memory buffer, newest first. `readOlder(…)`: records from the files, newest first. `ready()`: the buffer is refilled from the files.
- `subscribe(stream)`, `streams`, `endStreams()`: live record streams (built for a future log viewer). `Server.destroy()` calls `endStreams()` so an open stream can't hold the HTTP server open.
- `$shutdown()`: waits for pending writes and closes the file. **Await it before exiting**, or the last records are lost. `main.ts` does.

## Rules

- Never log secrets, passwords, tokens or whole request bodies. Use `redact` for a field that must be logged elsewhere.
- Don't log in a loop on a hot path without a level guard.
- Don't catch an error only to log it: let it reach the [error handlers](error-handler.md), which log server errors with the request.
