# Configuration

The server's settings live in a JSONC file whose shape is the configuration object (`Config`, built in `apps/server/src/config.ts`). It is validated when the server starts.

## Loading

- The file's path is `JARVIS_CONFIG_FILE`, set in `.env`: an absolute path, or relative to the `.env` file's folder (`JARVIS_CONFIG_FILE=./config.jsonc` when both sit in the data folder). Without it the server reads `./config.jsonc` from its working directory. A missing file is an error: copy `apps/server/config.example.jsonc`. Once the server runs, System → Configuration edits the file ([Config editor](config-editor.md)); a change applies at the next start ([Restart](restart.md)).
- **JSONC**: JSON with comments and trailing commas.
- **Secrets come from `.env`.** Any string may refer to an environment variable as `${NAME}`; write `$$` for a literal `$`. An unset variable fails start-up and every unset one is listed.
- **Unknown keys are ignored with a warning**, so a removed or misspelled setting doesn't stop a deploy. A typo therefore keeps its default: read the warnings after a change.
- Numbers and booleans may be written as strings (`"6080"`, `"yes"`), so a `${NAME}` works anywhere.
- **Validation.** An invalid value stops start-up with `Invalid configuration:` and every problem listed by its path.
- Relative paths in the file (`dataDir`, `log.file`, `client.dir`) are resolved from the file's own folder, and `dataDir` defaults to that folder.
- The result is read-only (`Object.freeze`).

### `.env`

Holds `JARVIS_CONFIG_FILE` and the secrets the file refers to (`apps/server/.env.example`). Read from `DOTENV_CONFIG_PATH` (or `DOTENV_PATH`), else `.env` in the working directory; a variable already in the environment keeps its value. Never committed.

## Settings

