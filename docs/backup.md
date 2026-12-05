# Backup

The server backs up its data folder on a schedule, with no cron job outside it. Each run writes one file: a **zip of the data folder** (the settings, `.env`, the key encryption secret, the certificate and `db.ledger`), enough to restore a whole install. Zips are kept by three retention tiers. The same backup runs from the Maintenance page ("Back up now") and from the command line.

Taken from JustWash v4 (`docs/backup.md` there), with two changes: the database is `db.ledger`, zipped from a snapshot the database writes itself (no SQLite), and a failed run is logged, not emailed (Jarvis sends no email).

Code: `src/utility/backup.ts` (the run, the retention, the due time, the status file), `src/utility/zip.ts` (the zip writer), `src/models/backup.ts` (the schedule and "Back up now"), `src/models/maintenance.ts` (the page's data), `src/cli/backup.ts` (the command line). The types are in `src/types/backup.ts` and `src/types/maintenance.ts`.

## What is backed up

`data-<date>.zip` for a scheduled run; `data-<date>-<HHMMSS>.zip` for a manual one ("Back up now", the command line), so several on one day never replace each other or the scheduled one. `<date>` and the time are UTC. A second scheduled run on the same day replaces that day's zip.

Built from `dataDir` (see [Configuration → The data folder](config.md#the-data-folder)):

| Path                                                            | In the zip      | Why                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.jsonc`                                                  | yes             | How Jarvis starts. The settings set in the app are in `db.ledger`. Secrets are `${NAME}` references.                                                                                                                                                                                      |
| `.env`                                                          | yes             | The secrets the config refers to. Without it the config can't start.                                                                                                                                                                                                                      |
| `system/secrets/.key-encryption.key`                            | yes             | Without it the signing keys in `db.ledger` can't be read.                                                                                                                                                                                                                                 |
| `system/secrets/tls/`                                           | yes             | The certificate and key, so a restored server keeps the same certificate.                                                                                                                                                                                                                 |
| `system/data/db.ledger`                                         | yes, a snapshot | The server's runs ask the database for a **snapshot** ([below](#the-database-a-snapshot)), so the zip holds one moment. The command line reads the file as it is.                                                                                                                         |
| `system/data/db.ledger.lock`, `system/data/db.ledger.compact`   | **no**          | The ledger's lock; a compaction in progress. Always left out, whatever `exclude` says.                                                                                                                                                                                                    |
| `system/secrets/.admin-password`                                | **no**          | Meant to be deleted after the first sign-in.                                                                                                                                                                                                                                              |
| `system/logs/`                                                  | **no**          | Logs are big, and the log viewer covers the recent part.                                                                                                                                                                                                                                  |
| `system/backups/`                                               | **no**          | Would copy the backups into themselves. The backup folder is always left out, wherever it is.                                                                                                                                                                                             |
| `system/server.lock`                                            | **no**          | A running process's lock.                                                                                                                                                                                                                                                                 |
| `system/plugins/browser/data/chromium/`, `profile/`, `cdp.json` | **no**          | The [browser](browser.md#backups-the-sign-ins-not-the-profile)'s downloaded Chromium (downloaded again) and its profile (mostly caches). Left out by the plugin itself (`backupExclude`), so `backup.exclude` needn't say so. Its `sign-ins.json` is in, written just before each backup. |
| `workspace/`, the rest of `system/`                             | yes             | Your files, the conversations, the media, the plugins' folders, the scripts (but their `runs/` and `undo/`): everything Jarvis keeps.                                                                                                                                                     |
| `manifest.json`                                                 | **replaced**    | Each zip gets its own (below). One at the data folder's root is an older backup's, left by a restore: it's left out.                                                                                                                                                                      |

The **no** rows are `backup.exclude`'s defaults (the browser's are the plugin's own, and the scripts' `runs/` and `undo/` the scripts' own). The zip's paths are the data folder's, so a zip unzipped into an empty data folder is a whole install. Symbolic links are not followed or included. A file removed while the backup runs is left out, not a failed backup. The zip is written with mode `600`, in a `700` folder.

**The manifest.** Each zip has a `manifest.json` at its root saying what wrote it, so a backup can be matched to a release before it's restored:

```json
{
    "appVersion": "2.0.0",
    "commit": "38bf0a3…",
    "dbVersion": 1,
    "createdAt": "2026-11-30T08:30:00.000Z",
    "env": "production",
    "domain": "localhost",
    "address": "10.0.0.5",
    "port": 6080
}
```

`appVersion` is the server package version; `commit` comes from `build.json` (written by the deploy script; `null` in a checkout); `dbVersion` is the ledger's format version, from `db.ledger`'s first line; `env`, `domain` and `port` come from the config; `address` is the host's first IPv4 address (`null` when it has none).

**Secrets.** The zip holds the key encryption secret, `.env` and the password hash. Anyone with a zip can read the signing keys. Keep copies off the host as protected as the host.

## Where and how often

- **Folder:** `backup.dir`, default `<dataDir>/system/backups`, created with mode `700`.
- **Frequency:** `backup.interval`, default `1d`; **time:** `backup.time`, default `03:30`, in the server's time zone. A daily backup is due at that time each day.
- **Missed runs:** if the server was down at the due time, a run starts at start-up. A server that restarts often still gets one copy a day, not one per restart. With no run yet, the first run is the next due time.
- **Other intervals:** `backup.interval` after the last success (or after start-up, with none). Overdue is due now.
- **Checks:** the scheduler sleeps until the next due time, checking at least hourly, so a clock change is picked up.
- **One at a time:** a due run that finds one running waits for it, then checks again.
- **After a failure:** a failed run doesn't count. The backup stays due and is tried again an hour later, and every hour after that until it works. Each failure is logged at `error`; the first success after one logs that backups are working again.

The schedule counts from the last **successful** run. The status file (`<backup dir>/status.json`) keeps it (`lastSuccess`) and the last run, pass or fail (`lastRun`), so the schedule survives a restart. Without one, the newest zip's time is used. The model also keeps both times in memory, so the schedule moves on even if the status file can't be written.

## How long it is kept

`backup.keep`, three tiers. A zip is kept if any tier keeps it:

- **`daily`** (default `14`): the copies of the last 14 days, counting from the newest copy. A day with no copy takes no place.
- **`weekly`** (default `8`): the newest 8 copies taken on a Sunday (UTC).
- **`monthly`** (default `12`): the newest copy of each calendar month within 12 months of the newest copy's month.

The tiers count dates: every copy of a kept date stays (the scheduled one and the manual ones), and a date no tier keeps loses them all. Files in the folder that aren't backups are left alone.

## Configuration

The `backup` section of the config file (see [Configuration](config.md)):

```jsonc
"backup": {
    "enabled": true,
    "interval": "1d",
    "time": "03:30",
    // "dir": "./backups",
    "keep": { "daily": 14, "weekly": 8, "monthly": 12 },
    "exclude": ["system/logs", "system/backups", "system/server.lock", "system/secrets/.admin-password", "system/data/db.ledger.lock", "system/data/db.ledger.compact"]
}
```

- `time` is `HH:MM` (24-hour); the keep counts are whole numbers of 1 or more; `exclude` paths are from the data folder.
- `enabled: false` schedules nothing. "Back up now" and the command line still work.
- The backup folder can sit anywhere, even outside the data folder (another disk is better); the zip always leaves it out.

## Running

- **Scheduled:** `Server` starts the schedule after the database is read, and `destroy()` waits for a run in progress before the database closes.
- **One run**, the same for every trigger:
    1. Room check: the free space on the backup folder's disk must be at least twice the size of what goes in the zip, plus the database's size for its snapshot. Below that, the run stops before writing anything. A missing `db.ledger` fails the run.
    2. The database: its snapshot, or the file read as it is ([The database: a snapshot](#the-database-a-snapshot)).
    3. The zip, written to `<name>.<pid>.partial` and renamed when complete, so an interrupted run never replaces a good zip. A failed zip removes its partial file.
    4. Pruning, by the tiers.
    5. The result in `status.json`.
- **Logging:** module `Backup`. A finished run logs `info` with the zip's name, the bytes, the names deleted, the time taken, and the trigger (`schedule` or `manual`). A failed run logs `error`.

### The database: a snapshot

Before each run the server compacts the database if a third of it is no longer wanted, then asks it for a **snapshot** (`Database.snapshot(path)`, Ledger DB's `snapshot`): the blocks a compaction would keep, written to `<zip name>.<pid>.ledger` beside the zip. The snapshot is taken in the database's line of writes, so it is **one consistent moment**: each change is in it whole or not at all, and writes go on while the zip is written. It goes in the zip as `system/data/db.ledger`, and is deleted whatever happens (step 3 of [Ledger DB → Order of work](ledger-db.md#order-of-work)). The zip's `db.ledger` is therefore compacted: old versions the history rules keep are in it, deleted secrets (`none` history) are not.

The **command line** can't open the database while the server has it, so it reads `db.ledger` as it is. That is still safe: the file is only appended to (or replaced whole by a compaction, renamed over it), so a copy can only end in an unfinished change, which the next open cuts back.

## Command line

```text
npm run backup                  # from the repository root, on the dev data folder (.data/)
node src/cli/backup.ts [--env <file>] [--config <file>] [--dir <folder>] [--keep-daily <n>] [--keep-weekly <n>] [--keep-monthly <n>]
```

- Run from the server's folder (`apps/server`, or `app/` on a host: it ships with `src/`).
- `--env` names the `.env` file (default `DOTENV_CONFIG_PATH`, else `./.env`); `--config` the config file (default `JARVIS_CONFIG_FILE`, else `./config.jsonc`). Its `backup` section and `dataDir` are used, as on the server.
- The flags change this run only. The file is never changed.
- Prints the zip written and the zips deleted, and exits 0. On failure it prints the error and exits 1. `--help` prints the usage.
- Safe while the server runs: the process ID keeps the partial files apart.

## Maintenance page

System → Maintenance (`/system/maintenance`). Read-only, with two actions: **Back up now**, and **Restart server** next to Refresh ([Restart](restart.md)).

- **Backups:** the state (off, never run, last run OK, last run failed, running), the last run's time, duration and error, the next run, the zips on disk and what each tier keeps, the folder, and **Back up now**.
- **Server:** version and release version, commit, when it was built and started, uptime, domain, address and port, the Node.js and npm versions, environment, log level, and how a restart brings it back (**Restart** row).
- **Storage:** the disk (free of total), the data folder, and its parts: the database, the logs and the backups. Sizes are counted when the page is opened, each within 1.5 seconds; one that runs out is shown as "at least". The logs line says "No log file" when `log.output` leaves out `file`.
- **Memory:** how much RAM the machine has and how much Jarvis uses, by process, and the Ledger DB's share ([below](#memory)).

`GET /api/v1/system/maintenance` reads the page. `POST /api/v1/system/maintenance/backup` runs a backup and waits for it, then returns the zip's name, the bytes, the names deleted and the time taken (no paths). A run already in progress gets `409` (`api.backup.running`); no room gets `507` (`api.backup.noSpace`), recorded as a failed run.

### Memory

The Memory card, beside Storage: read with the page (and its Refresh), from `GET /api/v1/system/maintenance/memory` (`api.maintenance.memory()`, `MemoryUsageView`), on its own so a slow folder count doesn't hold it up and a failure shows only on the card.

| Figure            | Where it comes from                                                                                                                                                                                                                                                                                                                                                                                                                                             | Exact?                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| This machine      | `/proc/meminfo`: `MemTotal`, `MemAvailable` (in use is total less available) and swap. Elsewhere `os.totalmem()` / `os.freemem()`, and the card says the page cache then counts as in use. (The menu's monitor still shows `freemem`.)                                                                                                                                                                                                                          | Exact                                                              |
| By process        | The server's RSS (`process.memoryUsage().rss`); each running engine's **whole process group** (it is started as the leader of its own, so a wrapper script's children count, and one taken back after a restart is found too), from the engine model's pids; every other process under the server (MCP servers, scripts, a browser) by command name. VmRSS and RssFile from `/proc/<pid>/status`. Linux only; elsewhere only the server is shown.               | Exact RSS; shared pages are counted in each process that maps them |
| Jarvis in all     | The server's RSS plus the processes'.                                                                                                                                                                                                                                                                                                                                                                                                                           | As exact as RSS                                                    |
| Inside the server | `process.memoryUsage()`: RSS, the JavaScript heap (used of reserved), external and array buffers, each explained on the card.                                                                                                                                                                                                                                                                                                                                   | Exact                                                              |
| Ledger DB         | `memoryStats()` from the package ([README](../libs/ledger-db/README.md)): the index's records, versions and changes, and per collection the records held decoded with their bodies' size in the file. The index's bytes are those counts times a per-entry figure measured once on Node 26 (`INDEX_ENTRY_BYTES`: 120 a version, 120 a record, 160 a change); decoded records are taken at 2 to 3 times their size in the file (2.4 measured for small records). | **Estimated**, shown as `≈` and a range; the counts are exact      |
| Over time         | One sample a minute (machine in use, Jarvis in all), the last 60, held in the maintenance model's memory: never in the database, lost on restart. A small chart of both on the machine's total; before the first tick the page's own reading is the first sample.                                                                                                                                                                                               | Exact samples                                                      |

What it leaves out: memory on graphics cards (the menu's monitor shows it per card), and the parent `node --watch` under `npm run dev`. A model file read with mmap is in its engine's RSS; the card shows that part ("files mapped in"), which the system can drop and read again.

**What to try**

1. Open System → Maintenance: the Memory card shows the machine's RAM (in use, available, total), Jarvis in all, and the rows by process.
2. Start an engine on AI → Engines and press Refresh: it appears as a row, named as on the Engines screen, with its process count and the part that is a mapped model. Stop it: the row goes.
3. Compare "This machine" with `free -b` (`used` there leaves out cache; here in use is total less `available`), and an engine's row with `ps -o rss= -g <pid>` summed.
4. Open **By collection** under Ledger DB: the collections held in memory, and those read when asked for (messages, transcript lines).
5. Leave the server running a few minutes and refresh: the chart fills, a point a minute, up to an hour.

## Restore

Manual; there is no restore tool.

1. Check `manifest.json` (`unzip -p data-<date>.zip manifest.json`). A `dbVersion` newer than the running code knows means the backup is from a newer release: deploy that release (its `appVersion` or `commit`) first.
2. Stop the server.
3. Move the current data folder aside. Don't delete it yet.
4. Unzip `data-<date>.zip` into an empty data folder. For the database only, extract `system/data/db.ledger` and `system/secrets/.key-encryption.key` from the same zip: one doesn't work without the other.
5. Start the server.

## Tests

- `tests/utility/zip.test.ts`: the zip read back with `unzip` (from JustWash, unchanged).
- `tests/utility/backup.test.ts`: the tiers, pruning, the due time, the status file, the files in the zip (exclusions, prefixes, symlinks, the backup folder anywhere), and whole runs (contents, manifest, modes, no room, no database, a failed zip leaving nothing behind, a snapshot of a real database taken while it is written to and opened back from the zip, a failed snapshot).
- `tests/models/backup.test.ts`: "Back up now" (409, 507, its snapshot), the view, and the schedule under fake timers (the time of day, a missed run, the hourly retry, off).
- `tests/maintenance.test.ts`: the routes on a real server (401, the page's data, a backup, 409, the memory with a child process of the server's found by name), the `backup` config section, and folder sizes.
- `tests/utility/memory-stats.test.ts`: `/proc/meminfo`, `/proc/<pid>/stat` and `status` from fixture text, and the grouping of processes (an engine's group, one taken back after a restart, the other children by name).
- `libs/ledger-db/test/memory-stats.test.ts`: the package's `memoryStats()`.
- `tests/cli-backup.test.ts`: the command line as a process.
- `apps/client/tests/maintenance.test.ts`: the page's formatting and state logic; `apps/client/tests/memory-usage.test.ts`: the Memory card's rows, the database's estimate and the chart's lines.

## Not done

Left out on purpose: a restore tool, and copying zips off the host from the app (pull them from another machine instead).
