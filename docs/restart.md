# Restart

**Restart server** (System → Maintenance, next to Refresh; also on System → Configuration) stops the server and starts it again, so a changed config file or `.env` takes effect. The hard part is the second half: once the server has exited, it can't start itself. What brings it back depends on what started it, so the server works that out and picks one of three **modes**.

## Contents

- [The modes](#the-modes)
- [What happens](#what-happens)
- [The start check](#the-start-check)
- [The relaunch helper](#the-relaunch-helper)
- [The `restart` setting](#the-restart-setting)
- [The page](#the-page)
- [Files](#files)
- [Tests](#tests)

## The modes

| Mode       | When (`restart: "auto"`)                                                                     | How the server comes back                                                                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `watch`    | Run by `node --watch` (`npm run dev`): `WATCH_REPORT_DEPENDENCIES` is set.                   | The server touches its entry file (`src/main.ts`). The watcher stops it (SIGTERM, a clean shutdown) and starts it again, still in your terminal, with its output and Ctrl+C.                         |
| `exit`     | Run by **pm2** (`pm_id` is set) or LiteSpeed/Passenger (`LSNODE_ROOT`, `PASSENGER_APP_ENV`). | The server shuts down cleanly and exits with code 0. The process manager starts it again: pm2 restarts any app that exits (its default `autorestart`), and LiteSpeed starts one on the next request. |
| `relaunch` | Anything else: plain `node src/main.ts`, `npm start`.                                        | A **helper** process, started detached just before the shutdown, waits for this process to exit, starts the same command again, and exits ([below](#the-relaunch-helper)).                           |

**systemd is not detected.** A desktop session runs under systemd, so a server started from a terminal inherits systemd's variables (`INVOCATION_ID`, `SYSTEMD_EXEC_PID`, `JOURNAL_STREAM`) and can't be told apart from a systemd service. Taking those as systemd would mean exiting with nothing to start the server again. Under systemd, set `"restart": "exit"` and give the unit `Restart=always` (the default `on-failure` doesn't restart after exit code 0). A detached helper would not work there: systemd stops every process left in the service once its main process exits.

The Maintenance page's Server card shows the mode and what runs the server (**Restart** row).

## What happens

1. The browser calls `POST /api/v1/system/maintenance/restart`.
2. [The start check](#the-start-check): if the server would not start with `.env` and the config file as they are now, nothing happens. The answer is `422 api.maintenance.wouldNotStart` with the error, and the server keeps running.
3. A second request while a restart is under way gets `409 api.maintenance.restarting`.
4. The answer is `{ mode, runner, startedAt }`, `startedAt` being this server's start time. The restart begins half a second later, so the answer reaches the browser first. It is logged (`Maintenance`, `warn`) with the mode.
5. The restart, by mode:
    - `watch`: touches `src/main.ts`.
    - `exit`: sends itself SIGTERM.
    - `relaunch`: starts the helper, then sends itself SIGTERM.
      SIGTERM runs the usual clean shutdown (`handleShutdownSignals` in `main.ts`, see [Server → Shutdown](server.md#shutdown)): requests in progress finish, a backup in progress finishes, the database's writes finish, the lock is released, the log is flushed, exit 0.
6. The page asks `GET /health` every second, with its access token (`startedAt` is only told to a signed-in caller, [Authentication → Health](auth.md#health)), until `startedAt` differs from the one it was given: the new server is answering. Sessions are kept in the database, so you stay signed in. After 60 seconds without a new server, the page says so and points at the logs.

## The start check

The new server reads `.env` and the config file again, so the check does the same. It starts from the environment as the process was started (`START_ENV`: copied when `utility/restart.ts` is first imported, before the server reads `.env`), reads `.env` into a copy of it, then reads and builds the config file exactly as start-up does (`loadEnvFile`, `loadConfigFile`). Any error start-up would stop with is returned instead: a variable the file refers to that `.env` doesn't set, an invalid value, a file that doesn't parse or can't be found.

Starting from `START_ENV` matters: `.env`'s variables are already in the running process's environment, and a variable already set keeps its value. A check (or a relaunch) from the current environment would miss a variable removed from `.env`, and keep a changed one at its old value. The relaunch helper passes `START_ENV` to the new server for the same reason.

## The relaunch helper

`apps/server/src/cli/relaunch.ts`, started by `spawnRelauncher` (`utility/restart.ts`):

- **Detached** (`detached: true`: its own session and process group), and `unref`'d, so it outlives the server and isn't hit by a Ctrl+C in the server's terminal.
- Its one argument is a plan, as JSON: the server's PID, the command that started it (`process.execPath`, `process.execArgv`, `process.argv`), the working directory, the lock file, and a delay (1 second).
- Steps:
    1. Waits for the server's PID to exit (up to 30 seconds; the server's own shutdown gives up after 15). If it's still running, it starts the new one anyway: the new server stops the old one when it takes the lock ([InstanceLock](server.md)).
    2. Waits the delay.
    3. Starts the same command, detached too, with `START_ENV`.
    4. Waits until the new server's PID is in `server.lock` (up to 60 seconds), then exits. If the new server exits first, it logs its exit code and exits 1.
- **Output**: `<dataDir>/system/logs/restart.log`, replaced at each restart. The helper writes a line per step (`relaunch[pid]: …`), and the **new server's console output goes there too**, for as long as it runs. With the defaults (`log.output` is `["console", "file"]`) that is a copy of the log file: for a server you run with plain `node`, consider `"output": ["file"]`.

The relaunched server is no longer attached to the terminal it was first started from: stop it with `kill <pid>` (the PID is the first line of `server.lock`). Under `npm run dev` this never happens: watch mode is used.

## The `restart` setting

The top-level `restart` setting in the config file ([Configuration](config.md)):

| Value            | Mode                                                                          |
| ---------------- | ----------------------------------------------------------------------------- |
| `auto` (default) | `watch`, `exit` or `relaunch`, as in [the table](#the-modes).                 |
| `exit`           | Always `exit`. Use it under systemd, or any manager `auto` doesn't recognise. |
| `relaunch`       | Always `relaunch`.                                                            |

## The page

- **Maintenance**: **Restart server** next to Refresh (asks to confirm). Under the header, the state: waiting for the server, restarted (the page reloads its data), or why not (the start check's error, or the timeout). The Server card's **Restart** row shows the mode.
- **Configuration**: the same button; after a save, "Saved. The new settings apply when the server restarts." with **Restart now**.

## Files

| File                                             | What                                                                                           |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `apps/server/src/utility/restart.ts`             | `START_ENV`, `detectRunner`, `restartMode`, `checkStart`, `spawnRelauncher`, `restartProcess`. |
| `apps/server/src/cli/relaunch.ts`                | The relaunch helper.                                                                           |
| `apps/server/src/models/maintenance.ts`          | `restart()`: the check, the delay, one at a time. The mode on the page.                        |
| `apps/server/src/router.ts`                      | `POST /system/maintenance/restart`; `startedAt` in `GET /health`.                              |
| `apps/client/src/pages/system/common/restart.ts` | `waitForRestart` (polls `/health`), `useRestart` (the button's state).                         |
| `apps/client/src/pages/system/RestartStatus.vue` | The state under a page's header.                                                               |

## Tests

- `apps/server/tests/restart.test.ts`: the mode for each runner (a desktop session's systemd variables are not taken as systemd); the start check reading `.env` afresh and returning the start-up error; the model (answers first, then restarts once, `409` meanwhile, `422` without restarting, `stop()` cancels); the route (`401`, a restart); `/health`'s `startedAt`; and the relaunch helper as a real process (it waits for the old process, starts the command, waits for the lock; and reports a new server that exits early).
- `apps/client/tests/restart.test.ts`: `waitForRestart` on a fake clock (the server down in between; the timeout).
- Tried by hand on Node 26: `node --watch` (back in about 1 s), plain `node` (back in about 2 s, the new server in its own session), an invalid config (refused, the server kept running), and `pm_id` set (exit 0, lock released). pm2 itself wasn't installed for that test; its default `autorestart` restarts an app that exits with any code unless `stop_exit_codes` lists it.