| Path           | Default        | Description                                                                                                   |
| -------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| `env`          | `development`  | `development`, `production` or `test`.                                                                        |
| `port`         | `6080`         | The port the server listens on (1 to 65535).                                                                  |
| `tls`          | `true`         | HTTPS directly (`true`), or plain HTTP behind a proxy that ends TLS (`false`). Certificates: `<dataDir>/tls/server-{key,cert}.pem`, generated when missing. |
| `trustProxy`   | `false`        | Express's `trust proxy`: how many proxies are in front, or `true`/`false`. Sets `request.ip` from `X-Forwarded-For`. |
| `dataDir`      | `.`            | Folder for secrets, TLS files and logs. Back it up.                                                           |
| `domain`       | `localhost`    | The site's host name. No scheme or path.                                                                       |
| `client.dir`   | beside the code | The built web client to serve outside `/api`.                                                                 |
| `auth.user.email` | none        | The user's email, and what they sign in with. The user is created on the first start; the generated password is written to `<dataDir>/.admin-password`. |
| `auth.user.firstName`, `.lastName` | `Admin`, empty | The user's name. Applied at every start. |
| `auth.password.minLength` | `8`   | Shortest new password. |
| `auth.password.maxTries`, `.lockTimeout` | `5`, `15min` | Wrong passwords before sign-in is locked, and for how long. |
| `auth.token.accessTokenExpiresIn` | `10min` | How long an access token is valid. Must be shorter than `refreshTokenExpiresIn`. |
| `auth.token.refreshTokenExpiresIn` | `30d` | How long a sign-in lasts. Not extended. |
| `auth.token.refreshTokenCookieName` | `JARVIS_SID` | The session cookie. |
| `auth.token.issuer` | `https://<domain>` | The token's issuer claim. |
| `rateLimit.auth.limit`, `.window` | `30`, `15min` | Requests to the sign-in routes per IP address in each window, then `429`. `0`: no limit. |
| `log.level`    | `info`         | `trace`, `debug`, `info`, `warn`, `error`, `fatal`. The log viewer can still ask for lower levels live.        |
| `log.output`   | `["console", "file"]` | Where the log goes: `console` (stdout and stderr), `file`, or both. A list, or a comma-separated string (so a `${NAME}` works). `[]`: nowhere (the log viewer still has the latest records in memory). |
| `log.file`     | `./logs/logs.log` | Base path of the rotating log files, written as `logs-<date>.log` beside it. Used when `output` includes `file`; it does not turn the file on or off. |
| `log.fileSize` | `10m`          | Size that rotates the file (`500k`, `10m`, `1g`).                                                              |
| `log.frequency`| `daily`        | `daily` or `hourly`.                                                                                          |
| `log.fileLimit`| `14`           | Log files kept.                                                                                               |
| `log.bufferSize`| `5000`        | Latest records kept in memory for the log viewer (System → Logs); `0` turns it off.                            |
| `backup.enabled` | `true`       | Run the scheduled backups. Off: "Back up now" and the command line still work. See [Backup](backup.md).        |
| `backup.interval`, `.time` | `1d`, `03:30` | How often, and the time of day of a daily backup (server time).                                    |
| `backup.dir`   | `<dataDir>/backups` | Where the zips go.                                                                                       |
| `backup.configDir` | `<backup.dir>/config` | Where the config editor keeps a copy of the config file before each save (the 20 newest). It follows `backup.dir` when only that is set. See [Config editor](config-editor.md#saving). |
| `backup.keep.daily`, `.weekly`, `.monthly` | `14`, `8`, `12` | Days, Sundays and months of zips kept.                                             |
| `backup.exclude` | `logs`, `backups`, `server.lock`, `.admin-password`, `db.json.tmp` | Paths in the data folder left out of the zip.                   |
| `ai.stopOnExit` | off in `development`, else on | Stop the engines when Jarvis stops. A crash never stops them; the next start takes them back. See [Engines outlive Jarvis](engines.md#engines-outlive-jarvis). |
| `ai.defaultModel` | none | The model a new conversation uses: `engine/model`. |
| `ai.voice.stt`, `.tts`, `.ttsOptions` | none, none, `{}` | The speech-to-text and text-to-speech models (`engine/model`), and what is added to every speech request. |
| `ai.engines` | `[]` | The AI engines Jarvis starts and talks to: a list, one block each (`id`, `name`, `kind`, `url`, `command`, `args`, …). **Applies at once** when saved in System → Configuration, with no restart. See [Engines](engines.md#the-settings-ai-in-configjsonc). |
| `notification.channels.screen.enabled` | `true` | Pop notifications up on open Jarvis screens; timers and alarms beep there until stopped. See [Notifications](notifications.md#the-jarvis-screen). |
| `notification.channels.telegram` | none | The Telegram channel: `{ botToken, chatId, enabled? }`, the token as `${JARVIS_TELEGRAM_BOT_TOKEN}` from `.env`. Leave it out for none. See [Notifications](notifications.md#settings). |
| `notification.repeat.every`, `.times` | `5min`, `12` | How often a notification waiting for ✓ Got it is sent again, and how many times in all, when it doesn't say. |
| `schedule.ring.every`, `.times` | `1min`, `15` | How often a ringing timer or alarm is sent again until ⏹ Stop, and how many times in all. See [Schedules](schedules.md#ringing). |
| `memory.facts` | `inject` | How facts, projects, decisions and context reach the model; rules are always in the prompt. `inject`: all of them as far as the budget allows (the rest are looked up with `memory__recall`). `recall`: none, only looked up. Applied on save. See [Memory](memory.md#inject-or-recall-the-one-switch). |
| `memory.budget` | `3000` | The most characters of memories in the system prompt (about a quarter as many tokens). Applied on save. See [Memory](memory.md#the-budget). |
| `listen.keep` | `all` | What hands-free keeps as recordings, with their words: `all` (every phrase anyone says) or `addressed` (only what was said to Jarvis). Applied on save. See [Hands-free](hands-free.md#recordings). |
| `listen.speechThreshold` | `0.5` | How sure the voice detection must be that a moment is speech (0.1 to 0.95). Applied on save. |
| `listen.pause`, `.pauseMid` | `700ms`, `1500ms` | The pause that ends a phrase (and a turn after a finished sentence), and the one that ends a turn whose words stop mid-sentence. Applied on save. See [Hands-free](hands-free.md#when-you-have-finished-talking). |
| `listen.speakerThreshold` | `0.43` | How close a phrase must be to your voice clips to be yours (and to Jarvis's voice to be its own), 0.2 to 0.9. v1 measured 0.43. Applied on save. See [Hands-free](hands-free.md#voiceprints). |
| `listen.followUp` | `30s` | How long Jarvis listens for a follow-up without its name, from when it stops talking. Applied on save. |
| `schedule.snooze` | `5min` | How long Snooze puts a timer, alarm or reminder off, when it doesn't say. |
| `restart`      | `auto`         | How Restart server brings the server back: `auto`, `exit` (use it under systemd, with `Restart=always`) or `relaunch`. See [Restart](restart.md). |

### Data directory

Fixed layout under `dataDir`:

| Path                       | What                                         |
| -------------------------- | -------------------------------------------- |
| `tls/server-key.pem`, `tls/server-cert.pem` | The HTTPS key and certificate.  |
| `db.json`                  | The database: the user's password hash and the signing key. |
| `.key-encryption.key`      | Encrypts the signing key in `db.json`. Created on first start. **Back it up**: without it the key can't be read. |
| `.admin-password`          | The generated password, until you delete it. |
| `server.lock`              | Keeps a second server off this folder.       |
| `backups/config/`          | The copies the config editor keeps of `config.jsonc` before each save, the 20 newest: the `config` folder inside the backups folder, unless `backup.configDir` is set. See [Config editor](config-editor.md#saving). |
| `engines/<id>.ini`         | A llama.cpp engine's router preset, written by Jarvis from the models set up on AI → Engines. Don't edit it: it is rewritten. |
| `logs/engines/<id>.log`    | Each engine's output (the previous start's in `<id>.1.log`). |
| `logs/…`                   | The log files (`logs-<date>.log`), when `log.output` includes `file`; the folder is that of `log.file`. |
| `logs/restart.log`         | The relaunch helper's output and the relaunched server's console, after a restart under plain `node` ([Restart](restart.md#the-relaunch-helper)). |
| `backups/`                 | The backup zips and `status.json`, unless `backup.dir` is set. See [Backup](backup.md). |

## Adding a setting

1. Add it to its section's schema in `config.ts` with `.default()` and `.meta({ description })`. Use the leaf helpers (`Bool`, `int`, `Text`, `Domain`, `size`) so strings from `${NAME}` work.
2. A new section: a schema, then `name: Schema.prefault({}).meta({ description })` in `ConfigFileSchema`, which is `.strict()`.
3. Expose it in `buildConfig`'s result, with paths made absolute through `fromBase`.
4. Regenerate `config.example.jsonc` (`npm run config-example`; a test fails until you do) and add it to the table above. The config editor picks it up from the schema: its description, default and `example` are what the form shows.
5. **Rule:** a section matches the options of the class or function that uses it, so it is passed straight through (`createLogger(config.log)`), with no reshaping at the call site.
6. A secret is never written in the file: the file holds `"${JARVIS_NAME}"` and `.env` holds the value.
