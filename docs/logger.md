# Logger

A dependency-free logger with a pino-compatible API. It writes readable lines to the console and JSON lines to a rotating file, in parallel.

- **Source:** `apps/server/src/utility/logger.ts`

## Usage

```typescript
import { createLogger } from './utility/index.ts';

const logger = createLogger({ level: 'info', file: './.data/system/logs/app.log' });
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

The names are `LOG_MODULES` in `apps/shared/index.ts`: today `Server`, `Routes`, `System`, `Auth`, `DB`, `Backup`, `Maintenance`. A new class that logs adds its name there; `LogModule` is a union of them, so a misspelled name fails to compile, and write it as `{ module: 'X' satisfies LogModule }` where it isn't typed by `log()`. A record without a module is a call that was missed.

The list is also what the [log viewer](#log-viewer) offers in its Module filter and what its live stream accepts (`/system/log/stream?levels=Skill:trace`), so a module that isn't in it can't be picked or streamed on its own.

## Options

`createLogger(options)`, all optional. The config's `log` section has the same names, except that the config's `output` (`["console", "file"]`) picks `console` and whether `file` is used, and its defaults are the app's: `info`, console and file on, `./logs/logs.log` (see [Configuration](config.md)). The table is the logger's own defaults.

| Option       | Default   | Description                                                                             |
| ------------ | --------- | --------------------------------------------------------------------------------------- |
| `level`      | `'debug'` | Minimum level written.                                                                  |
| `base`       | `{}`      | Fields added to every record.                                                           |
| `console`    | `true`    | Write to stdout/stderr.                                                                 |
| `file`       | none      | Log file path; no file output when omitted.                                             |
| `fileSize`   | `'10m'`   | Size that triggers a rotation (`500k`, `10m`, `1g`).                                    |
| `frequency`  | `'daily'` | `'daily'` or `'hourly'`.                                                                |
| `fileLimit`  | `14`      | Files kept.                                                                             |
| `bufferSize` | `5000`    | Latest records kept in memory for `recent()`; `0` turns it off.                         |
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

| Call                         | Message        | Fields      |
| ---------------------------- | -------------- | ----------- |
| `info('text')`               | `text`         | none        |
| `info({ a: 1 })`             | empty          | `a`         |
| `info({ a: 1 }, 'text')`     | `text`         | `a`         |
| `info('text', 'more', 42)`   | `text more 42` | none        |
| `error(err)`                 | `err.message`  | `err`       |
| `error({ err, id }, 'text')` | `text`         | `err`, `id` |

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
- `subscribe(stream)`, `streams`, `endStreams()`: live record streams, for the [log viewer](#log-viewer). `Server.destroy()` calls `endStreams()` so an open stream can't hold the HTTP server open.
- `$shutdown()`: waits for pending writes and closes the file. **Await it before exiting**, or the last records are lost. `main.ts` does.

## Log viewer

**System → Logs** shows the server's records live, with older ones on request. It is the `log` domain:

| Layer      | Where                                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| Types      | `apps/server/src/types/log.ts` (`LogQuerySchema`, `LogStreamQuerySchema`, `LogRecord`, `LogView`)                 |
| Model      | `apps/server/src/models/log.ts` (`LogModel`): reads the logger's buffer, files and streams; shapes records        |
| Routes     | `GET /system/log`, `GET /system/log/stream` on the `authed` router (`this.log.list`, `this.log.stream`)           |
| API client | `api.log.list(query)`, `api.log.stream(query, handlers, signal)`                                                  |
| Client     | `pages/system/LogPage.vue`; the logic in `common/log-viewer.ts` (filters) and `common/log-stream.ts` (the stream) |

- **`GET /system/log`**: no query, the memory buffer (`bufferSize` records), newest first, once the start-up refill from the files is done. `?before=<ISO>&skip=<n>`: the page before that, read from the files, leaving out the `n` records at exactly `before` already shown. `more` says whether older records may be in the files.
- **`GET /system/log/stream`**: Server-Sent Events. `levels` is the level per module (`Auth:trace,DB:debug`, `-` for records without a module, `*` for all); `after` and `since` resume a stream. It sends `start` (`startedAt`, the server's `level`, `enabled`, `more`), then the buffered records those levels allow, then each new one as `record` (with `id:` its number in the buffer). It ends when the access token expires, and the page reconnects from the last `id`; a new `startedAt` (the server restarted) replays everything. At most `LOG_STREAMS` (5) are open at once (`429 api.log.streamBusy`); a viewer that can't keep up has records skipped, and the next record carries `dropped`.
- **Below the server's level.** Asking a module for `trace` while `log.level` is `debug` builds those records for the stream only: they are sent with `live: true`, never written to disk or kept in the buffer, and the page says so.
- **The page.** Filters (search, level, modules, time range) run in the browser over what's loaded and are kept in the URL; the level and modules also set what the stream asks for. Pause holds new records; Load older reads the files a page at a time; a row opens the record: its fields, any `err` with its stack and causes, and the raw JSON. The page keeps at most 20,000 records and draws 500 rows at a time.
- **Settings.** `log.bufferSize: 0` turns the viewer off. Without the file output (`log.output` leaves out `file`) there is nothing older than the buffer. The EventSource API can't send the access token, so the client reads the stream with `fetch`.

## Rules

- Never log secrets, passwords, tokens or whole request bodies. Use `redact` for a field that must be logged elsewhere.
- Don't log in a loop on a hot path without a level guard.
- Don't catch an error only to log it: let it reach the [error handlers](error-handler.md), which log server errors with the request.
