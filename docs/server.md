# Server

`apps/server`: the Express REST API. Everything is wired in one class, `Server`, so a test can build one with a config and no process state.

## Files

| File / folder               | Role                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`               | The entry point (`npm run dev`, `npm start`). Starts a `Server` when run directly, and handles SIGTERM/SIGINT for a clean shutdown (`handleShutdownSignals`).                                                                                                                                                                                              |
| `app.js`                    | The entry point for hosts that load the app through a loader (cPanel's Setup Node.js App). Starts the same server.                                                                                                                                                                                                                                         |
| `src/server.ts`             | The `Server` class: config, logger, models, routes, Express, TLS or plain HTTP, the single-instance lock, serving the built client, shutdown.                                                                                                                                                                                                              |
| `src/config.ts`             | The config schema (zod), the JSONC and `.env` loading, and `getOrCreateTlsCredentials`. See [Configuration](config.md).                                                                                                                                                                                                                                    |
| `src/router.ts`             | The `Routes` class: every route and handler, mounted at `/api/v1`.                                                                                                                                                                                                                                                                                         |
| `src/db/`                   | `Database`: opens `db.ledger` ([Ledger DB](ledger-db.md)), writes each change with who made it, and holds the queries models call (`db.auth.…`). See [Database](database.md).                                                                                                                                                                                                     |
| `src/models/`               | One class per domain, plus `index.ts` with the `Model` interface and `createModels`. `auth*.ts` is sign-in, sessions, the signing key and password hashing.                                                                                                                                                                                                |
| `src/types/`                | Zod schemas and their inferred types, per domain. `express.d.ts` adds `request.ctx`.                                                                                                                                                                                                                                                                       |
| `src/utility/`              | `logger.ts`, `error.ts` (`AppError` and the error handlers), `duration.ts`, `instance-lock.ts`, `id.ts` (record ids), `jwt.ts`, `build.ts` (the version and `build.json`), `backup.ts` and `zip.ts` ([Backup](backup.md)), `config-editor.ts` (the config check and the example, [Config editor](config-editor.md)), `restart.ts` ([Restart](restart.md)). |
| `src/cli/backup.ts`         | The command line backup (`npm run backup`). In `src/` so a deploy ships it.                                                                                                                                                                                                                                                                                |
| `src/cli/relaunch.ts`       | The relaunch helper that starts the server again after Restart server under plain `node`. See [Restart](restart.md).                                                                                                                                                                                                                                       |
| `src/cli/config-example.ts` | Writes `config.example.jsonc` from the schema (`npm run config-example`). See [Config editor](config-editor.md).                                                                                                                                                                                                                                           |
| `index.ts`                  | The package's public exports.                                                                                                                                                                                                                                                                                                                              |
| `tests/`                    | Vitest tests.                                                                                                                                                                                                                                                                                                                                              |

## Start-up

`Server.create()` (used by `main.ts` and `app.js`):

1. `loadEnvFile()`: reads the `.env` file (`DOTENV_CONFIG_PATH`, else `./.env`) into the environment.
2. `new Server()`:
    1. Loads and validates the config (`JARVIS_CONFIG_FILE`).
    2. Creates the root logger and the process error handlers.
    3. Creates the models (`createModels`), then the routes.
    4. Builds Express: `trust proxy`, cookies, JSON bodies, the routes at `/api/v1`, the built client, and last the error handler.
3. `start()`:
    1. Takes the data-folder lock (`<dataDir>/system/server.lock`), so a second server can't run on the same data.
    2. `db.connect()` opens `system/data/db.ledger` (creating it when there is none), then starts the models in order. `auth.start()` creates the user and the signing key when they don't exist yet; `backup.start()` schedules the backups.
    3. Listens: HTTPS with the key and certificate in `<dataDir>/system/secrets/tls/` (generated self-signed with `openssl` when missing) or plain HTTP when `tls` is `false`.

## Shutdown

`destroy()`, on SIGTERM or SIGINT (a second signal, or 15 seconds, exits at once): ends live log streams, closes the HTTP server (idle connections at once, requests in progress get 10 seconds), stops the models (waiting for a backup in progress), waits for any database write in line, releases the lock, removes the process error handlers. `main.ts` then flushes the log and exits.

Stop models in the reverse order of starting them, and before anything they depend on closes.

**Restart server** (System → Maintenance) goes through the same shutdown: the server sends itself SIGTERM (or, under `node --watch`, the watcher does), and the process manager, the watcher or the relaunch helper starts it again. See [Restart](restart.md).

## Serving the client

Outside `/api` the server serves the built client (`apps/client/dist`, or `client.dir` in the config; `client/` beside the server code when deployed) and answers any other page with `index.html`, so client routes such as `/assistant/skill` load. Hashed files under `/assets/` are cached for a year; `index.html` is never cached. In development Vite serves the client and proxies `/api` here, so the server finds no `index.html` and serves nothing.

## Running

| Command (from the root) | What                                                                       |
| ----------------------- | -------------------------------------------------------------------------- |
| `npm run dev`           | Server (`--watch`) and the Vite client together.                           |
| `npm run dev:server`    | Only the server, reading `.data/.env`.                                     |
| `npm run typecheck`     | `tsc` in every package, `vue-tsc` in the client.                           |
| `npm test`              | Every package's tests.                                                     |
| `npm run build`         | Builds the client.                                                         |
| `npm run backup`        | Backs up `.data/` now, into `.data/system/backups/` ([Backup](backup.md)). |

The data folder is `.data/` in the repository root (not committed): `.env` and `config.jsonc` at the top, the user's files in `workspace/`, and everything else in `system/` (the database in `system/data/`, the secrets and `tls/` in `system/secrets/`, logs, backups: [Configuration → The data folder](config.md#the-data-folder)). The client's dev server reads the same `system/secrets/tls/` files, so the proxy and the server agree on HTTPS.

## Rules

- **Models don't know Express.** They take plain values and throw `AppError`.
- **Routes don't hold rules.** Parse, call the model, answer. A module's handlers are one object on `Routes` (`this.auth.signIn`), never loose methods.
- **`Server` is the only place that knows the order** things start and stop in.
- **Models call the database's queries** (`db.auth.…`), never the file. Only `Server` creates the `Database`.
- **No global state.** A model gets what it needs through its constructor (`logger`, config parts), so tests can build one alone.
